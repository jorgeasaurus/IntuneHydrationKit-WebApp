import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  AUTHOR_LOGIN,
  BASE_REF,
  HEAD_REF,
  REQUIRED_CHECKS,
  WORKFLOW_NAME,
  evaluateChecks,
  evaluateWinGetSyncPullRequest,
  nextPatchVersion,
  pullRequestFromGitHub,
} = require("../../../scripts/winget-sync-pr.js");

const ROOT = path.join(__dirname, "../../..");

const PACKAGE_PATCH = [
  "@@ -1,6 +1,6 @@",
  " {",
  '   "name": "intune-hydration-kit-webapp",',
  '-  "version": "2.6.91",',
  '+  "version": "2.6.92",',
  '   "private": true,',
  '   "scripts": {',
  '     "dev": "next dev",',
].join("\n");

const LOCK_PATCH = [
  "@@ -1,12 +1,12 @@",
  " {",
  '   "name": "intune-hydration-kit-webapp",',
  '-  "version": "2.6.91",',
  '+  "version": "2.6.92",',
  '   "lockfileVersion": 3,',
  '   "requires": true,',
  '   "packages": {',
  '     "": {',
  '       "name": "intune-hydration-kit-webapp",',
  '-      "version": "2.6.91",',
  '+      "version": "2.6.92",',
  '       "dependencies": {',
].join("\n");

function syncPullRequest(overrides: Record<string, unknown> = {}) {
  return {
    headRef: HEAD_REF,
    baseRef: BASE_REF,
    draft: false,
    authorLogin: AUTHOR_LOGIN,
    headRepo: "jorgeasaurus/IntuneHydrationKit-WebApp",
    baseRepo: "jorgeasaurus/IntuneHydrationKit-WebApp",
    labels: ["dependencies", "automated"],
    mergeable: true,
    mergeStateStatus: "clean",
    files: [
      { filename: "package.json", status: "modified", patch: PACKAGE_PATCH },
      { filename: "package-lock.json", status: "modified", patch: LOCK_PATCH },
      { filename: "public/winget-versions.json", status: "modified", patch: "" },
    ],
    ...overrides,
  };
}

const passingChecks = [
  { name: "Type-check, lint, unit tests, build", bucket: "pass", state: "SUCCESS", link: "https://github.com/example/actions/runs/1", workflow: "CI" },
  { name: "Signed-out browser tests", bucket: "pass", state: "SUCCESS", link: "https://github.com/example/actions/runs/1", workflow: "CI" },
  { name: "react-doctor", bucket: "pass", state: "SUCCESS", link: "https://github.com/example/actions/runs/2", workflow: "React Doctor" },
  { name: "Vercel", bucket: "pass", state: "SUCCESS", link: "https://vercel.com/example", workflow: "" },
];

