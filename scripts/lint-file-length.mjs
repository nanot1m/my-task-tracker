#!/usr/bin/env node
// Warning only: it never fails the build.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const LIMIT = Number(process.env.TT_MAX_FILE_LINES ?? 400);
const ROOTS = ["src", "web/src", "electron/src"];
const EXT = /\.(ts|tsx|mjs|js)$/;

const walk = (dir, out = []) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== "node_modules") walk(path, out); }
    else if (EXT.test(entry.name)) out.push(path);
  }
  return out;
};

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const files = ROOTS.filter(isDir).flatMap((r) => walk(r));
const long = files
  .map((f) => ({ file: relative(process.cwd(), f), lines: readFileSync(f, "utf8").split("\n").length }))
  .filter((f) => f.lines > LIMIT)
  .sort((a, b) => b.lines - a.lines);

for (const { file, lines } of long) console.warn(`warning: ${file} has ${lines} lines (limit ${LIMIT}); consider splitting it`);
if (!long.length) console.log(`all ${files.length} source files are within ${LIMIT} lines`);
