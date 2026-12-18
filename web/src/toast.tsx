import { useEffect } from "react";
import { X } from "lucide-react";

export type Toast = { text: string; undo?: () => void };

let handler: (toast: Toast) => void = () => {};
export const showToast = (toast: Toast) => handler(toast);
export const setToastHandler = (fn: (toast: Toast) => void) => { handler = fn; };

export function Toasts({ toast, onClose }: { toast: Toast | null; onClose: () => void }) {
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(onClose, 6000);
    return () => clearTimeout(timer);
  }, [toast, onClose]);
  if (!toast) return null;
  return (
    <div className="toast" role="status">
      <span>{toast.text}</span>
      {toast.undo && <button className="quiet" onClick={() => { toast.undo!(); onClose(); }}>Undo</button>}
      <button className="quiet" aria-label="Dismiss" onClick={onClose}><X /></button>
    </div>
  );
}
