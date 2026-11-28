/**
 * Rules for the WinGet catalog sync pull request.
 *
 * The automerge workflow calls this module. The module does not call GitHub
 * and does not read the git checkout, so the tests can run the rules on fixtures.
 */

const fs = require("fs");

const WORKFLOW_NAME = "Automerge WinGet catalog sync";
const HEAD_REF = "chore/sync-winget-versions";
const BASE_REF = "dev";
const AUTHOR_LOGIN = "github-actions[bot]";
const REQUIRED_LABELS = ["automated", "dependencies"];
const REQUIRED_FILES = ["package-lock.json", "package.json", "public/winget-versions.json"];
const REQUIRED_CHECKS = [
  "Type-check, lint, unit tests, build",
  "Signed-out browser tests",
  "react-doctor",
];

const VERSION_LINE = /^[+-](?: {2}| {6})"version": "(\d+\.\d+\.\d+)",$/;

/**
 * Returns the next patch version. 2.6.91 becomes 2.6.92.
 * Returns null when the text is not a three-part numeric version.
 */
function nextPatchVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return null;
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

function bucketOf(check) {
  const bucket = String(check.bucket || "").toLowerCase();
  if (bucket === "pass" || bucket === "fail" || bucket === "pending" || bucket === "skipping") return bucket;
  if (bucket === "cancel") return "fail";

  const state = String(check.state || "").toUpperCase();
  if (state === "SUCCESS") return "pass";
  if (state === "SKIPPED" || state === "NEUTRAL") return "skipping";
  if (
    state === "FAILURE" ||
    state === "CANCELLED" ||
    state === "TIMED_OUT" ||
    state === "ACTION_REQUIRED" ||
    state === "ERROR"
  ) {
    return "fail";
  }
  return "pending";
}

function isOwnCheck(check, runId) {
  if (check.workflow === WORKFLOW_NAME) return true;
  const link = String(check.link || "");
  return Boolean(runId) && link.includes(`/actions/runs/${runId}`);
}

/**
 * Decides whether the test checks are complete.
 * The result status is pass, pending, or fail.
 */
function evaluateChecks(checks, runId) {
  if (!Array.isArray(checks)) {
    return { status: "pending", reason: "The check list is not available." };
  }

  const relevant = checks.filter((check) => !isOwnCheck(check, runId));
  const failed = relevant.filter((check) => bucketOf(check) === "fail");
  if (failed.length > 0) {
    const names = failed.map((check) => check.name || "unnamed check").join(", ");
    return { status: "fail", reason: `A test failed: ${names}.` };
  }

  const pending = relevant.filter((check) => bucketOf(check) === "pending");
  const missing = REQUIRED_CHECKS.filter(
    (name) => !relevant.some((check) => check.name === name && bucketOf(check) === "pass")
  );
  if (pending.length > 0 || missing.length > 0) {
    const waiting = missing.length > 0 ? missing.join(", ") : pending.map((check) => check.name || "unnamed check").join(", ");
    return { status: "pending", reason: `The workflow is waiting for tests: ${waiting}.` };
  }

  return { status: "pass", reason: "The tests passed." };
}

function changedLines(patch) {
  const lines = [];
  for (const line of String(patch || "").split("\n")) {
    if (
      line === "" ||
      line.startsWith(" ") ||
      line.startsWith("@@") ||
      line.startsWith("+++") ||
      line.startsWith("---") ||
      line.startsWith("\\")
    ) {
      continue;
    }
    lines.push(line);
  }
  return lines;
}

/**
 * Reads a version-only diff.
 * expectedCount is 1 for package.json and 2 for package-lock.json.
 * Returns null when the diff changes any other line.
 */
function readVersionChange(patch, expectedCount) {
  const lines = changedLines(patch);
  if (lines.length !== expectedCount * 2) return null;

  const removed = [];
  const added = [];
  for (const line of lines) {
    const match = VERSION_LINE.exec(line);
    if (!match) return null;
    if (line.startsWith("-")) removed.push(match[1]);
    else added.push(match[1]);
  }

  if (removed.length !== expectedCount || added.length !== expectedCount) return null;
  if (new Set(removed).size !== 1 || new Set(added).size !== 1) return null;
  return { from: removed[0], to: added[0] };
}

function fileByName(files, filename) {
  return files.find((file) => file.filename === filename);
}

/**
 * Decides whether this pull request is the WinGet catalog sync and is safe to merge.
 */
