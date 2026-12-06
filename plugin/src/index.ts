import http from "node:http";
import { Plugin } from "@opencode/plugin";

type AgentState = "idle" | "thinking" | "working" | "done" | "error";

export default Plugin.define({
  id: "agent-mascot",
  async setup(ctx) {
    const clients = new Set<http.ServerResponse>();
    let current = { state: "idle" as AgentState, detail: "" };

    const broadcast = (state: AgentState, detail = "") => {
      current = { state, detail };
      const payload = `data: ${JSON.stringify(current)}\n\n`;
      for (const res of clients) {
        res.write(payload);
      }
    };

    const server = http.createServer((req, res) => {
      if (req.url === "/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          "Access-Control-Allow-Origin": "*",
        });
        res.write(`data: ${JSON.stringify(current)}\n\n`);
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    server.listen(4789, "127.0.0.1");

    const controller = new AbortController();
    void (async () => {
      for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
        const ev = event as { type: string; properties?: Record<string, unknown> };
        if (ev.type === "session.status") {
          const status = ev.properties?.status as { type?: string } | undefined;
          if (status?.type === "busy") broadcast("thinking");
          else if (status?.type === "idle") broadcast("done");
        } else if (ev.type === "message.part.updated") {
          const part = ev.properties?.part as { type?: string; tool?: string } | undefined;
          if (part?.type === "tool") broadcast("working", part.tool ?? "tool");
          else if (part?.type === "reasoning") broadcast("thinking");
        } else if (ev.type === "session.error") {
          broadcast("error");
        }
      }
    })().catch(() => {});

    return () => {
      controller.abort();
      for (const res of clients) res.end();
      clients.clear();
      server.close();
    };
  },
});
