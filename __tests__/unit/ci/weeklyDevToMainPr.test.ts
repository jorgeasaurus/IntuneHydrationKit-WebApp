// @vitest-environment node
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = path.join(__dirname, "../../..");
const REPO = "jorgeasaurus/IntuneHydrationKit-WebApp";

const workflow = parse(readFileSync(path.join(ROOT, ".github/workflows/weekly-dev-to-main-pr.yml"), "utf8"));
const script: string = workflow.jobs["open-pr"].steps.find(
  (step: { name?: string }) => step.name === "Open dev to main pull request"
).run;

// The rows `gh pr list --base main --head dev` returns. GitHub matches the head branch
// name only, so a fork's `dev` branch is in the list too.
const sameRepoPr = {
  number: 1,
  isCrossRepository: false,
  headRepository: { name: "IntuneHydrationKit-WebApp", nameWithOwner: REPO },
  headRepositoryOwner: { login: "jorgeasaurus" },
};
const forkPr = {
  number: 2,
  isCrossRepository: true,
  headRepository: { name: "IntuneHydrationKit-WebApp", nameWithOwner: "someone/IntuneHydrationKit-WebApp" },
  headRepositoryOwner: { login: "someone" },
};
const deletedForkPr = { number: 3, isCrossRepository: true, headRepository: null, headRepositoryOwner: { login: "ghost" } };

// A `gh` stand-in: `pr list` and `api` print fixtures (through `--jq` when given), and
// `pr create` writes a line to the log.
const GH_STUB = `#!/usr/bin/env bash
set -euo pipefail
filter=""
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  if [ "\${args[$i]}" = "--jq" ]; then filter="\${args[$((i + 1))]}"; fi
done
case "$1 $2" in
  "pr list") fixture="$STUB_DIR/prs.json" ;;
  "api repos/"*) fixture="$STUB_DIR/compare.json" ;;
  "pr create") echo "pr create" >> "$STUB_DIR/calls.log"; exit 0 ;;
  *) echo "unexpected gh call: $*" >&2; exit 1 ;;
esac
if [ -n "$filter" ]; then jq -c "$filter" "$fixture"; else cat "$fixture"; fi
`;

let stubDir: string | undefined;

afterEach(() => {
  if (stubDir) rmSync(stubDir, { recursive: true, force: true });
  stubDir = undefined;
});

function runWeeklyCheck(openPrs: unknown[]): { output: string; created: boolean } {
  stubDir = mkdtempSync(path.join(tmpdir(), "weekly-pr-"));
  writeFileSync(path.join(stubDir, "gh"), GH_STUB);
  chmodSync(path.join(stubDir, "gh"), 0o755);
  writeFileSync(path.join(stubDir, "prs.json"), JSON.stringify(openPrs));
  writeFileSync(
    path.join(stubDir, "compare.json"),
    JSON.stringify({ ahead_by: 1, commits: [{ sha: "abc1234def", commit: { message: "fix: something" } }] })
  );

  const output = execFileSync("bash", ["-c", script], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${stubDir}${path.delimiter}${process.env.PATH}`,
      STUB_DIR: stubDir,
      GH_TOKEN: "test-token",
      GITHUB_REPOSITORY: REPO,
      RUNNER_TEMP: stubDir,
    },
  });
  return { output, created: existsSync(path.join(stubDir, "calls.log")) };
}

describe("weekly dev to main pull request workflow", () => {
  it("opens the pull request when only a fork pull request from a dev branch is open", () => {
    expect(runWeeklyCheck([forkPr]).created).toBe(true);
  });

  it("opens the pull request when the only open one comes from a deleted fork", () => {
    expect(runWeeklyCheck([deletedForkPr]).created).toBe(true);
  });

  it("opens the pull request when none is open", () => {
    expect(runWeeklyCheck([]).created).toBe(true);
  });

  it("skips when this repository's dev pull request is open", () => {
    const run = runWeeklyCheck([forkPr, sameRepoPr]);
    expect(run.created).toBe(false);
    expect(run.output).toContain("An open dev -> main pull request already exists.");
  });
});
