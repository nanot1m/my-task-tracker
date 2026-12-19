// Renders docs/**/*.md into site/dist/docs/ as pages that share the landing site's stylesheet, theme script and header.
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { Marked } from "marked";

const root = resolve(import.meta.dirname, "../..");
const DOCS = join(root, "docs");
const DIST = join(root, "site/dist");
const OUT = join(DIST, "docs");
const REPO = "https://github.com/nanot1m/my-task-tracker";

const assets = readdirSync(join(DIST, "assets"));
const css = assets.find((f) => f.endsWith(".css"));
const js = assets.find((f) => f.endsWith(".js"));
if (!css || !js) throw new Error("run `vite build site` first: site/dist/assets is missing");

const pages = [];
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".md")) pages.push(relative(DOCS, p).split("\\").join("/"));
  }
};
walk(DOCS);

const htmlPath = (md) => (md === "README.md" ? "index.html" : md.replace(/\.md$/, ".html"));
const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// Same slug rule as scripts/check-docs-links.mjs, so anchors verified there resolve here.
const slug = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s+/g, "-");

const titleOf = (src) => /^#\s+(.*)$/m.exec(src)?.[1] ?? "Documentation";

// Sidebar from the README's section lists: `- [Title](path): description`.
const nav = [];
for (const line of readFileSync(join(DOCS, "README.md"), "utf8").split("\n")) {
  const h = /^##\s+(.*)$/.exec(line);
  if (h) nav.push({ title: h[1], items: [] });
  const m = /^- \[([^\]]+)\]\(([^)#]+)\)/.exec(line);
  if (m && nav.length) nav.at(-1).items.push({ title: m[1], md: m[2] });
}

const render = (md) => {
  const dir = posix.dirname(md);
  const toRoot = "../".repeat(dir === "." ? 1 : dir.split("/").length + 1);
  const rewrite = (href) => {
    if (/^(https?:|mailto:|#)/.test(href)) return href;
    const [path, hash] = href.split("#");
    const target = posix.join(dir, path);
    if (target.startsWith("../")) return `${REPO}/blob/master/${posix.normalize(posix.join("docs", target))}`;
    const out = path.endsWith(".md") ? posix.relative(dir, htmlPath(target)) || "index.html" : path;
    return hash ? `${out}#${hash}` : out;
  };
  const seen = new Map();
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth, text }) {
        const base = slug(text);
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        const id = n ? `${base}-${n}` : base;
        return `<h${depth} id="${id}"><a class="anchor" href="#${id}">${this.parser.parseInline(tokens)}</a></h${depth}>\n`;
      },
      link({ href, title, tokens }) {
        const t = title ? ` title="${escape(title)}"` : "";
        return `<a href="${escape(rewrite(href))}"${t}>${this.parser.parseInline(tokens)}</a>`;
      },
    },
  });
  const src = readFileSync(join(DOCS, md), "utf8");
  const body = marked.parse(src);
  const title = titleOf(src);
  const side = nav.map((s) => `<h3>${escape(s.title)}</h3><ul>${s.items.map((i) => `<li><a href="${rewrite(posix.relative(dir, i.md) || i.md)}"${i.md === md ? ' aria-current="page"' : ""}>${escape(i.title)}</a></li>`).join("")}</ul>`).join("");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escape(title)} · Task Tracker docs</title>
    <link rel="icon" href="${toRoot}icon.svg" type="image/svg+xml" />
    <meta name="theme-color" content="#3b5bdb" />
    <script>
      try { var t = localStorage.getItem("tt.theme"); document.documentElement.dataset.theme = t === "light" || t === "dark" ? t : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; } catch {}
    </script>
    <link rel="stylesheet" href="${toRoot}assets/${css}" />
    <script type="module" src="${toRoot}assets/${js}"></script>
  </head>
  <body class="docs">
    <a class="skip" href="#main">Skip to content</a>
    <header class="top">
      <div class="wrap">
        <a class="brand" href="${toRoot}"><img src="${toRoot}icon.svg" alt="" width="28" height="28" /><span>Task Tracker</span></a>
        <nav aria-label="Site">
          <a href="${toRoot}#features">Features</a>
          <a href="${toRoot}#install">Install</a>
          <a href="${rewrite(posix.relative(dir, "README.md") || "README.md")}">Docs</a>
          <a href="${REPO}">GitHub</a>
          <button class="toggle" type="button" data-theme-toggle aria-pressed="false" aria-label="Switch to dark theme">
            <svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
            <svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
          </button>
        </nav>
      </div>
    </header>
    <div class="wrap docs-layout">
      <aside class="docs-nav" aria-label="Documentation">${side}</aside>
      <main id="main" class="prose">
${body}
        <p class="edit"><a href="${REPO}/edit/master/docs/${md}">Edit this page on GitHub</a></p>
      </main>
    </div>
    <footer>
      <div class="wrap">
        <span>Task Tracker</span>
        <a href="${REPO}">Repository</a>
        <a href="${REPO}/issues">Issues</a>
      </div>
    </footer>
  </body>
</html>
`;
};

for (const md of pages) {
  const out = join(OUT, htmlPath(md));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, render(md));
}
cpSync(join(DOCS, "images"), join(OUT, "images"), { recursive: true });
console.log(`docs: ${pages.length} pages -> ${relative(root, OUT)}`);
