export type Token = { type: "comment" | "string" | "number" | "keyword" | "plain"; text: string };

const KEYWORDS = new Set(("abstract as async await break case catch class const continue debugger default del delete do elif else enum except export extends false finally fn for from func function global if impl implements import in instanceof interface is lambda let match mod module mut new nil none not null of or and package pass private protected public pub readonly return self static struct super switch this throw true try type typeof undefined unsafe use var void where while with yield def end begin then elsif unless until raise rescue ensure").split(" "));

const LINE_COMMENT = /^(\/\/|#(?!\{)|--\s)/;
const WORD = /^[A-Za-z_$][\w$]*/;
const NUMBER = /^(0x[0-9a-f]+|\d+(\.\d+)?([eE][+-]?\d+)?)/i;

// A language-agnostic tokenizer: comments, strings, numbers and shared keywords are enough to make code scannable.
export function tokenize(src: string): Token[] {
  const out: Token[] = [];
  const push = (type: Token["type"], text: string) => {
    const last = out[out.length - 1];
    if (last && last.type === type && type === "plain") last.text += text;
    else out.push({ type, text });
  };
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    if (rest.startsWith("/*")) {
      const end = rest.indexOf("*/", 2);
      const text = end === -1 ? rest : rest.slice(0, end + 2);
      push("comment", text); i += text.length; continue;
    }
    if (LINE_COMMENT.test(rest)) {
      const end = rest.indexOf("\n");
      const text = end === -1 ? rest : rest.slice(0, end);
      push("comment", text); i += text.length; continue;
    }
    const q = rest[0]!;
    if (q === '"' || q === "'" || q === "`") {
      let j = 1;
      while (j < rest.length && rest[j] !== q && (q === "`" || rest[j] !== "\n")) j += rest[j] === "\\" ? 2 : 1;
      const text = rest.slice(0, rest[j] === q ? j + 1 : j);
      push("string", text); i += text.length; continue;
    }
    const num = NUMBER.exec(rest);
    if (num && !/[\w$]/.test(src[i - 1] ?? "")) { push("number", num[0]); i += num[0].length; continue; }
    const word = WORD.exec(rest);
    if (word) { push(KEYWORDS.has(word[0]) ? "keyword" : "plain", word[0]); i += word[0].length; continue; }
    push("plain", q); i++;
  }
  return out;
}
