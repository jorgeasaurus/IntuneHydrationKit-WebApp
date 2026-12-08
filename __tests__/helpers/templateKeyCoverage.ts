import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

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

/**
 * The keys that the source text does not read. A read is a property access (`.key`, `?.key`).
 * A declaration in a type (`key?: boolean`) or a name in a string is not a read.
 */
export function findUnreadKeys(keys: Iterable<string>, source: string, allowed: Record<string, string> = {}): string[] {
  return [...new Set(keys)]
    .filter((key) => !(key in allowed))
    .filter((key) => !new RegExp(`\\.${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`).test(source))
    .sort();
}
