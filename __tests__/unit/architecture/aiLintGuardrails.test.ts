import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Linter } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { describe, expect, it } from "vitest";
import { aiLintPlugin } from "@/scripts/eslint/ai-lint-plugin.mjs";
import {
  analyzeSnippet,
  collectProductionMetrics,
  compareBaselineMonotonicity,
  compareRatchetBaseline,
  validateBaselineMetadata,
} from "@/scripts/eslint/ai-lint-metrics.mjs";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const BASELINE_PATH = path.join(REPO_ROOT, "scripts/eslint/ai-lint-baseline.json");

interface BaselineManifest {
  schemaVersion: number;
  thresholds: Record<string, number>;
  totals: Record<string, number>;
  files: Record<string, Record<string, number>>;
}

function lintWithRule(
  code: string,
  ruleName: string,
  filename = "components/Sample.tsx",
  options: { ruleOptions?: unknown[]; cwd?: string } = {},
) {
  const linter = new Linter({ configType: "flat", cwd: options.cwd ?? REPO_ROOT });
  const ruleEntry =
    options.ruleOptions && options.ruleOptions.length > 0
      ? ["error", ...options.ruleOptions]
      : "error";
  return linter.verify(
    code,
    [
      {
        files: ["**/*.ts", "**/*.tsx"],
        languageOptions: {
          parser: tsParser,
          parserOptions: {
            ecmaVersion: 2022,
            sourceType: "module",
            ecmaFeatures: { jsx: true },
          },
        },
        plugins: { "ai-lint": aiLintPlugin as unknown as Record<string, unknown> },
        rules: { [`ai-lint/${ruleName}`]: ruleEntry as never },
      },
    ],
    { filename },
  );
}

