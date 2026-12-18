import { createContext, memo, useContext, type MouseEvent } from "react";
import { taskIdFromPath } from "../routes";
import { renderMarkdown } from "./render";
import "./markdown.css";

export const RepoContext = createContext<string | null>(null);
export const OpenTaskContext = createContext<((id: string) => void) | null>(null);

const copy = async (button: HTMLButtonElement) => {
  const text = button.parentElement?.querySelector("pre")?.textContent ?? "";
  try { await navigator.clipboard.writeText(text); } catch { return; }
  button.textContent = "Copied";
  setTimeout(() => { button.textContent = "Copy"; }, 1500);
};

export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  const repo = useContext(RepoContext);
  const openTask = useContext(OpenTaskContext);
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const button = target.closest<HTMLButtonElement>("button.copy");
    if (button) return void copy(button);
    const link = target.closest<HTMLAnchorElement>("a");
    if (!link || !openTask || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const id = taskIdFromPath(link.getAttribute("href") ?? "");
    if (!id) return;
    e.preventDefault();
    openTask(id);
  };
  return <div className={`md ${className ?? ""}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: renderMarkdown(text, repo) }} />;
});
