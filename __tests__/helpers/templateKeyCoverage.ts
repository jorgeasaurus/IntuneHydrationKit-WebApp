import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/** Every file below a folder with one of the extensions, as absolute paths. */
export function listFiles(dir: string, extensions: string[]): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full, extensions);
    return extensions.some((extension) => entry.name.endsWith(extension)) ? [full] : [];
  });
}

export function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

/** The names of all properties in a JSON value, at every depth. */
export function collectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
  } else if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      keys.add(key);
      collectKeys(nested, keys);
    }
  }
  return keys;
}

export interface SourceText {
  fileName: string;
  text: string;
}

function isStringLiteral(node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

/**
 * The property names that a source file reads: `a.key`, `a?.key`, `a["key"]`, `const { key } = a`
 * and `"key" in a`. The parser gives the code only, so a name in a comment or in a string is not a read.
 */
function readPropertyNames({ fileName, text }: SourceText): Set<string> {
  const scriptKind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node)) {
      names.add(node.name.text);
    } else if (ts.isElementAccessExpression(node) && isStringLiteral(node.argumentExpression)) {
      names.add(node.argumentExpression.text);
    } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const property = node.propertyName ?? node.name;
      if (ts.isIdentifier(property) || isStringLiteral(property)) names.add(property.text);
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword && isStringLiteral(node.left)) {
      names.add(node.left.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind));
  return names;
}

/**
 * The keys that the sources do not read (see readPropertyNames). A declaration in a type
 * (`key?: boolean`) or a name in a comment or a string is not a read. A string source is parsed as TypeScript.
 */
export function findUnreadKeys(keys: Iterable<string>, sources: string | SourceText[], allowed: Record<string, string> = {}): string[] {
  const files = typeof sources === "string" ? [{ fileName: "source.ts", text: sources }] : sources;
  const read = new Set(files.flatMap((file) => [...readPropertyNames(file)]));
  return [...new Set(keys)].filter((key) => !(key in allowed) && !read.has(key)).sort();
}