describe("ai-lint ESLint plugin mutation self-tests", () => {
  it("no-empty-catch: rejects empty/comment-only catch blocks and accepts explicit handling", () => {
    const emptyCatch = lintWithRule(`try { run(); } catch { /* ignore */ }`, "no-empty-catch");
    expect(emptyCatch).toHaveLength(1);
    expect(emptyCatch[0].ruleId).toBe("ai-lint/no-empty-catch");

    const handledCatch = lintWithRule(
      `try { run(); } catch (error) { console.error(error); throw error; }`,
      "no-empty-catch",
    );
    expect(handledCatch).toHaveLength(0);
  });

  it("no-unsafe-type-cast: rejects as any / as unknown as T and accepts as const / typed narrowing", () => {
    const unsafe = lintWithRule(
      `const a = input as any; const b = input as unknown as string;`,
      "no-unsafe-type-cast",
    );
    expect(unsafe).toHaveLength(2);
    expect(unsafe.every((msg) => msg.ruleId === "ai-lint/no-unsafe-type-cast")).toBe(true);

    const safe = lintWithRule(
      `const a = ["x", "y"] as const; const b: string = String(input);`,
      "no-unsafe-type-cast",
    );
    expect(safe).toHaveLength(0);
  });

  it("no-boolean-flag-soup: rejects >=3 bool params and >=4 bool useState flags, accepts discriminated unions", () => {
    const soup = lintWithRule(
      `function Panel(a: boolean, b: boolean, c: boolean) {
         const [f1] = useState(false);
         const [f2] = useState<boolean>(true);
         const [f3] = useState(false);
         const [f4] = useState(true);
         return a && b && c && f1 && f2 && f3 && f4;
       }`,
      "no-boolean-flag-soup",
    );
    expect(soup).toHaveLength(2);

    const clean = lintWithRule(
      `function Panel(opts: { mode: "preview" | "live"; state: "idle" | "done" }) {
         const [phase] = useState<"idle" | "running" | "done">("idle");
         const [isOpen] = useState(false);
         return phase === "idle" && isOpen && opts.mode === "live";
       }`,
      "no-boolean-flag-soup",
    );
    expect(clean).toHaveLength(0);
  });

  it("no-magic-timeout: rejects bare, window/globalThis, and constant-expression delays; accepts named constants and 0ms", () => {
    const magic = lintWithRule(
      `setTimeout(() => retry(), 2500);
       setInterval(() => poll(), 1000);
       window.setTimeout(() => defer(), 200);
       globalThis.setInterval(() => ping(), 5 * 1000);`,
      "no-magic-timeout",
    );
    expect(magic).toHaveLength(4);

    const named = lintWithRule(
      `const RETRY_DELAY_MS = 2500;
       const POLL_MS = 1000;
       setTimeout(() => retry(), RETRY_DELAY_MS);
       setInterval(() => poll(), POLL_MS);
       window.setTimeout(() => defer(), RETRY_DELAY_MS);
       globalThis.setInterval(() => ping(), POLL_MS * 2);
       setTimeout(flush, 0);`,
      "no-magic-timeout",
    );
    expect(named).toHaveLength(0);
  });

  it("layer-boundaries: rejects static imports, re-exports, dynamic imports, nested /types files, and checkout paths under /types/", () => {
    const compToGraph = lintWithRule(
      `import { createGraphClient } from "@/lib/graph/client";`,
      "layer-boundaries",
      "components/wizard/Panel.tsx",
    );
    const compToGraphRel = lintWithRule(
      `import { createGraphClient } from "../../lib/graph/client";`,
      "layer-boundaries",
      "components/wizard/Panel.tsx",
    );
    const compToGraphAliasedDotDot = lintWithRule(
      `import { createGraphClient } from "@/components/../lib/graph/client";`,
      "layer-boundaries",
      "components/wizard/Panel.tsx",
    );
    const compReexportGraph = lintWithRule(
      `export { createGraphClient } from "@/lib/graph/client";
       export * from "@/lib/graph/groups";`,
      "layer-boundaries",
      "components/wizard/Panel.tsx",
    );
    const compDynamicGraph = lintWithRule(
      `async function load() { return await import("@/lib/graph/client"); }`,
      "layer-boundaries",
      "components/wizard/Panel.tsx",
    );
    const graphToHydrationTypes = lintWithRule(
      `import type { ExecutionContext } from "@/lib/hydration/types";`,
      "layer-boundaries",
      "lib/graph/groups.ts",
    );
    const hydrationToComponentTypes = lintWithRule(
      `import type { Step } from "@/components/wizard/types";`,
      "layer-boundaries",
      "lib/hydration/engine.ts",
    );
    const hooksToComponents = lintWithRule(
      `import { Button } from "@/components/ui/button";`,
      "layer-boundaries",
      "hooks/useExample.ts",
    );
    const typesToLib = lintWithRule(
      `import { createGraphClient } from "@/lib/graph/client";`,
      "layer-boundaries",
      "types/example.ts",
    );
    const checkoutUnderTypesDir = lintWithRule(
      `import { createGraphClient } from "@/lib/graph/client";`,
      "layer-boundaries",
      "/tmp/types/repo/components/wizard/Panel.tsx",
      { cwd: "/tmp/types/repo" },
    );
    const runFromSubdirectory = lintWithRule(
      `import { createGraphClient } from "@/lib/graph/client";`,
      "layer-boundaries",
      path.join(REPO_ROOT, "components/wizard/Panel.tsx"),
      { cwd: path.join(REPO_ROOT, "components") },
    );

    expect(compToGraph).toHaveLength(1);
    expect(compToGraphRel).toHaveLength(1);
    expect(compToGraphAliasedDotDot).toHaveLength(1);
    expect(compReexportGraph).toHaveLength(2);
    expect(compDynamicGraph).toHaveLength(1);
    expect(graphToHydrationTypes).toHaveLength(1);
    expect(hydrationToComponentTypes).toHaveLength(1);
    expect(hooksToComponents).toHaveLength(1);
    expect(typesToLib).toHaveLength(1);
    expect(checkoutUnderTypesDir).toHaveLength(1);
    expect(runFromSubdirectory).toHaveLength(1);

    const validCompToHook = lintWithRule(
      `import { useDriftScan } from "@/hooks/useDriftScan";`,
      "layer-boundaries",
      "components/drift/DriftScanView.tsx",
    );
    const validHookToGraph = lintWithRule(
      `import { createGraphClient } from "@/lib/graph/client";`,
      "layer-boundaries",
      "hooks/useDriftScan.ts",
    );
    const validGraphToTypes = lintWithRule(
      `import type { DeviceGroup } from "@/types/graph";`,
      "layer-boundaries",
      "lib/graph/groups.ts",
    );
    const validCheckoutUnderTypesDir = lintWithRule(
      `import { useDriftScan } from "@/hooks/useDriftScan";`,
      "layer-boundaries",
      "/tmp/types/repo/components/drift/DriftScanView.tsx",
      { cwd: "/tmp/types/repo" },
    );
    expect(validCompToHook).toHaveLength(0);
    expect(validHookToGraph).toHaveLength(0);
    expect(validGraphToTypes).toHaveLength(0);
    expect(validCheckoutUnderTypesDir).toHaveLength(0);
  });

  it("no-trivial-passthrough-wrapper: rejects bare arg-forwarding wrappers and accepts member predicates, type guards, and callbacks", () => {
    const wrapper = lintWithRule(
      `async function fetchWrapper(url: string) { return await fetch(url); }
       const syncWrapper = (x: string) => trimValue(x);`,
      "no-trivial-passthrough-wrapper",
    );
    expect(wrapper).toHaveLength(2);

    const valid = lintWithRule(
      `const KNOWN = new Set(["a", "b"]);
       const ASCII = /^[\\x20-\\x7e]*$/;
       function isKnown(value: string): value is "a" | "b" { return KNOWN.has(value); }
       function isAscii(value: string): boolean { return ASCII.test(value); }
       async function fetchJson(url: string) { const res = await fetch(url); return res.json(); }
       const mapped = ["a"].map((item) => item.trim());`,
      "no-trivial-passthrough-wrapper",
    );
    expect(valid).toHaveLength(0);
  });
});

