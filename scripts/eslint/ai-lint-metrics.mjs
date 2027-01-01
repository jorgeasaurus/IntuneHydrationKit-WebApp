/**
 * Deterministic TypeScript AST analyzer for Tier-1/Tier-2 AI-lint guardrails
 * and monotonic per-file baseline ratcheting across production code.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const PRODUCTION_PREFIXES = ["app/", "components/", "hooks/", "lib/", "types/"];

export const RATCHET_METRICS = [
  "unsafeTypeCasts",
  "nonNullAssertions",
  "unionDefaultSwitches",
  "maxDepthGt4",
  "cognitiveComplexityGt15",
  "functionLinesOverLimit",
];

export const TS_MAX_FUNCTION_LINES = 80;
export const TSX_MAX_FUNCTION_LINES = 150;
export const MAX_COGNITIVE_COMPLEXITY = 15;
export const MAX_NESTING_DEPTH = 4;

/**
 * SonarSource S3776 Cognitive Complexity, Max Nesting Depth, and executable code LOC
 * for a TypeScript function-like AST node.
 */
export function computeFunctionMetrics(fnNode, sourceFile) {
  let complexity = 0;
  let maxDepth = 0;

  function isLogicalOperator(kind) {
    return (
      kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      kind === ts.SyntaxKind.BarBarToken ||
      kind === ts.SyntaxKind.QuestionQuestionToken
    );
  }

  function visitLogicalExpression(expr, nesting) {
    const ops = [];
    const nonLogicalLeaves = [];
    function collect(node) {
      if (!node || ts.isFunctionLike(node)) return;
      if (ts.isParenthesizedExpression(node)) {
        collect(node.expression);
        return;
      }
      if (ts.isBinaryExpression(node) && isLogicalOperator(node.operatorToken.kind)) {
        collect(node.left);
        ops.push(node.operatorToken.kind);
        collect(node.right);
        return;
      }
      nonLogicalLeaves.push(node);
    }
    collect(expr);
    if (ops.length > 0) {
      let inc = 1;
      for (let i = 1; i < ops.length; i += 1) {
        if (ops[i] !== ops[i - 1]) inc += 1;
      }
      complexity += inc;
    }
    for (const leaf of nonLogicalLeaves) {
      visit(leaf, nesting, false);
    }
  }

  function visit(node, nesting, isElseIf = false) {
    if (!node) return;
    if (node !== fnNode && ts.isFunctionLike(node)) return;

    if (ts.isBinaryExpression(node) && isLogicalOperator(node.operatorToken.kind)) {
      visitLogicalExpression(node, nesting);
      return;
    }

    if (ts.isIfStatement(node)) {
      if (isElseIf) {
        complexity += 1;
      } else {
        complexity += 1 + nesting;
        if (nesting + 1 > maxDepth) maxDepth = nesting + 1;
      }
      visit(node.expression, nesting, false);
      visit(node.thenStatement, nesting + 1, false);
      if (node.elseStatement) {
        if (ts.isIfStatement(node.elseStatement)) {
          visit(node.elseStatement, nesting, true);
        } else {
          complexity += 1;
          visit(node.elseStatement, nesting + 1, false);
        }
      }
      return;
    }

    if (ts.isSwitchStatement(node)) {
      complexity += 1 + nesting;
      if (nesting + 1 > maxDepth) maxDepth = nesting + 1;
      visit(node.expression, nesting, false);
      for (const clause of node.caseBlock.clauses) {
        if (ts.isCaseClause(clause)) {
          visit(clause.expression, nesting + 1, false);
        }
        for (const stmt of clause.statements) {
          visit(stmt, nesting + 1, false);
        }
      }
      return;
    }

    if (
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node)
    ) {
      complexity += 1 + nesting;
      if (nesting + 1 > maxDepth) maxDepth = nesting + 1;
      if (ts.isForStatement(node)) {
        visit(node.initializer, nesting, false);
        visit(node.condition, nesting, false);
        visit(node.incrementor, nesting, false);
      } else if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
        visit(node.expression, nesting, false);
      } else if (ts.isWhileStatement(node) || ts.isDoStatement(node)) {
        visit(node.expression, nesting, false);
      }
      visit(node.statement, nesting + 1, false);
      return;
    }

    if (ts.isCatchClause(node)) {
      complexity += 1 + nesting;
      if (nesting + 1 > maxDepth) maxDepth = nesting + 1;
      visit(node.block, nesting + 1, false);
      return;
    }

    if (ts.isConditionalExpression(node)) {
      complexity += 1 + nesting;
      if (nesting + 1 > maxDepth) maxDepth = nesting + 1;
      visit(node.condition, nesting, false);
      visit(node.whenTrue, nesting + 1, false);
      visit(node.whenFalse, nesting + 1, false);
      return;
    }

    if ((ts.isBreakStatement(node) || ts.isContinueStatement(node)) && node.label) {
      complexity += 1;
      return;
    }

    ts.forEachChild(node, (child) => visit(child, nesting, false));
  }

  if (fnNode.body) {
    visit(fnNode.body, 0, false);
  }

  const startPos = sourceFile.getLineAndCharacterOfPosition(fnNode.getStart(sourceFile));
  const text = fnNode.getText(sourceFile);
  const codeLines = text.split(/\r?\n/).filter((line) => {
    const trimmed = line.trim();
    return (
      trimmed.length > 0 &&
      !trimmed.startsWith("//") &&
      !trimmed.startsWith("/*") &&
      !trimmed.startsWith("*")
    );
  }).length;

  return {
    line: startPos.line + 1,
    codeLines,
    cognitiveComplexity: complexity,
    maxDepth,
  };
}

