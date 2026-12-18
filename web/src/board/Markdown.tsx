import { memo } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";

// Windowed lists remount rows as they scroll, so the parsed HTML is kept across mounts.
const markdownCache = new Map<string, string>();
export const renderMarkdown = (text: string) => {
  let html = markdownCache.get(text);
  if (html === undefined) {
    html = DOMPurify.sanitize(marked.parse(text, { async: false }), {
      ALLOWED_TAGS: "p br strong em del blockquote pre code ul ol li h1 h2 h3 h4 h5 h6 hr a table thead tbody tr th td img".split(" "),
      ALLOWED_ATTR: ["href", "title", "src", "alt"],
      ALLOWED_URI_REGEXP: /^https?:\/\//i,
    });
    if (markdownCache.size >= 2000) markdownCache.delete(markdownCache.keys().next().value!);
    markdownCache.set(text, html);
  }
  return html;
};

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = renderMarkdown(text);
  return <div className="task-md" dangerouslySetInnerHTML={{ __html: html }} />;
});
