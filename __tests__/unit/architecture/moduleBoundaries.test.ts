import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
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

  it("URL-encodes every dynamic OData $filter expression across lib/", () => {
    const violations: string[] = [];
    const libFiles = files.filter((file) => file.startsWith("lib/") && file.endsWith(".ts"));

    const unwrapExpr = (node: ts.Expression): ts.Expression => {
      let current = node;
      while (
        ts.isParenthesizedExpression(current) ||
        ts.isAsExpression(current) ||
        ts.isTypeAssertionExpression(current) ||
        ts.isNonNullExpression(current) ||
        ts.isSatisfiesExpression(current)
      ) {
        current = current.expression;
      }
      return current;
    };

    const isDirectEncodeURIComponent = (node: ts.Expression): boolean => {
      const expr = unwrapExpr(node);
      return (
        ts.isCallExpression(expr) &&
        ts.isIdentifier(expr.expression) &&
        expr.expression.text === "encodeURIComponent"
      );
    };

    const bindingNamesInPattern = (binding: ts.BindingName): string[] => {
      if (ts.isIdentifier(binding)) return [binding.text];
      const names: string[] = [];
      for (const el of binding.elements) {
        if (ts.isBindingElement(el)) names.push(...bindingNamesInPattern(el.name));
      }
      return names;
    };

    const isEncodedConstIdentifierInScope = (name: string, fromNode: ts.Node): boolean => {
      let current: ts.Node | undefined = fromNode.parent;
      while (current) {
        // Check parameters on enclosing function-likes (nearest binding wins -> shadows outer const)
        if (ts.isFunctionLike(current)) {
          for (const param of current.parameters) {
            if (bindingNamesInPattern(param.name).includes(name)) return false;
          }
        }
        // Check catch variable binding
        if (ts.isCatchClause(current) && current.variableDeclaration) {
          if (bindingNamesInPattern(current.variableDeclaration.name).includes(name)) return false;
        }
        // Check loop initializer bindings (for / for..of / for..in)
        if (
          (ts.isForOfStatement(current) || ts.isForInStatement(current) || ts.isForStatement(current)) &&
          current.initializer &&
          ts.isVariableDeclarationList(current.initializer)
        ) {
          for (const decl of current.initializer.declarations) {
            if (bindingNamesInPattern(decl.name).includes(name)) return false;
          }
        }
        // Check statements in block or source file (nearest declaration wins; must be const initialized from encodeURIComponent)
        if (ts.isBlock(current) || ts.isSourceFile(current)) {
          for (const stmt of current.statements) {
            if (stmt.pos >= fromNode.pos) continue;
            if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) return false;
            if (!ts.isVariableStatement(stmt)) continue;
            const isConst = (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0;
            for (const decl of stmt.declarationList.declarations) {
              const bound = bindingNamesInPattern(decl.name);
              if (!bound.includes(name)) continue;
              if (
                isConst &&
                ts.isIdentifier(decl.name) &&
                decl.initializer &&
                isDirectEncodeURIComponent(decl.initializer)
              ) {
                return true;
              }
              return false;
            }
          }
        }
        current = current.parent;
      }
      return false;
    };

    const isSafeFilterExpr = (node: ts.Expression): boolean => {
      const expr = unwrapExpr(node);
      if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return true;
      if (isDirectEncodeURIComponent(expr)) return true;
      if (ts.isIdentifier(expr) && isEncodedConstIdentifierInScope(expr.text, expr)) return true;
      return false;
    };

    const FILTER_START_PATTERN = /\$filter=/i;

    for (const file of libFiles) {
      const content = fileContents.get(file)!;
      const sourceFile = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);

      const visit = (node: ts.Node) => {
        if (ts.isTemplateExpression(node)) {
          let inFilter = FILTER_START_PATTERN.test(node.head.text);
          if (inFilter) {
            const afterFilter = node.head.text.slice(node.head.text.search(FILTER_START_PATTERN) + 8);
            if (afterFilter.includes("&")) inFilter = false;
          }
          for (const span of node.templateSpans) {
            if (inFilter && !isSafeFilterExpr(span.expression)) {
              const line = sourceFile.getLineAndCharacterOfPosition(span.expression.getStart(sourceFile)).line + 1;
              violations.push(`${file}:${line} interpolates unencoded expression into OData $filter=`);
            }
            const litText = span.literal.text;
            if (FILTER_START_PATTERN.test(litText)) {
              const afterFilter = litText.slice(litText.search(FILTER_START_PATTERN) + 8);
              inFilter = !afterFilter.includes("&");
            } else if (inFilter && litText.includes("&")) {
              inFilter = false;
            }
          }
        } else if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.PlusToken
        ) {
          const leftText = node.left.getText(sourceFile);
          if (FILTER_START_PATTERN.test(leftText)) {
            const afterFilter = leftText.slice(leftText.search(FILTER_START_PATTERN) + 8);
            if (!afterFilter.includes("&") && !isSafeFilterExpr(node.right)) {
              const line = sourceFile.getLineAndCharacterOfPosition(node.right.getStart(sourceFile)).line + 1;
              violations.push(`${file}:${line} concatenates unencoded expression into OData $filter=`);
            }
          }
        }

        ts.forEachChild(node, visit);
      };

      visit(sourceFile);
    }

    expect(violations).toEqual([]);
  });

  it("forbids swallowing Graph read errors inside lib/graph/ lookup helpers", () => {
    const violations: string[] = [];
    const graphFiles = files.filter((file) => file.startsWith("lib/graph/") && file.endsWith(".ts"));
    const LOOKUP_NAME_PATTERN = /^(?:find|get|list|fetch|read|check)|Exists$/;
    // Explicitly documented non-lookup helpers whose catch clauses intentionally do not end with throw
    const ALLOWLISTED_SWALLOW_FUNCTIONS = new Set([
      "lib/graph/client.ts:getHeaders",
      "lib/graph/prerequisites.ts:checkPermissions",
      "lib/graph/groups.ts:getProvisioningClientServicePrincipalId",
    ]);

    const getEnclosingFunctionName = (fn: ts.FunctionLikeDeclaration): string | null => {
      if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text;
      if (ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) return fn.parent.name.text;
      if (ts.isPropertyAssignment(fn.parent) && (ts.isIdentifier(fn.parent.name) || ts.isStringLiteral(fn.parent.name))) {
        return fn.parent.name.text;
      }
      return null;
    };

    const statementEndsWithThrow = (stmt: ts.Statement): boolean => {
      if (ts.isThrowStatement(stmt)) return true;
      if (ts.isBlock(stmt)) return blockEndsWithThrow(stmt);
      if (ts.isIfStatement(stmt) && stmt.elseStatement) {
        return statementEndsWithThrow(stmt.thenStatement) && statementEndsWithThrow(stmt.elseStatement);
      }
      return false;
    };

    const blockEndsWithThrow = (block: ts.Block): boolean => {
      if (block.statements.length === 0) return false;
      return statementEndsWithThrow(block.statements[block.statements.length - 1]);
    };

    for (const file of graphFiles) {
      const content = fileContents.get(file)!;
      const sourceFile = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);

      const visit = (node: ts.Node) => {
        if (
          ts.isFunctionDeclaration(node) ||
          ts.isArrowFunction(node) ||
          ts.isFunctionExpression(node) ||
          ts.isMethodDeclaration(node)
        ) {
          const fnName = getEnclosingFunctionName(node);
          if (fnName && LOOKUP_NAME_PATTERN.test(fnName) && !ALLOWLISTED_SWALLOW_FUNCTIONS.has(`${file}:${fnName}`) && node.body) {
            const inspectLookupBody = (inner: ts.Node) => {
              if (ts.isCatchClause(inner) && !blockEndsWithThrow(inner.block)) {
                const line = sourceFile.getLineAndCharacterOfPosition(inner.getStart(sourceFile)).line + 1;
                violations.push(`${file}:${line} (${fnName}) catch block does not end with throw`);
              }
              if (
                ts.isCallExpression(inner) &&
                ts.isPropertyAccessExpression(inner.expression) &&
                inner.expression.name.text === "catch" &&
                inner.arguments.length > 0 &&
                !inner.expression.expression.getText(sourceFile).endsWith(".json()")
              ) {
                const handler = inner.arguments[0];
                if (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) {
                  const rethrows = ts.isBlock(handler.body) && blockEndsWithThrow(handler.body);
                  if (!rethrows) {
                    const line = sourceFile.getLineAndCharacterOfPosition(inner.getStart(sourceFile)).line + 1;
                    violations.push(`${file}:${line} (${fnName}) .catch() handler does not end with throw`);
                  }
                }
              }
              ts.forEachChild(inner, inspectLookupBody);
            };
            inspectLookupBody(node.body);
          }
        }
        ts.forEachChild(node, visit);
      };

      visit(sourceFile);
    }

    expect(violations).toEqual([]);
  });
});
