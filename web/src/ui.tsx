import { CircleAlert, Info, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Popover } from "./popover";
import "./ui.css";

export function EmptyState({ icon, title, hint, action, compact }: { icon?: ReactNode; title: string; hint?: ReactNode; action?: ReactNode; compact?: boolean }) {
  return (
    <div className={`empty-state ${compact ? "compact" : ""}`} role="status">
      {icon && <div className="empty-icon" aria-hidden>{icon}</div>}
      <div className="empty-title">{title}</div>
      {hint && <div className="empty-hint">{hint}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function Skeleton({ w, h, className = "" }: { w?: string | number; h?: string | number; className?: string }) {
  return <span className={`skeleton ${className}`} style={{ width: w, height: h }} aria-hidden />;
}

export function SkeletonLines({ n = 3 }: { n?: number }) {
  return (
    <div className="skeleton-lines" aria-busy aria-label="Loading">
      {Array.from({ length: n }, (_, i) => <Skeleton key={i} w={`${[92, 70, 82, 55][i % 4]}%`} h={12} />)}
    </div>
  );
}

export function SkeletonCard() {
  return (
    <div className="card skeleton-card" aria-hidden>
      <Skeleton w="40%" h={10} />
      <Skeleton w="85%" h={14} />
      <Skeleton w="60%" h={14} />
      <div className="row"><Skeleton w={64} h={18} className="pill" /><Skeleton w={48} h={18} className="pill" /></div>
    </div>
  );
}

export function ErrorBanner({ children, onRetry, onDismiss }: { children: ReactNode; onRetry?: () => void; onDismiss?: () => void }) {
  return (
    <div className="error-banner" role="alert">
      <span className="error-icon" aria-hidden><CircleAlert /></span>
      <span className="error-text">{children}</span>
      {onRetry && <button type="button" onClick={onRetry}>Retry</button>}
      {onDismiss && <button type="button" className="quiet" onClick={onDismiss} aria-label="Dismiss"><X /></button>}
    </div>
  );
}

export const TOOLTIP_DELAY = 300;

export function useTooltip() {
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hide = () => { clearTimeout(timer.current); setShown(false); };
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    shown,
    hide,
    handlers: {
      onMouseEnter: () => { clearTimeout(timer.current); timer.current = setTimeout(() => setShown(true), TOOLTIP_DELAY); },
      onMouseLeave: hide,
      onFocus: () => { clearTimeout(timer.current); setShown(true); },
      onBlur: hide,
    },
  };
}

export function Tooltip({ anchor, id, children }: { anchor: RefObject<HTMLElement | null>; id?: string; children: ReactNode }) {
  return <Popover anchor={anchor} align="center" side="top" role="tooltip" id={id} className="tooltip">{children}</Popover>;
}

export function InfoTip({ id, label, text }: { id: string; label: string; text: string }) {
  const { shown, handlers } = useTooltip();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <span className="info-tip" {...handlers}>
      <button ref={button} type="button" className="info-tip-btn" aria-label={label} aria-describedby={id}><Info /></button>
      {shown && <Tooltip anchor={button} id={id}>{text}</Tooltip>}
    </span>
  );
}
