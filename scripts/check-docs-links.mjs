// Checks relative links and heading anchors in the repository's markdown files.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(".");
const SKIP = new Set(["node_modules", "dist", "release", ".git", ".vite", "vendor"]);
const files = [];
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".md")) files.push(p);
  }
};
walk(root);

const slug = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s+/g, "-");
const anchors = new Map();
const anchorsOf = (file) => {
  if (!anchors.has(file)) {
    const seen = new Map();
    const set = new Set();
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = /^#{1,6}\s+(.*)$/.exec(line);
      if (!m) continue;
      const base = slug(m[1]);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      set.add(n ? `${base}-${n}` : base);
    }
    anchors.set(file, set);
  }
  return anchors.get(file);
};

const errors = [];
for (const file of files) {
  const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "");
  for (const m of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = m[1];
    if (/^[a-z]+:/i.test(target)) continue;
    const [path, hash] = target.split("#");
    const dest = path ? resolve(dirname(file), decodeURIComponent(path)) : file;
    if (!existsSync(dest)) { errors.push(`${relative(root, file)}: missing ${target}`); continue; }
    if (hash && statSync(dest).isFile() && dest.endsWith(".md") && !anchorsOf(dest).has(hash.toLowerCase()))
      errors.push(`${relative(root, file)}: no heading for ${target}`);
  }
}
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log(`checked ${files.length} markdown files`);
