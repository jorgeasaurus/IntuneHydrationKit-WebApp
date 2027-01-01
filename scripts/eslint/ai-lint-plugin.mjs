/**
 * Local zero-dependency ESLint v9 flat-config plugin (`ai-lint`) for IntuneHydrationKit-WebApp.
 * Enforces deterministic anti-AI-slop and architectural layer-boundary guardrails.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_REPO_ROOT = path
  .resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
  .replace(/\\/g, "/");

const LAYER_ORDER_FORBIDDEN = {
  types: ["lib/graph", "lib/hydration", "hooks", "components", "app"],
  "lib/graph": ["lib/hydration", "hooks", "components", "app"],
  "lib/hydration": ["hooks", "components", "app"],
  hooks: ["components", "app"],
  components: ["lib/graph", "app"],
};

const TIMER_FUNCTIONS = new Set(["setTimeout", "setInterval"]);
const TIMER_GLOBALS = new Set(["window", "globalThis"]);

function toRepoRelativePosix(filename, cwd) {
  const normalizedFile = filename.replace(/\\/g, "/");
  if (path.isAbsolute(filename)) {
    const relFromRepo = path.posix.relative(PLUGIN_REPO_ROOT, normalizedFile);
    if (relFromRepo && !relFromRepo.startsWith("..") && !path.posix.isAbsolute(relFromRepo)) {
      return relFromRepo.replace(/^\.\//, "");
    }
    const normalizedCwd = (cwd || process.cwd()).replace(/\\/g, "/");
    return path.posix.relative(normalizedCwd, normalizedFile).replace(/^\.\//, "");
  }
  return normalizedFile.replace(/^\.\//, "");
}

function getLayerFromRelativePath(relPath) {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (/^types(?:\/|$)/.test(normalized)) return "types";
  if (/^lib\/graph(?:\/|$)/.test(normalized)) return "lib/graph";
  if (/^lib\/hydration(?:\/|$)/.test(normalized)) return "lib/hydration";
  if (/^hooks(?:\/|$)/.test(normalized)) return "hooks";
  if (/^components(?:\/|$)/.test(normalized)) return "components";
  if (/^app(?:\/|$)/.test(normalized)) return "app";
  return null;
}

function resolveImportLayer(relFilename, specifier) {
  if (typeof specifier !== "string") return null;
  if (specifier.startsWith("@/")) {
    const normalizedAlias = path.posix.normalize(specifier.slice(2));
    return getLayerFromRelativePath(normalizedAlias);
  }
  if (specifier.startsWith(".")) {
    const resolved = path.posix.normalize(
      path.posix.join(path.posix.dirname(relFilename), specifier),
    );
    return getLayerFromRelativePath(resolved);
  }
  return null;
}

function getStaticStringValue(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (
    node.type === "TemplateLiteral" &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) {
    return node.quasis[0].value.cooked ?? node.quasis[0].value.raw;
  }
  return null;
}

function getTimerCallName(callee) {
  if (!callee) return null;
  if (callee.type === "Identifier" && TIMER_FUNCTIONS.has(callee.name)) {
    return callee.name;
  }
  if (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    TIMER_GLOBALS.has(callee.object.name)
  ) {
    if (!callee.computed && callee.property.type === "Identifier" && TIMER_FUNCTIONS.has(callee.property.name)) {
      return `${callee.object.name}.${callee.property.name}`;
    }
    if (callee.computed && callee.property.type === "Literal" && typeof callee.property.value === "string" && TIMER_FUNCTIONS.has(callee.property.value)) {
      return `${callee.object.name}.${callee.property.value}`;
    }
  }
  return null;
}

function evaluateConstantNumericDelay(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "number") {
    return node.value;
  }
  if (node.type === "UnaryExpression" && (node.operator === "+" || node.operator === "-")) {
    const inner = evaluateConstantNumericDelay(node.argument);
    if (inner === null) return null;
    return node.operator === "-" ? -inner : inner;
  }
  if (node.type === "BinaryExpression") {
    const left = evaluateConstantNumericDelay(node.left);
    const right = evaluateConstantNumericDelay(node.right);
    if (left === null || right === null) return null;
    switch (node.operator) {
      case "+":
        return left + right;
      case "-":
        return left - right;
      case "*":
        return left * right;
      case "/":
        return right === 0 ? null : left / right;
      case "%":
        return right === 0 ? null : left % right;
      case "**":
        return left ** right;
      default:
        return null;
    }
  }
  return null;
}

export const aiLintPlugin = {
  meta: {
    name: "eslint-plugin-ai-lint",
    version: "1.0.0",
  },
  rules: {
    /**
     * 1. Disallow empty or comment-only catch blocks (silent exception swallowing).
     */
    "no-empty-catch": {
      meta: {
        type: "problem",
        docs: {
          description: "Disallow empty catch blocks that silently swallow errors.",
        },
        schema: [],
      },
      create(context) {
        return {
          CatchClause(node) {
            if (node.body.body.length === 0) {
              context.report({
                node,
                message:
                  "Empty catch block silently swallows exceptions. Log, handle explicitly via a structured fallback helper, or rethrow.",
              });
            }
          },
        };
      },
    },

    /**
     * 2. Disallow unsafe double-cast escape hatches (`x as unknown as T`) and `as any`.
     */
    "no-unsafe-type-cast": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Disallow `as any` and `as unknown as T` double-cast escape hatches.",
        },
        schema: [],
      },
      create(context) {
        return {
          TSAsExpression(node) {
            if (node.typeAnnotation.type === "TSAnyKeyword") {
              context.report({
                node,
                message:
                  "Avoid `as any` escape hatch. Narrow with a type guard or Zod schema.",
              });
              return;
            }
            if (
              node.expression.type === "TSAsExpression" &&
              node.expression.typeAnnotation.type === "TSUnknownKeyword"
            ) {
              context.report({
                node,
                message:
                  "Avoid double cast `as unknown as T`. Use a runtime validator or proper generic typing.",
              });
            }
          },
        };
      },
    },

    /**
     * 3. Disallow boolean-flag state bags (>=4 boolean useState calls in one component/hook)
     *    and boolean-flag parameter soup (>=3 boolean parameters in one function).
     */
    "no-boolean-flag-soup": {
      meta: {
        type: "suggestion",
        docs: {
          description:
            "Prevent boolean-flag state bags and multi-boolean parameter traps.",
        },
        schema: [
          {
            type: "object",
            properties: {
              maxBooleanStates: { type: "number" },
              maxBooleanParams: { type: "number" },
            },
            additionalProperties: false,
          },
        ],
      },
      create(context) {
        const opts = context.options[0] || {};
        const maxBooleanStates = opts.maxBooleanStates ?? 3;
        const maxBooleanParams = opts.maxBooleanParams ?? 2;
        const stack = [];

        function enterFn(node) {
          stack.push({ node, boolStates: 0 });
          const boolParams = (node.params || []).filter((param) => {
            const target = param.type === "AssignmentPattern" ? param.left : param;
            if (target.typeAnnotation?.typeAnnotation?.type === "TSBooleanKeyword") {
              return true;
            }
            if (
              param.type === "AssignmentPattern" &&
              param.right.type === "Literal" &&
              typeof param.right.value === "boolean"
            ) {
              return true;
            }
            return false;
          });
          if (boolParams.length > maxBooleanParams) {
            context.report({
              node,
              message: `Function has ${boolParams.length} boolean parameters (max ${maxBooleanParams}). Replace with an options object or discriminated mode union.`,
            });
          }
        }

        function exitFn() {
          const frame = stack.pop();
          if (frame && frame.boolStates > maxBooleanStates) {
            context.report({
              node: frame.node,
              message: `Component/hook declares ${frame.boolStates} boolean useState flags (max ${maxBooleanStates}). Consolidate into a discriminated-union state machine or reducer.`,
            });
          }
        }

        return {
          FunctionDeclaration: enterFn,
          "FunctionDeclaration:exit": exitFn,
          FunctionExpression: enterFn,
          "FunctionExpression:exit": exitFn,
          ArrowFunctionExpression: enterFn,
          "ArrowFunctionExpression:exit": exitFn,
          CallExpression(node) {
            if (stack.length === 0) return;
            if (node.callee.type === "Identifier" && node.callee.name === "useState") {
              const firstArg = node.arguments[0];
              const typeArgs =
                node.typeArguments?.params || node.typeParameters?.params || [];
              const isBool =
                (typeArgs.length === 1 && typeArgs[0].type === "TSBooleanKeyword") ||
                (firstArg &&
                  firstArg.type === "Literal" &&
                  typeof firstArg.value === "boolean");
              if (isBool) {
                stack[stack.length - 1].boolStates += 1;
              }
            }
          },
        };
      },
    },

    /**
     * 4. Disallow un-named magic timeout/interval delays (bare or window/globalThis,
     *    including constant numeric expressions such as `5 * 1000`).
     */
    "no-magic-timeout": {
      meta: {
        type: "suggestion",
        docs: {
          description:
            "Require named constants for non-zero setTimeout/setInterval delays.",
        },
        schema: [],
      },
      create(context) {
        return {
          CallExpression(node) {
            const timerName = getTimerCallName(node.callee);
            if (!timerName || node.arguments.length < 2) return;
            const delayMs = evaluateConstantNumericDelay(node.arguments[1]);
            if (delayMs !== null && Number.isFinite(delayMs) && delayMs > 0) {
              context.report({
                node: node.arguments[1],
                message: `Magic delay literal ${delayMs}ms in ${timerName}. Extract to a named constant (e.g., POLL_INTERVAL_MS).`,
              });
            }
          },
        };
      },
    },

    /**
     * 5. Enforce unidirectional architecture boundaries across static imports,
     *    re-exports, and dynamic `import()` expressions, anchored to repo-relative paths:
     *    types -> (no lib/graph, lib/hydration, hooks, components, app)
     *    lib/graph -> (no lib/hydration, hooks, components, app)
     *    lib/hydration -> (no hooks, components, app)
     *    hooks -> (no components, app)
     *    components -> (no lib/graph, app)
     */
    "layer-boundaries": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Enforce unidirectional layer boundaries across types, lib/graph, lib/hydration, hooks, components, and app.",
        },
        schema: [],
      },
      create(context) {
        const rawFilename = context.filename || context.getFilename();
        const cwd = context.cwd || (typeof context.getCwd === "function" ? context.getCwd() : process.cwd());
        const relFilename = toRepoRelativePosix(rawFilename, cwd);
        const fromLayer = getLayerFromRelativePath(relFilename);
        if (!fromLayer) return {};
        const forbidden = LAYER_ORDER_FORBIDDEN[fromLayer] || [];
        if (forbidden.length === 0) return {};

        function checkSpecifier(node, specifier) {
          const targetLayer = resolveImportLayer(relFilename, specifier);
          if (!targetLayer || targetLayer === fromLayer) return;
          if (forbidden.includes(targetLayer)) {
            context.report({
              node,
              message: `Architecture layer violation: '${fromLayer}' must not import from '${targetLayer}' ('${specifier}').`,
            });
          }
        }

        return {
          ImportDeclaration(node) {
            checkSpecifier(node, node.source.value);
          },
          ExportNamedDeclaration(node) {
            if (node.source) {
              checkSpecifier(node, node.source.value);
            }
          },
          ExportAllDeclaration(node) {
            if (node.source) {
              checkSpecifier(node, node.source.value);
            }
          },
          ImportExpression(node) {
            const spec = getStaticStringValue(node.source);
            if (spec) {
              checkSpecifier(node, spec);
            }
          },
        };
      },
    },

    /**
     * 6. Anti-fragmentation: flag trivial pass-through wrapper functions that forward exact args
     *    to a bare function call (skipping member-call predicates like REGEX.test / SET.has and
     *    TypeScript type-predicate guards).
     */
    "no-trivial-passthrough-wrapper": {
      meta: {
        type: "suggestion",
        docs: {
          description:
            "Disallow trivial pass-through wrapper functions that only forward identical arguments.",
        },
        schema: [],
      },
      create(context) {
        function check(node) {
          // Only inspect named function declarations or named variable-assigned arrows
          // (exclude inline callback arrows like items.map((x) => fn(x)) or onClick={() => act(id)})
          if (
            node.type === "ArrowFunctionExpression" &&
            (!node.parent || node.parent.type !== "VariableDeclarator")
          ) {
            return;
          }
          // Skip TypeScript type-predicate guards (`value is T`) which exist for type narrowing.
          if (node.returnType?.typeAnnotation?.type === "TSTypePredicate") {
            return;
          }
          if (!node.params || node.params.length === 0) return;
          if (!node.params.every((param) => param.type === "Identifier")) return;
          const paramNames = node.params.map((param) => param.name);

          let callExpr = null;
          if (node.body.type === "CallExpression") {
            callExpr = node.body;
          } else if (
            node.body.type === "AwaitExpression" &&
            node.body.argument.type === "CallExpression"
          ) {
            callExpr = node.body.argument;
          } else if (
            node.body.type === "BlockStatement" &&
            node.body.body.length === 1
          ) {
            const only = node.body.body[0];
            if (only.type === "ReturnStatement" && only.argument) {
              if (only.argument.type === "CallExpression") {
                callExpr = only.argument;
              } else if (
                only.argument.type === "AwaitExpression" &&
                only.argument.argument.type === "CallExpression"
              ) {
                callExpr = only.argument.argument;
              }
            }
          }

          if (!callExpr || callExpr.callee.type !== "Identifier") return;
          if (callExpr.arguments.length !== paramNames.length) return;
          const sameArgs = callExpr.arguments.every(
            (arg, idx) => arg.type === "Identifier" && arg.name === paramNames[idx],
          );
          if (sameArgs) {
            context.report({
              node,
              message:
                "Trivial pass-through wrapper adds indirection without domain logic, validation, or error handling.",
            });
          }
        }

        return {
          FunctionDeclaration: check,
          ArrowFunctionExpression: check,
        };
      },
    },
  },
};