function evaluateWinGetSyncPullRequest(input) {
  const reasons = [];
  const files = Array.isArray(input.files) ? input.files : [];

  if (input.headRef !== HEAD_REF) {
    reasons.push(`The head branch must be ${HEAD_REF}.`);
  }
  if (input.baseRef !== BASE_REF) {
    reasons.push(`The base branch must be ${BASE_REF}.`);
  }
  if (input.draft === true) {
    reasons.push("The pull request is a draft.");
  }
  if (input.authorLogin !== AUTHOR_LOGIN) {
    reasons.push(`The pull request author must be ${AUTHOR_LOGIN}.`);
  }
  if (!input.headRepo || !input.baseRepo || input.headRepo !== input.baseRepo) {
    reasons.push("The head repository must be this repository.");
  }

  const labels = new Set(Array.isArray(input.labels) ? input.labels : []);
  const missingLabels = REQUIRED_LABELS.filter((label) => !labels.has(label));
  if (missingLabels.length > 0) {
    reasons.push(`The pull request must have these labels: ${missingLabels.join(", ")}.`);
  }

  const names = files.map((file) => file.filename).sort();
  const expected = [...REQUIRED_FILES].sort();
  const sameFiles = names.length === expected.length && names.every((name, index) => name === expected[index]);
  if (!sameFiles) {
    const shown = names.length > 0 ? names.join(", ") : "no files";
    reasons.push(`The pull request must change only ${expected.join(", ")}. It changes ${shown}.`);
  }

  const state = String(input.mergeStateStatus || "").toLowerCase();
  if (state === "dirty") reasons.push("The pull request has conflicts.");
  if (state === "behind") reasons.push("The pull request is behind dev. The next catalog sync updates it.");
  if (input.mergeable === false && state !== "dirty" && state !== "behind") {
    reasons.push("GitHub cannot merge the pull request.");
  }

  let version = null;
  if (sameFiles) {
    for (const filename of REQUIRED_FILES) {
      const file = fileByName(files, filename);
      if (!file || file.status !== "modified") {
        reasons.push(`${filename} must be a modification of the existing file.`);
      }
    }

    const packageChange = readVersionChange(fileByName(files, "package.json")?.patch, 1);
    const lockChange = readVersionChange(fileByName(files, "package-lock.json")?.patch, 2);
    if (!packageChange) {
      reasons.push("package.json must change only the version, and the version must be a three-part number.");
    }
    if (!lockChange) {
      reasons.push("package-lock.json must change only its two version fields.");
    }
    if (packageChange && lockChange) {
      const expectedVersion = nextPatchVersion(packageChange.from);
      if (packageChange.to !== expectedVersion) {
        reasons.push(`The website version must increase by one patch, from ${packageChange.from} to ${expectedVersion}.`);
      } else if (lockChange.from !== packageChange.from || lockChange.to !== packageChange.to) {
        reasons.push("package-lock.json must use the same version as package.json.");
      } else {
        version = packageChange.to;
      }
    }
  }

  if (reasons.length > 0) {
    return { ok: false, reason: reasons.join(" "), version: null };
  }
  return { ok: true, reason: "The pull request is a WinGet catalog sync.", version };
}

/**
 * Maps a GitHub pull request payload and its files payload to the rule input.
 */
function pullRequestFromGitHub(pr, files) {
  const list = Array.isArray(files) ? files : [];
  return {
    headRef: pr.head && pr.head.ref,
    baseRef: pr.base && pr.base.ref,
    draft: Boolean(pr.draft),
    authorLogin: pr.user && pr.user.login,
    headRepo: pr.head && pr.head.repo && pr.head.repo.full_name,
    baseRepo: pr.base && pr.base.repo && pr.base.repo.full_name,
    labels: Array.isArray(pr.labels) ? pr.labels.map((label) => label.name) : [],
    mergeable: pr.mergeable,
    mergeStateStatus: pr.mergeable_state,
    files: list.map((file) => ({
      filename: file.filename,
      status: file.status,
      patch: file.patch || "",
    })),
  };
}

function writeResult(result) {
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

function main() {
  const [command, arg1, arg2] = process.argv.slice(2);
  if (command === "evaluate") {
    const pr = JSON.parse(fs.readFileSync(arg1, "utf8"));
    const files = JSON.parse(fs.readFileSync(arg2, "utf8"));
    writeResult(evaluateWinGetSyncPullRequest(pullRequestFromGitHub(pr, files)));
    return;
  }
  if (command === "checks") {
    const text = fs.readFileSync(0, "utf8").trim();
    const checks = text ? JSON.parse(text) : [];
    writeResult(evaluateChecks(checks, arg1 || ""));
    return;
  }
  process.stderr.write("Use evaluate <pr.json> <files.json> or checks <run-id>.\n");
  process.exit(1);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error && error.message ? error.message : error}\n`);
    process.exit(1);
  }
}

module.exports = {
  AUTHOR_LOGIN,
  BASE_REF,
  HEAD_REF,
  REQUIRED_CHECKS,
  REQUIRED_FILES,
  WORKFLOW_NAME,
  evaluateChecks,
  evaluateWinGetSyncPullRequest,
  nextPatchVersion,
  pullRequestFromGitHub,
};
