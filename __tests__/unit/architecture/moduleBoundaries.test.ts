import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const SOURCE_ROOTS = ["app", "components", "hooks", "lib", "templates", "types"] as const;

function collectSourceFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        files.push(path.relative(REPO_ROOT, fullPath).replace(/\\/g, "/"));
      }
    }
  };
  for (const root of SOURCE_ROOTS) {
    walk(path.join(REPO_ROOT, root));
  }
  return files.sort();
}

function resolveImport(fromFile: string, specifier: string, fileSet: Set<string>): string | null {
  let base: string;
  if (specifier.startsWith("@/")) {
    base = specifier.slice(2);
  } else if (specifier.startsWith(".")) {
    base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  } else {
    return null;
  }

  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ];
  return candidates.find((candidate) => fileSet.has(candidate)) ?? null;
}

function extractImports(content: string): Array<{ specifier: string; isTypeOnly: boolean }> {
  const results: Array<{ specifier: string; isTypeOnly: boolean }> = [];
  const pattern = /(?:import|export)\s+(type\s+)?[\s\S]*?\s+from\s+["']([^"']+)["']/g;
  for (const match of content.matchAll(pattern)) {
    results.push({ specifier: match[2], isTypeOnly: Boolean(match[1]) });
  }
  return results;
}

function findStronglyConnectedComponents(graph: Map<string, string[]>): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  const strongConnect = (node: string) => {
    indices.set(node, index);
    lowlink.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);

    for (const neighbor of graph.get(node) ?? []) {
      if (!indices.has(neighbor)) {
        strongConnect(neighbor);
        lowlink.set(node, Math.min(lowlink.get(node)!, lowlink.get(neighbor)!));
      } else if (onStack.has(neighbor)) {
        lowlink.set(node, Math.min(lowlink.get(node)!, indices.get(neighbor)!));
      }
    }

    if (lowlink.get(node) === indices.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      if (component.length > 1) {
        sccs.push(component.sort());
      }
    }
  };

  for (const node of graph.keys()) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }
  return sccs;
}

