import { CircleAlert, Info, X } from "lucide-react";
import { cloneElement, useId, useRef, useState, type ReactElement, type ReactNode, type Ref } from "react";
import { Popover } from "./popover";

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

export function InfoTip({ id, label, text }: { id: string; label: string; text: string }) {
  const [shown, setShown] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <span className="info-tip" onMouseEnter={() => setShown(true)} onMouseLeave={() => setShown(false)}
      onFocus={() => setShown(true)} onBlur={() => setShown(false)}>
      <button ref={button} type="button" className="info-tip-btn" aria-label={label} aria-describedby={id}><Info /></button>
      {shown && <Popover anchor={button} align="center" prefer="top" role="tooltip" id={id} className="tooltip">{text}</Popover>}
    </span>
  );
}

type TipProps = Record<string, unknown> & { ref?: Ref<HTMLElement> };

// Portal tooltip replacing a native `title`, so it never gets hidden under or overlaps sibling floating UI.
export function Tooltip({ text, children }: { text: string; children: ReactElement<TipProps> }) {
  const [shown, setShown] = useState(false);
  const anchor = useRef<HTMLElement>(null);
  const id = useId();
  const chain = (name: string, next: () => void) => (e: unknown) => { (children.props[name] as ((e: unknown) => void) | undefined)?.(e); next(); };
  return <>
    {cloneElement(children, {
      ref: anchor, "aria-describedby": shown ? id : children.props["aria-describedby"],
      onMouseEnter: chain("onMouseEnter", () => setShown(true)), onMouseLeave: chain("onMouseLeave", () => setShown(false)),
      onFocus: chain("onFocus", () => setShown(true)), onBlur: chain("onBlur", () => setShown(false)),
    })}
    {shown && <Popover anchor={anchor} align="center" prefer="top" role="tooltip" id={id} className="tooltip">{text}</Popover>}
  </>;
}