/**
 * Analyze a single TypeScript SourceFile (with optional TypeChecker for union switch exhaustiveness).
 */
export function analyzeSourceFile(sourceFile, checker) {
  const isTsx = sourceFile.fileName.endsWith(".tsx");
  const lineLimit = isTsx ? TSX_MAX_FUNCTION_LINES : TS_MAX_FUNCTION_LINES;

  const counts = {
    unsafeTypeCasts: 0,
    nonNullAssertions: 0,
    unionDefaultSwitches: 0,
    maxDepthGt4: 0,
    cognitiveComplexityGt15: 0,
    functionLinesOverLimit: 0,
  };

  function walk(node) {
    if (ts.isAsExpression(node)) {
      const typeText = node.type.getText(sourceFile).trim();
      const isDoubleCast =
        ts.isAsExpression(node.expression) &&
        node.expression.type.getText(sourceFile).trim() === "unknown";
      if (typeText === "any" || isDoubleCast) {
        counts.unsafeTypeCasts += 1;
      }
    }

    if (ts.isNonNullExpression(node)) {
      counts.nonNullAssertions += 1;
    }

    if (checker && ts.isSwitchStatement(node)) {
      const getLiteralKey = (type) => {
        if (type.isStringLiteral()) return `string:${type.value}`;
        if (type.isNumberLiteral()) return `number:${type.value}`;
        if (type.flags & ts.TypeFlags.BooleanLiteral) {
          return `boolean:${type.intrinsicName ?? checker.typeToString(type)}`;
        }
        return null;
      };

      const exprType = checker.getTypeAtLocation(node.expression);
      const isUnionOrEnum =
        exprType.isUnion() ||
        Boolean(exprType.flags & ts.TypeFlags.EnumLike) ||
        Boolean(exprType.flags & ts.TypeFlags.BooleanLike);

      if (isUnionOrEnum) {
        const unionMembers = exprType.isUnion() ? exprType.types : [exprType];
        const literalMembers = [
          ...new Set(
            unionMembers.flatMap((member) => {
              if (member.flags & ts.TypeFlags.Boolean) {
                return ["boolean:true", "boolean:false"];
              }
              const key = getLiteralKey(member);
              return key === null ? [] : [key];
            }),
          ),
        ];

        if (literalMembers.length >= 2) {
          const handled = new Set();
          for (const clause of node.caseBlock.clauses) {
            if (ts.isCaseClause(clause)) {
              const caseType = checker.getTypeAtLocation(clause.expression);
              const caseKey = getLiteralKey(caseType);
              if (caseKey !== null) {
                handled.add(caseKey);
              }
            }
          }
          const missing = literalMembers.filter((member) => !handled.has(member));
          if (missing.length > 0) {
            counts.unionDefaultSwitches += 1;
          }
        }
      }
    }

    if (ts.isFunctionLike(node) && "body" in node && node.body) {
      const metrics = computeFunctionMetrics(node, sourceFile);
      if (metrics.maxDepth > MAX_NESTING_DEPTH) {
        counts.maxDepthGt4 += 1;
      }
      if (metrics.cognitiveComplexity > MAX_COGNITIVE_COMPLEXITY) {
        counts.cognitiveComplexityGt15 += 1;
      }
      if (metrics.codeLines > lineLimit) {
        counts.functionLinesOverLimit += 1;
      }
    }

    ts.forEachChild(node, walk);
  }

  walk(sourceFile);
  return counts;
}