describe("architecture module boundaries", () => {
  const files = collectSourceFiles();
  const fileSet = new Set(files);
  const fileContents = new Map(
    files.map((file) => [file, fs.readFileSync(path.join(REPO_ROOT, file), "utf8")])
  );

  it("has zero circular dependencies across source modules", () => {
    const graph = new Map<string, string[]>();
    for (const file of files) {
      const deps = new Set<string>();
      for (const imp of extractImports(fileContents.get(file)!)) {
        if (imp.isTypeOnly) continue;
        const resolved = resolveImport(file, imp.specifier, fileSet);
        if (resolved && resolved !== file) {
          deps.add(resolved);
        }
      }
      graph.set(file, [...deps].sort());
    }

    expect(findStronglyConnectedComponents(graph)).toEqual([]);
  });

  it("enforces strictly downward layer boundaries", () => {
    const violations: string[] = [];

    for (const file of files) {
      for (const imp of extractImports(fileContents.get(file)!)) {
        const target = resolveImport(file, imp.specifier, fileSet);
        if (!target) continue;

        if (file.startsWith("types/") && !target.startsWith("types/")) {
          violations.push(`${file} -> ${target} (types/ must not import outside types/)`);
        }
        if (
          file.startsWith("templates/") &&
          !target.startsWith("templates/") &&
          !target.startsWith("types/") &&
          !target.startsWith("lib/utils/")
        ) {
          violations.push(`${file} -> ${target} (templates/ may only import templates/, types/, and lib/utils/)`);
        }
        if (file.startsWith("lib/auth/") && (target.startsWith("lib/hydration/") || target.startsWith("lib/history/") || target.startsWith("lib/graph/"))) {
          violations.push(`${file} -> ${target} (lib/auth/ must not import higher lib layers)`);
        }
        if (file.startsWith("lib/graph/") && target.startsWith("lib/hydration/")) {
          violations.push(`${file} -> ${target} (lib/graph/ must not import lib/hydration/)`);
        }
        if (file.startsWith("lib/graph/") && file !== "lib/graph/client.ts" && target.startsWith("lib/auth/")) {
          violations.push(`${file} -> ${target} (only lib/graph/client.ts may import lib/auth/)`);
        }
        if (file.startsWith("lib/history/") && (target === "lib/hydration/executionStateStore.ts" || target === "lib/hydration/reporter.ts")) {
          violations.push(`${file} -> ${target} (lib/history/ must not import executionStateStore or reporter)`);
        }
        if (file.startsWith("lib/") && (target.startsWith("app/") || target.startsWith("components/") || target.startsWith("hooks/"))) {
          violations.push(`${file} -> ${target} (lib/ must not import UI layers)`);
        }
        if ((file.startsWith("components/") || file.startsWith("hooks/")) && target.startsWith("app/")) {
          violations.push(`${file} -> ${target} (components/ and hooks/ must not import app/)`);
        }
        if (file.startsWith("components/") && target === "lib/hydration/types.ts") {
          violations.push(`${file} -> ${target} (components/ must not import internal lib/hydration/types.ts)`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("keeps every direct zod import inside lib/utils/zod.ts for CSP safety", () => {
    const directZodImporters: string[] = [];
    for (const file of files) {
      if (file === "lib/utils/zod.ts") continue;
      if (/from\s+["']zod["']/.test(fileContents.get(file)!)) {
        directZodImporters.push(file);
      }
    }
    expect(directZodImporters).toEqual([]);
  });

  it("forbids hardcoded localStorage and sessionStorage string keys outside lib/storageKeys.ts", () => {
    const violations: string[] = [];
    const literalKeyPattern = /(?:localStorage|sessionStorage)\.(?:getItem|setItem|removeItem)\(\s*["'`][^"'`]+["'`]/;
    for (const file of files) {
      if (file === "lib/storageKeys.ts") continue;
      if (literalKeyPattern.test(fileContents.get(file)!)) {
        violations.push(file);
      }
    }
    expect(violations).toEqual([]);
  });

  it("forbids removed legacy aliases and deprecated encoding APIs", () => {
    const violations: string[] = [];
    for (const file of files) {
      const content = fileContents.get(file)!;
      if (/\bpostNoRetry\b/.test(content)) {
        violations.push(`${file} references removed postNoRetry alias`);
      }
      if (/btoa\s*\(\s*unescape\s*\(/.test(content)) {
        violations.push(`${file} uses deprecated btoa(unescape(...)); use utf8ToBase64`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("URL-encodes every dynamic OData $filter interpolation in lib/graph/", () => {
    const violations: string[] = [];
    const graphFiles = files.filter((file) => file.startsWith("lib/graph/"));
    const filterInterpPattern = /\$filter=\$\{([^}]+)\}/g;

    for (const file of graphFiles) {
      const content = fileContents.get(file)!;
      for (const match of content.matchAll(filterInterpPattern)) {
        const expr = match[1].trim();
        if (expr.includes("encodeURIComponent(")) continue;
        if (/^[A-Za-z_$][\w$]*$/.test(expr)) {
          const encodedDecl = new RegExp(`(?:const|let)\\s+${expr}\\s*=\\s*encodeURIComponent\\(`);
          if (encodedDecl.test(content)) continue;
        }
        violations.push(`${file} interpolates unencoded OData $filter=\${${expr}}`);
      }
    }

    expect(violations).toEqual([]);
  });

  it("forbids swallowing Graph read errors as null/false inside lib/graph/ lookup helpers", () => {
    const violations: string[] = [];
    const graphFiles = files.filter((file) => file.startsWith("lib/graph/"));
    const lookupFnPattern =
      /(?:export\s+)?async\s+function\s+(find\w+|get\w+ByName|\w+Exists)\s*\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g;
    const swallowCatchPattern = /catch\s*(?:\([^)]*\))?\s*\{[\s\S]*?return\s+(?:null|false)\s*;[\s\S]*?\}/;

    for (const file of graphFiles) {
      const content = fileContents.get(file)!;
      for (const match of content.matchAll(lookupFnPattern)) {
        const fnName = match[1];
        const body = match[2];
        if (swallowCatchPattern.test(body)) {
          violations.push(`${file}:${fnName} catches errors and returns null/false; let lookup errors propagate`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
