import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  AUTHOR_LOGIN,
  BASE_REF,
  HEAD_REF,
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

  it("tests and merges inside the sync workflow", () => {
    const workflow = readFileSync(path.join(ROOT, ".github/workflows/sync-winget-versions.yml"), "utf8");

    expect(workflow).not.toContain("pull_request_target:");
    const testAt = workflow.indexOf("name: Test the catalog change");
    const createAt = workflow.indexOf("name: Create Pull Request");
    const mergeAt = workflow.indexOf("name: Merge the pull request");
    expect(testAt).toBeGreaterThan(0);
    expect(createAt).toBeGreaterThan(testAt);
    expect(mergeAt).toBeGreaterThan(createAt);
    expect(workflow).toContain("steps.tests.outcome == 'success'");
    expect(workflow).toContain("steps.tests.outcome == 'failure'");
    expect(workflow).toContain("npm run type-check");
    expect(workflow).toContain("npm run lint");
    expect(workflow).toContain("npm run test:run");
    expect(workflow).toContain("npm run build");
    expect(workflow).toContain("node scripts/winget-sync-pr.js evaluate");
    expect(workflow).toContain("gh pr merge");
    expect(workflow).toContain("--squash");
    expect(workflow).toContain("--match-head-commit");
    expect(workflow).toContain('gh api --paginate --slurp "repos/${REPO}/pulls/${PR_NUMBER}/files?per_page=100" | jq \'add\'');
    expect(workflow).not.toMatch(/--slurp[^\n]*--jq/);
  });
});
