export type AgentState = "idle" | "thinking" | "working" | "done" | "error";

export interface MascotEvent {
  state: AgentState;
  detail?: string;
}

export function subscribeAgentEvents(
  onState: (ev: MascotEvent) => void,
  url = "http://127.0.0.1:4789/events",
): () => void {
  let source: EventSource | null = null;
  let retryTimer: number | null = null;
  let closed = false;

  const connect = () => {
    if (closed) return;
    source = new EventSource(url);

    source.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as MascotEvent;
        if (parsed.state) onState(parsed);
      } catch {
        // ignore malformed frames
      }
    };

    source.onerror = () => {
      source?.close();
      source = null;
      if (!closed && retryTimer === null) {
        retryTimer = window.setTimeout(() => {
          retryTimer = null;
          connect();
        }, 3000);
      }
    };
  };

  connect();

  return () => {
    closed = true;
    if (retryTimer !== null) clearTimeout(retryTimer);
    source?.close();
  };
}