describe("ai-lint AST metric detectors mutation self-tests", () => {
  it(
    "detects unsafeTypeCasts, nonNullAssertions, and unionDefaultSwitches while accepting clean fixtures",
    () => {
      const bad = analyzeSnippet(
        `type Mode = "a" | "b" | "c";
         export function bad(x: unknown, y: string | null, mode: Mode) {
           const cast = x as unknown as number;
           const len = y!.length;
           switch (mode) {
             case "a": return cast + len;
             default: return 0;
           }
         }`,
        "bad.ts",
      );
      expect(bad.unsafeTypeCasts).toBe(1);
      expect(bad.nonNullAssertions).toBe(1);
      expect(bad.unionDefaultSwitches).toBe(1);

      const good = analyzeSnippet(
        `type Mode = "a" | "b" | "c";
         export function good(y: string | null, mode: Mode) {
           const len = y ? y.length : 0;
           switch (mode) {
             case "a": return len + 1;
             case "b": return len + 2;
             case "c": return len + 3;
           }
         }`,
        "good.ts",
      );
      expect(good.unsafeTypeCasts).toBe(0);
      expect(good.nonNullAssertions).toBe(0);
      expect(good.unionDefaultSwitches).toBe(0);

      // Distinguishes numeric vs string literals ("1" vs 1) and tracks boolean literal members.
      const mixedCollision = analyzeSnippet(
        `type Mixed = 1 | "1";
         export function mixed(value: Mixed) {
           switch (value) {
             case 1: return "num";
             default: return "other";
           }
         }`,
        "mixed.ts",
      );
      expect(mixedCollision.unionDefaultSwitches).toBe(1);

      const boolSwitch = analyzeSnippet(
        `export function boolIncomplete(flag: boolean) {
           switch (flag) {
             case true: return 1;
             default: return 0;
           }
         }
         export function boolComplete(flag: boolean) {
           switch (flag) {
             case true: return 1;
             case false: return 0;
           }
         }`,
        "boolSwitch.ts",
      );
      expect(boolSwitch.unionDefaultSwitches).toBe(1);
    },
    15_000,
  );

  it(
    "counts logical operator sequences in non-condition expressions without double-counting if/loop conditions",
    () => {
      const exprLogical = analyzeSnippet(
        `export function exprHeavy(a: boolean, b: boolean, c: boolean, d: boolean) {
           const x1 = a && b || c && d || a && c;
           const x2 = a && b || c && d || a && c;
           const x3 = a && b || c && d || a && c;
           return (x1 && x2 || x3 && a);
         }`,
        "exprLogical.ts",
      );
      expect(exprLogical.cognitiveComplexityGt15).toBe(1);

      // 7 sequential `if (a && b)` statements = 7 * (1 if + 1 logical seq) = 14 CC (<= 15).
      // Double-counting logical conditions would score 7 * 3 = 21 CC (> 15).
      const sevenConditionChecks = analyzeSnippet(
        `export function sevenChecks(a: boolean, b: boolean) {
           let n = 0;
           if (a && b) n += 1;
           if (a && b) n += 1;
           if (a && b) n += 1;
           if (a && b) n += 1;
           if (a && b) n += 1;
           while (a && b) break;
           for (let i = 0; i < 1 && a; i += 1) n += 1;
           return n;
         }`,
        "sevenChecks.ts",
      );
      expect(sevenConditionChecks.cognitiveComplexityGt15).toBe(0);

      // Adding one more `if (a && b)` brings CC to 16 (> 15), confirming exact boundary accounting.
      const eightConditionChecks = analyzeSnippet(
        `export function eightChecks(a: boolean, b: boolean) {
           let n = 0;
           if (a && b) n += 1;
           if (a && b) n += 1;
           if (a && b) n += 1;
           if (a && b) n += 1;
           if (a && b) n += 1;
           if (a && b) n += 1;
           while (a && b) break;
           for (let i = 0; i < 1 && a; i += 1) n += 1;
           return n;
         }`,
        "eightChecks.ts",
      );
      expect(eightConditionChecks.cognitiveComplexityGt15).toBe(1);
    },
    15_000,
  );

  it(
    "detects complexity and nesting in named functions, anonymous callbacks, constructors, getters, and class arrows",
    () => {
      const deepBody = `
        for (const x of items) {
          if (x > 0) {
            if (ok && x < 100 || x === 5) {
              try {
                if (x % 2 === 0) {
                  return x > 10 ? x : 10;
                }
              } catch (error) {
                throw error;
              }
            }
          }
        }
        return 0;
      `;

      const inCallback = analyzeSnippet(
        `declare function useEffect(fn: () => void): void;
         export function Sample(items: number[], ok: boolean) {
           useEffect(() => {
             for (const x of items) {
               if (x > 0) {
                 if (ok && x < 100 || x === 5) {
                   try {
                     if (x % 2 === 0) {
                       void (x > 10 ? x : 10);
                     }
                   } catch (error) {
                     throw error;
                   }
                 }
               }
             }
           });
         }`,
        "callback.ts",
      );
      expect(inCallback.maxDepthGt4).toBe(1);
      expect(inCallback.cognitiveComplexityGt15).toBe(1);

      const inClassMembers = analyzeSnippet(
        `export class Sample {
           private items: number[] = [];
           private ok = true;
           constructor(items: number[], ok: boolean) {
             for (const x of items) {
               if (x > 0) {
                 if (ok && x < 100 || x === 5) {
                   try {
                     if (x % 2 === 0) {
                       this.items.push(x > 10 ? x : 10);
                     }
                   } catch (error) {
                     throw error;
                   }
                 }
               }
             }
           }
           get value(): number {
             const items = this.items;
             const ok = this.ok;
             ${deepBody}
           }
           compute = (items: number[], ok: boolean): number => {
             ${deepBody}
           };
         }`,
        "classMembers.ts",
      );
      expect(inClassMembers.maxDepthGt4).toBe(3);
      expect(inClassMembers.cognitiveComplexityGt15).toBe(3);

      const longBody = Array.from({ length: 85 }, (_, index) => `const v${index} = ${index};`).join("\n");
      const longTs = analyzeSnippet(`export function tooLong() {\n${longBody}\nreturn v0;\n}`, "long.ts");
      const sameInTsx = analyzeSnippet(`export function okInTsx() {\n${longBody}\nreturn v0;\n}`, "ok.tsx");
      expect(longTs.functionLinesOverLimit).toBe(1);
      expect(sameInTsx.functionLinesOverLimit).toBe(0);
    },
    15_000,
  );

  it("ratchet comparator blocks new violations, ceiling increases, stale ceilings, and metadata drift", () => {
    const baseline = {
      "lib/legacy.ts": { unsafeTypeCasts: 2, nonNullAssertions: 1 },
    };

    expect(
      compareRatchetBaseline(
        { "lib/legacy.ts": { unsafeTypeCasts: 2, nonNullAssertions: 1 } },
        baseline,
      ),
    ).toEqual({ regressions: [], staleCeilings: [] });

    const newFileViolation = compareRatchetBaseline(
      {
        "lib/legacy.ts": { unsafeTypeCasts: 2, nonNullAssertions: 1 },
        "lib/newFile.ts": { unsafeTypeCasts: 1 },
      },
      baseline,
    );
    expect(newFileViolation.regressions).toHaveLength(1);
    expect(newFileViolation.regressions[0]).toContain("lib/newFile.ts");

    const increased = compareRatchetBaseline(
      { "lib/legacy.ts": { unsafeTypeCasts: 3, nonNullAssertions: 1 } },
      baseline,
    );
    expect(increased.regressions).toHaveLength(1);
    expect(increased.regressions[0]).toContain("increased to 3");

    const stale = compareRatchetBaseline(
      { "lib/legacy.ts": { unsafeTypeCasts: 1, nonNullAssertions: 1 } },
      baseline,
    );
    expect(stale.staleCeilings).toHaveLength(1);
    expect(stale.staleCeilings[0]).toContain("stale");

    const metadataErrors = validateBaselineMetadata({
      thresholds: {
        maxCognitiveComplexity: 99,
        maxNestingDepth: 4,
        tsMaxFunctionLines: 80,
        tsxMaxFunctionLines: 150,
      },
      totals: {
        unsafeTypeCasts: 99,
        nonNullAssertions: 1,
        unionDefaultSwitches: 0,
        maxDepthGt4: 0,
        cognitiveComplexityGt15: 0,
        functionLinesOverLimit: 0,
      },
      files: baseline,
    });
    expect(metadataErrors).toHaveLength(2);
    expect(metadataErrors[0]).toContain("thresholds.maxCognitiveComplexity");
    expect(metadataErrors[1]).toContain("totals.unsafeTypeCasts");

    const baseManifest = {
      thresholds: {
        maxCognitiveComplexity: 15,
        maxNestingDepth: 4,
        tsMaxFunctionLines: 80,
        tsxMaxFunctionLines: 150,
      },
      files: {
        "lib/legacy.ts": { unsafeTypeCasts: 2, nonNullAssertions: 1 },
      },
    };
    expect(
      compareBaselineMonotonicity(baseManifest, {
        ...baseManifest,
        files: { "lib/legacy.ts": { unsafeTypeCasts: 1, nonNullAssertions: 1 } },
      }),
    ).toEqual([]);
    const monoViolations = compareBaselineMonotonicity(baseManifest, {
      thresholds: { ...baseManifest.thresholds, maxCognitiveComplexity: 20 },
      files: {
        "lib/legacy.ts": { unsafeTypeCasts: 3, nonNullAssertions: 1 },
        "lib/added.ts": { nonNullAssertions: 1 },
      },
    });
    expect(monoViolations).toHaveLength(3);
    expect(monoViolations[0]).toContain("thresholds.maxCognitiveComplexity");
    expect(monoViolations[1]).toContain("lib/legacy.ts: unsafeTypeCasts ceiling raised");
    expect(monoViolations[2]).toContain("lib/added.ts: new baseline entry added");
  });
});

