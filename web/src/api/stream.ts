export const backoffMs = (attempt: number) => Math.min(30_000, 1000 * 2 ** attempt);

interface Handlers {
  message: (data: string) => void;
  open?: () => void;
  error?: () => void;
}

// Browsers retry a dropped connection on their own; a source the browser gave up on (readyState CLOSED) is replaced with backoff.
export function openStream(url: string, on: Handlers) {
  let es: EventSource | null = null;
  let attempt = 0;
  let timer = 0;
  let closed = false;
  const connect = () => {
    if (closed) return;
    es = new EventSource(url);
    es.onopen = () => { attempt = 0; on.open?.(); };
    es.onmessage = (e) => { attempt = 0; on.message(e.data); };
    es.onerror = () => {
      on.error?.();
      if (es?.readyState !== 2) return;
      es.close();
      es = null;
      timer = window.setTimeout(connect, backoffMs(attempt++));
    };
  };
  connect();
  return () => { closed = true; clearTimeout(timer); es?.close(); };
}
