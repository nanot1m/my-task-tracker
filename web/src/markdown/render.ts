import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import { Marked, type Tokens } from "marked";
import { taskPath } from "../routes";

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Six hex chars with at least one digit, so ordinary words like "decade" or "facade" stay plain text.
const TASK_ID = /^(?=[0-9a-f]*\d)[0-9a-f]{6}(?![\w-])/;
const PR_REF = /^#(\d{1,6})(?![\w-])/;

let repo: string | null = null;

const refs = {
  extensions: [
    {
      name: "taskref", level: "inline" as const,
      start: (src: string) => src.search(/(?<![\w/#-])(?=[0-9a-f]*\d)[0-9a-f]{6}(?![\w-])/),
      tokenizer(src: string) {
        const m = TASK_ID.exec(src);
        return m ? { type: "taskref", raw: m[0], id: m[0] } : undefined;
      },
      renderer: (t: Tokens.Generic) => `<a class="ref" href="${taskPath(t.id as string)}">${t.id}</a>`,
    },
    {
      name: "prref", level: "inline" as const,
      start: (src: string) => src.search(/(?<![\w&/-])#\d/),
      tokenizer(src: string) {
        const m = PR_REF.exec(src);
        return m && repo ? { type: "prref", raw: m[0], n: m[1] } : undefined;
      },
      renderer: (t: Tokens.Generic) => `<a class="ref" href="${repo}/pull/${t.n}" target="_blank" rel="noopener noreferrer">#${t.n}</a>`,
    },
  ],
};

const marked = new Marked({ gfm: true, breaks: true }, refs, {
  renderer: {
    html: ({ text }) => escape(text),
    link({ href, title, tokens }) {
      const label = this.parser.parseInline(tokens);
      return `<a href="${escape(href)}"${title ? ` title="${escape(title)}"` : ""} target="_blank" rel="noopener noreferrer">${label}</a>`;
    },
    image: ({ href, title, text }) => `<img src="${escape(href)}" alt="${escape(text)}"${title ? ` title="${escape(title)}"` : ""} loading="lazy">`,
    code({ text, lang }) {
      const language = lang && hljs.getLanguage(lang) ? lang : undefined;
      const body = language ? hljs.highlight(text, { language }).value : escape(text);
      return `<div class="codeblock"><button type="button" class="copy" aria-label="Copy code">Copy</button><pre><code${language ? ` class="language-${escape(language)}"` : ""}>${body}</code></pre></div>`;
    },
  },
});

const PURIFY = {
  ALLOWED_TAGS: "p br strong em del blockquote pre code ul ol li h1 h2 h3 h4 h5 h6 hr a img table thead tbody tr th td span div button input".split(" "),
  ALLOWED_ATTR: ["href", "title", "class", "target", "rel", "src", "alt", "loading", "type", "checked", "disabled", "start", "align", "aria-label"],
  // DOMPurify also checks non-URL attribute values against ALLOWED_URI_REGEXP unless they are listed here.
  ADD_URI_SAFE_ATTR: ["target", "rel", "loading", "type", "checked", "disabled", "start", "align", "aria-label"],
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|\/tasks\/)/i,
};

// Windowed lists remount rows as they scroll, so parsed HTML is kept across mounts (keyed by text and PR base).
const cache = new Map<string, string>();

export function renderMarkdown(text: string, prRepo: string | null = null): string {
  const key = `${prRepo ?? ""}\u0000${text}`;
  let html = cache.get(key);
  if (html === undefined) {
    repo = prRepo;
    html = DOMPurify.sanitize(marked.parse(text, { async: false }), PURIFY).trim();
    if (cache.size >= 2000) cache.delete(cache.keys().next().value!);
    cache.set(key, html);
  }
  return html;
}

// Derives "https://github.com/owner/repo" from any PR artifact on the given tasks.
export const repoOf = (tasks: { artifacts: { url: string }[] }[]): string | null => {
  for (const t of tasks) for (const a of t.artifacts) {
    const m = /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+)\/pull\/\d+/i.exec(a.url);
    if (m) return m[1]!;
  }
  return null;
};