type GitRunner = (args: string[]) => string;

type BaseBaselineResult =
  | { status: "loaded"; manifest: BaselineManifest }
  | { status: "skipped"; reason: string };

function resolveBaseBranchBaseline(options?: {
  githubBaseRef?: string;
  runGit?: GitRunner;
}): BaseBaselineResult {
  const githubBaseRef =
    options && "githubBaseRef" in options
      ? options.githubBaseRef
      : process.env.GITHUB_BASE_REF;
  const baseRef = githubBaseRef ? `origin/${githubBaseRef}` : "origin/dev";
  const runGit: GitRunner =
    options?.runGit ??
    ((args) =>
      execFileSync("git", args, {
        cwd: REPO_ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }));

  let mergeBase: string;
  try {
    mergeBase = runGit(["merge-base", "HEAD", baseRef]).trim();
  } catch (error) {
    if (githubBaseRef) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Unable to resolve git merge-base against ${baseRef} in PR CI (GITHUB_BASE_REF=${githubBaseRef}). ` +
          `Ensure actions/checkout uses fetch-depth: 0 so base branch history is available. (${detail})`,
      );
    }
    return { status: "skipped", reason: `Base ref ${baseRef} is not available locally` };
  }

  if (!mergeBase) {
    if (githubBaseRef) {
      throw new Error(
        `git merge-base HEAD ${baseRef} returned empty output in PR CI (GITHUB_BASE_REF=${githubBaseRef}). ` +
          `Ensure actions/checkout uses fetch-depth: 0.`,
      );
    }
    return { status: "skipped", reason: `No merge-base found for ${baseRef}` };
  }

  const baselineTreeEntry = runGit([
    "ls-tree",
    "--name-only",
    mergeBase,
    "--",
    "scripts/eslint/ai-lint-baseline.json",
  ]).trim();
  if (!baselineTreeEntry) {
    return {
      status: "skipped",
      reason: `Merge-base ${mergeBase.slice(0, 8)} predates scripts/eslint/ai-lint-baseline.json`,
    };
  }

  const raw = runGit(["show", `${mergeBase}:scripts/eslint/ai-lint-baseline.json`]);
  return { status: "loaded", manifest: JSON.parse(raw) as BaselineManifest };
}

describe("ai-lint base-branch baseline resolution", () => {
  it("fails loudly when GITHUB_BASE_REF is set in PR CI and merge-base cannot be resolved", () => {
    expect(() =>
      resolveBaseBranchBaseline({
        githubBaseRef: "dev",
        runGit: () => {
          throw new Error("fatal: Not a valid object name origin/dev");
        },
      }),
    ).toThrow(/fetch-depth: 0/);

    expect(() =>
      resolveBaseBranchBaseline({
        githubBaseRef: "dev",
        runGit: () => "",
      }),
    ).toThrow(/fetch-depth: 0/);
  });

  it("skips cleanly when merge-base predates ai-lint-baseline.json or when base ref is unavailable locally", () => {
    const predatesBaseline = resolveBaseBranchBaseline({
      githubBaseRef: "dev",
      runGit: (args) => {
        if (args[0] === "merge-base") return "abc1234567890\n";
        if (args[0] === "ls-tree") return "";
        throw new Error(`Unexpected git call: ${args.join(" ")}`);
      },
    });
    expect(predatesBaseline.status).toBe("skipped");

    const localMissingRef = resolveBaseBranchBaseline({
      githubBaseRef: undefined,
      runGit: () => {
        throw new Error("fatal: Not a valid object name origin/dev");
      },
    });
    expect(localMissingRef.status).toBe("skipped");
  });

  it("loads the base-branch baseline manifest when present at merge-base", () => {
    const manifest: BaselineManifest = {
      schemaVersion: 1,
      thresholds: {
        maxCognitiveComplexity: 15,
        maxNestingDepth: 4,
        tsMaxFunctionLines: 80,
        tsxMaxFunctionLines: 150,
      },
      totals: {
        unsafeTypeCasts: 0,
        nonNullAssertions: 0,
        unionDefaultSwitches: 0,
        maxDepthGt4: 0,
        cognitiveComplexityGt15: 0,
        functionLinesOverLimit: 0,
      },
      files: {},
    };

    const loaded = resolveBaseBranchBaseline({
      githubBaseRef: "dev",
      runGit: (args) => {
        if (args[0] === "merge-base") return "abc1234567890\n";
        if (args[0] === "ls-tree") return "scripts/eslint/ai-lint-baseline.json\n";
        if (args[0] === "show") return JSON.stringify(manifest);
        throw new Error(`Unexpected git call: ${args.join(" ")}`);
      },
    });

    expect(loaded).toEqual({ status: "loaded", manifest });
  });
});

describe("ai-lint monotonic production baseline ratchet", () => {
  it(
    "enforces valid manifest metadata, zero new Tier-1/Tier-2 violations, and zero stale ceilings",
    () => {
      const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8")) as BaselineManifest;
      expect(validateBaselineMetadata(baseline)).toEqual([]);

      const { files: actualFiles } = collectProductionMetrics(REPO_ROOT);
      const { regressions, staleCeilings } = compareRatchetBaseline(actualFiles, baseline.files);

      expect(regressions).toEqual([]);
      expect(staleCeilings).toEqual([]);
    },
    30_000,
  );

  it("never raises ceilings or adds new file entries compared to the base branch baseline", (ctx) => {
    if (process.env.IHK_ALLOW_AI_LINT_BASELINE_INCREASE === "1") {
      ctx.skip("IHK_ALLOW_AI_LINT_BASELINE_INCREASE=1 opt-in enabled");
      return;
    }
    const baseResult = resolveBaseBranchBaseline();
    if (baseResult.status === "skipped") {
      ctx.skip(baseResult.reason);
      return;
    }
    const currentManifest = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8")) as BaselineManifest;
    expect(compareBaselineMonotonicity(baseResult.manifest, currentManifest)).toEqual([]);
  });
});