describe("WinGet sync pull request rules", () => {
  it("accepts the catalog sync diff and reads the next patch version", () => {
    expect(nextPatchVersion("2.6.91")).toBe("2.6.92");
    expect(nextPatchVersion("2.6.99")).toBe("2.6.100");
    expect(nextPatchVersion("2.6")).toBeNull();

    const result = evaluateWinGetSyncPullRequest(syncPullRequest());
    expect(result).toEqual({
      ok: true,
      reason: "The pull request is a WinGet catalog sync.",
      version: "2.6.92",
    });
  });

  it("maps a GitHub pull request payload", () => {
    const result = evaluateWinGetSyncPullRequest(
      pullRequestFromGitHub(
        {
          draft: false,
          mergeable: true,
          mergeable_state: "clean",
          user: { login: AUTHOR_LOGIN },
          head: { ref: HEAD_REF, repo: { full_name: "jorgeasaurus/IntuneHydrationKit-WebApp" } },
          base: { ref: BASE_REF, repo: { full_name: "jorgeasaurus/IntuneHydrationKit-WebApp" } },
          labels: [{ name: "automated" }, { name: "dependencies" }, { name: "extra" }],
        },
        syncPullRequest().files
      )
    );
    expect(result.ok).toBe(true);
    expect(result.version).toBe("2.6.92");
  });

  it("rejects a pull request that is not the catalog sync", () => {
    expect(evaluateWinGetSyncPullRequest(syncPullRequest({ headRef: "feature/catalog" })).ok).toBe(false);
    expect(evaluateWinGetSyncPullRequest(syncPullRequest({ baseRef: "main" })).reason).toContain("base branch must be dev");
    expect(evaluateWinGetSyncPullRequest(syncPullRequest({ draft: true })).reason).toContain("draft");
    expect(evaluateWinGetSyncPullRequest(syncPullRequest({ authorLogin: "jorgeasaurus" })).reason).toContain(AUTHOR_LOGIN);
    expect(evaluateWinGetSyncPullRequest(syncPullRequest({ headRepo: "other/fork" })).reason).toContain("this repository");
    expect(evaluateWinGetSyncPullRequest(syncPullRequest({ labels: ["automated"] })).reason).toContain("dependencies");
    expect(evaluateWinGetSyncPullRequest(syncPullRequest({ mergeStateStatus: "dirty" })).reason).toContain("conflicts");
    expect(evaluateWinGetSyncPullRequest(syncPullRequest({ mergeStateStatus: "behind" })).reason).toContain("behind dev");
    expect(evaluateWinGetSyncPullRequest(syncPullRequest({ mergeable: false, mergeStateStatus: "blocked" })).reason).toContain(
      "cannot merge"
    );
  });

  it("rejects extra files and version edits that are not one patch", () => {
    const extra = evaluateWinGetSyncPullRequest(
      syncPullRequest({
        files: [
          ...syncPullRequest().files,
          { filename: "scripts/sync-winget-versions.js", status: "modified", patch: "+ evil" },
        ],
      })
    );
    expect(extra.ok).toBe(false);
    expect(extra.reason).toContain("scripts/sync-winget-versions.js");

    const skippedPatch = PACKAGE_PATCH.replace("+  \"version\": \"2.6.92\",", "+  \"version\": \"2.6.93\",");
    const skipped = evaluateWinGetSyncPullRequest(
      syncPullRequest({
        files: [
          { filename: "package.json", status: "modified", patch: skippedPatch },
          { filename: "package-lock.json", status: "modified", patch: LOCK_PATCH },
          { filename: "public/winget-versions.json", status: "modified", patch: "" },
        ],
      })
    );
    expect(skipped.ok).toBe(false);
    expect(skipped.reason).toContain("one patch");

    const scriptEdit = `${PACKAGE_PATCH}\n+  "extra": true,`;
    const edited = evaluateWinGetSyncPullRequest(
      syncPullRequest({
        files: [
          { filename: "package.json", status: "modified", patch: scriptEdit },
          { filename: "package-lock.json", status: "modified", patch: LOCK_PATCH },
          { filename: "public/winget-versions.json", status: "modified", patch: "" },
        ],
      })
    );
    expect(edited.ok).toBe(false);
    expect(edited.reason).toContain("package.json must change only the version");

    const added = evaluateWinGetSyncPullRequest(
      syncPullRequest({
        files: syncPullRequest().files.map((file: { filename: string }) =>
          file.filename === "public/winget-versions.json" ? { ...file, status: "added" } : file
        ),
      })
    );
    expect(added.reason).toContain("public/winget-versions.json must be a modification");
  });

  it("waits for the repository tests and ignores its own check", () => {
    expect(evaluateChecks(passingChecks, "99").status).toBe("pass");

    const pending = evaluateChecks(
      passingChecks.map((check) => (check.name === "react-doctor" ? { ...check, bucket: "pending", state: "IN_PROGRESS" } : check)),
      "99"
    );
    expect(pending.status).toBe("pending");
    expect(pending.reason).toContain("react-doctor");

    const failed = evaluateChecks(
      [...passingChecks, { name: "GitGuardian Security Checks", bucket: "fail", state: "FAILURE", link: "", workflow: "" }],
      "99"
    );
    expect(failed.status).toBe("fail");
    expect(failed.reason).toContain("GitGuardian Security Checks");

    const ownFailure = evaluateChecks(
      [
        ...passingChecks,
        {
          name: "Test, approve, and merge",
          bucket: "fail",
          state: "FAILURE",
          link: "https://github.com/example/actions/runs/99/job/1",
          workflow: WORKFLOW_NAME,
        },
      ],
      "99"
    );
    expect(ownFailure.status).toBe("pass");

    expect(evaluateChecks([], "99").status).toBe("pending");
    expect(evaluateChecks(null, "99").status).toBe("pending");
  });

  it("keeps the workflow on the trusted base commit", () => {
    const workflow = readFileSync(path.join(ROOT, ".github/workflows/automerge-winget-sync.yml"), "utf8");
    const ci = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const doctor = readFileSync(path.join(ROOT, ".github/workflows/react-doctor.yml"), "utf8");

    expect(workflow).toMatch(new RegExp(`^name: ${WORKFLOW_NAME}$`, "m"));
    expect(workflow).toContain("pull_request_target:");
    expect(workflow).toContain(`github.event.pull_request.head.ref == '${HEAD_REF}'`);
    expect(workflow).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(workflow).toContain(
      "ref: ${{ github.event_name == 'workflow_dispatch' && github.sha || github.event.pull_request.base.sha }}"
    );
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).toContain('gh api --paginate --slurp "repos/${REPO}/pulls/${PR_NUMBER}/files?per_page=100" | jq \'add\'');
    expect(workflow).not.toMatch(/--slurp[^\n]*--jq/);
    expect(workflow).not.toContain("pull_request.head.sha");
    expect(workflow).not.toContain("github.event.pull_request.head.ref }}");
    expect(ci).toContain(`name: ${REQUIRED_CHECKS[0]}`);
    expect(ci).toContain(`name: ${REQUIRED_CHECKS[1]}`);
    expect(doctor).toContain("react-doctor:");
  });
});
