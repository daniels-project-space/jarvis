import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

function walk(dir: string, chunks: string[]) {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, chunks);
    else if (/\.(ts|tsx|js|jsx)$/.test(name)) chunks.push(readFileSync(path, "utf8"));
  }
}

function schemaPartIndex(name: string): number | null {
  const match = /^schema-part-(\d+)\./.exec(name);
  return match ? Number(match[1]) : null;
}

function moduleDir(filePath: string): string | null {
  const base = filePath.replace(/\.(tsx|ts|jsx|js)$/, "");
  const kebab = base.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  for (const candidate of [base, kebab]) {
    try {
      if (statSync(candidate).isDirectory()) return candidate;
    } catch {
      // Try the next naming convention.
    }
  }
  return null;
}

/** Read a module barrel plus any feature directory created beside it. */
export function readModularSource(filePath: string): string {
  const chunks = [readFileSync(filePath, "utf8")];
  const dir = moduleDir(filePath);
  if (!dir) return chunks.join("\n");
  const names = readdirSync(dir);
  const schemaParts = names
    .map((name) => ({ name, index: schemaPartIndex(name) }))
    .filter((entry) => entry.index !== null)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  if (schemaParts.length) {
    for (const name of names.sort()) {
      if (schemaPartIndex(name) === null) chunks.push(readFileSync(join(dir, name), "utf8"));
    }
    for (const part of schemaParts) chunks.push(readFileSync(join(dir, part.name), "utf8"));
    return chunks.join("\n");
  }
  walk(dir, chunks);
  return chunks.join("\n");
}
