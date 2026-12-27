import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NAMESPACES, locales } from "../config";

// TypeScript cannot see a missing translation key, so pin it here.
const root = path.resolve(__dirname, "../../../messages");

type Tree = { [key: string]: string | Tree };

function flatten(tree: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    if (typeof value === "string") out.set(prefix + key, value);
    else for (const [k, v] of flatten(value, `${prefix}${key}.`)) out.set(k, v);
  }
  return out;
}

const load = (locale: string, ns: string) =>
  flatten(JSON.parse(readFileSync(path.join(root, locale, `${ns}.json`), "utf8")) as Tree);

describe("message catalogs", () => {
  it.each(locales)("%s has exactly the registered namespaces", (locale) => {
    const files = readdirSync(path.join(root, locale)).map((f) => f.replace(/\.json$/, ""));
    expect(files.sort()).toEqual([...NAMESPACES].sort());
  });

  it.each(NAMESPACES)("%s has the same non-empty keys in th and en", (ns) => {
    const th = load("th", ns);
    const en = load("en", ns);
    expect([...en.keys()].sort()).toEqual([...th.keys()].sort());
    for (const [key, value] of [...th, ...en]) expect(value.trim(), `${ns}.${key}`).not.toBe("");
  });
});