/**
 * Analyze an in-memory TypeScript snippet with full type-checking (for mutation self-tests).
 */
export function analyzeSnippet(code, filename = "snippet.ts") {
  const compilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    strict: true,
    noEmit: true,
    noLib: true,
    types: [],
    jsx: filename.endsWith(".tsx") ? ts.JsxEmit.Preserve : ts.JsxEmit.None,
  };
  const host = ts.createCompilerHost(compilerOptions);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  const originalFileExists = host.fileExists.bind(host);
  const originalReadFile = host.readFile.bind(host);

  const virtualPath = path.resolve(filename);
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNew) => {
    if (path.resolve(name) === virtualPath) {
      return ts.createSourceFile(name, code, languageVersion, true);
    }
    return originalGetSourceFile(name, languageVersion, onError, shouldCreateNew);
  };
  host.fileExists = (name) =>
    path.resolve(name) === virtualPath || originalFileExists(name);
  host.readFile = (name) =>
    path.resolve(name) === virtualPath ? code : originalReadFile(name);

  const program = ts.createProgram([virtualPath], compilerOptions, host);
  const checker = program.getTypeChecker();
  const sourceFile = program.getSourceFile(virtualPath);
  return analyzeSourceFile(sourceFile, checker);
}

/**
 * Scan all production source files in `repoRoot` and return sparse per-file counts
 * (only files/metrics with count > 0 are included, sorted deterministically).
 */
export function collectProductionMetrics(repoRoot) {
  const configPath = path.join(repoRoot, "tsconfig.json");
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, repoRoot);

  const prodFileNames = parsed.fileNames.filter((fileName) => {
    const rel = path.relative(repoRoot, fileName).replace(/\\/g, "/");
    if (rel.endsWith(".d.ts")) return true;
    return PRODUCTION_PREFIXES.some((prefix) => rel.startsWith(prefix));
  });

  const program = ts.createProgram(prodFileNames, {
    ...parsed.options,
    noEmit: true,
    skipLibCheck: true,
  });
  const checker = program.getTypeChecker();

  const sourceFiles = program
    .getSourceFiles()
    .filter((sf) => {
      if (sf.isDeclarationFile) return false;
      const rel = path.relative(repoRoot, sf.fileName).replace(/\\/g, "/");
      if (rel.startsWith("node_modules/") || rel.startsWith(".next/")) return false;
      return PRODUCTION_PREFIXES.some((prefix) => rel.startsWith(prefix));
    })
    .sort((left, right) =>
      path.relative(repoRoot, left.fileName).localeCompare(path.relative(repoRoot, right.fileName)),
    );

  const files = {};
  for (const sf of sourceFiles) {
    const rel = path.relative(repoRoot, sf.fileName).replace(/\\/g, "/");
    const counts = analyzeSourceFile(sf, checker);
    const nonZero = {};
    for (const metric of RATCHET_METRICS) {
      if (counts[metric] > 0) {
        nonZero[metric] = counts[metric];
      }
    }
    if (Object.keys(nonZero).length > 0) {
      files[rel] = nonZero;
    }
  }

  return { fileCount: sourceFiles.length, files };
}

/**
 * Compare actual per-file metric counts against the committed baseline ratchet.
 * - Any new/unlisted file with count > 0 is a regression.
 * - Any existing file exceeding its baseline ceiling is a regression.
 * - Any baseline ceiling higher than actual count (or for a deleted/clean file) is stale.
 */
export function compareRatchetBaseline(actualFiles, baselineFiles) {
  const regressions = [];
  const staleCeilings = [];

  for (const [file, counts] of Object.entries(actualFiles)) {
    const baseline = baselineFiles[file] ?? {};
    for (const metric of RATCHET_METRICS) {
      const actual = counts[metric] ?? 0;
      const allowed = baseline[metric] ?? 0;
      if (actual > allowed) {
        regressions.push(
          allowed === 0
            ? `${file}: ${metric} has ${actual} violation(s) (0 allowed on new/clean files)`
            : `${file}: ${metric} increased to ${actual} (baseline ceiling: ${allowed})`,
        );
      }
    }
  }

  for (const [file, baseline] of Object.entries(baselineFiles)) {
    const actualCounts = actualFiles[file];
    if (!actualCounts) {
      staleCeilings.push(
        `${file}: file now has 0 violations (or was removed) — remove it from scripts/eslint/ai-lint-baseline.json`,
      );
      continue;
    }
    for (const [metric, allowed] of Object.entries(baseline)) {
      const actual = actualCounts[metric] ?? 0;
      if (typeof allowed !== "number" || allowed <= 0 || actual < allowed) {
        staleCeilings.push(
          `${file}: ${metric} ceiling is stale (${allowed} allowed, ${actual} actual) — ratchet down scripts/eslint/ai-lint-baseline.json`,
        );
      }
    }
  }

  return { regressions, staleCeilings };
}

