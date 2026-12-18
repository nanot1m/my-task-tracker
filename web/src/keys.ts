export type Shortcut = "palette" | "create" | "search" | "next" | "prev";

export interface KeyLike { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }

export const isTyping = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), dialog[open]")) return true;
  return false;
};

export function shortcutFor(e: KeyLike, typing: boolean): Shortcut | null {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") return "palette";
  if (typing || mod || e.altKey) return null;
  switch (e.key) {
    case "c": return "create";
    case "/": return "search";
    case "j": return "next";
    case "k": return "prev";
    default: return null;
  }
}

export function stepFocus(ids: string[], current: string | null, direction: -1 | 1): string | null {
  if (!ids.length) return null;
  const i = current ? ids.indexOf(current) : -1;
  if (i < 0) return direction === 1 ? ids[0]! : ids[ids.length - 1]!;
  return ids[Math.max(0, Math.min(ids.length - 1, i + direction))]!;
}

export interface Command { id: string; label: string; group?: string; hint?: string; run: () => void }

export function filterCommands<T extends { label: string; group?: string }>(commands: T[], query: string): T[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return commands;
  return commands.filter(c => {
    const text = `${c.group ?? ""} ${c.label}`.toLowerCase();
    return words.every(w => text.includes(w));
  });
}