export function computeManifestTotals(files) {
  const totals = Object.fromEntries(RATCHET_METRICS.map((metric) => [metric, 0]));
  for (const counts of Object.values(files)) {
    for (const [metric, value] of Object.entries(counts)) {
      if (metric in totals && typeof value === "number") {
        totals[metric] += value;
      }
    }
  }
  return totals;
}

export function validateBaselineMetadata(manifest) {
  const expectedThresholds = {
    maxCognitiveComplexity: MAX_COGNITIVE_COMPLEXITY,
    maxNestingDepth: MAX_NESTING_DEPTH,
    tsMaxFunctionLines: TS_MAX_FUNCTION_LINES,
    tsxMaxFunctionLines: TSX_MAX_FUNCTION_LINES,
  };
  const errors = [];
  for (const [key, expected] of Object.entries(expectedThresholds)) {
    if (manifest.thresholds?.[key] !== expected) {
      errors.push(
        `thresholds.${key} is ${String(manifest.thresholds?.[key])}, expected ${expected}`,
      );
    }
  }
  const expectedTotals = computeManifestTotals(manifest.files ?? {});
  for (const metric of RATCHET_METRICS) {
    if (manifest.totals?.[metric] !== expectedTotals[metric]) {
      errors.push(
        `totals.${metric} is ${String(manifest.totals?.[metric])}, expected ${expectedTotals[metric]}`,
      );
    }
  }
  return errors;
}

/**
 * Verify that `currentManifest` never loosens thresholds, never adds new file entries,
 * and never raises any per-file metric ceiling relative to `baseManifest`.
 */
export function compareBaselineMonotonicity(baseManifest, currentManifest) {
  const violations = [];
  const thresholdKeys = [
    "maxCognitiveComplexity",
    "maxNestingDepth",
    "tsMaxFunctionLines",
    "tsxMaxFunctionLines",
  ];

  for (const key of thresholdKeys) {
    const baseVal = baseManifest.thresholds?.[key];
    const currentVal = currentManifest.thresholds?.[key];
    if (typeof baseVal === "number" && typeof currentVal === "number" && currentVal > baseVal) {
      violations.push(
        `thresholds.${key} loosened from ${baseVal} to ${currentVal}`,
      );
    }
  }

  const baseFiles = baseManifest.files ?? {};
  const currentFiles = currentManifest.files ?? {};
  for (const [file, counts] of Object.entries(currentFiles)) {
    const baseCounts = baseFiles[file];
    if (!baseCounts) {
      violations.push(
        `${file}: new baseline entry added (not present on base branch)`,
      );
      continue;
    }
    for (const metric of RATCHET_METRICS) {
      const currentVal = counts[metric] ?? 0;
      const baseVal = baseCounts[metric] ?? 0;
      if (currentVal > baseVal) {
        violations.push(
          `${file}: ${metric} ceiling raised from ${baseVal} to ${currentVal}`,
        );
      }
    }
  }

  return violations;
}

const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const repoRoot = path.resolve(path.dirname(__filename), "../..");
  const { fileCount, files } = collectProductionMetrics(repoRoot);
  const totals = computeManifestTotals(files);

  const manifest = {
    schemaVersion: 1,
    thresholds: {
      maxCognitiveComplexity: MAX_COGNITIVE_COMPLEXITY,
      maxNestingDepth: MAX_NESTING_DEPTH,
      tsMaxFunctionLines: TS_MAX_FUNCTION_LINES,
      tsxMaxFunctionLines: TSX_MAX_FUNCTION_LINES,
    },
    totals,
    files,
  };

  if (process.argv.includes("--write")) {
    const outPath = path.join(repoRoot, "scripts/eslint/ai-lint-baseline.json");
    fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    console.log(
      `Wrote ${outPath} (${fileCount} production files scanned, ${Object.keys(files).length} files with ratcheted legacy debt).`,
    );
  } else {
    console.log(JSON.stringify(manifest, null, 2));
  }
}
