import path from "node:path";
import {
  DEFAULT_BRIDGE_URL,
  type MascotEvent,
  type MascotModelRef,
  type MascotState,
} from "@agent-mascot/protocol";
import type {
  OmpExtensionAPI,
  OmpExtensionContext,
  OmpModelInfo,
} from "./types.js";

function formatToolAction(toolName?: string): string {
  if (!toolName) return "Working...";
  const clean = toolName.replace(/^(call_|toolu_|tc_)/i, "");
  return `Using ${clean}`;
}

function extractTextFromMessage(msg: unknown): string {
  if (!msg || typeof msg !== "object") return "";
  const m = msg as Record<string, unknown>;
  if (typeof m.text === "string") return m.text;
  if (typeof m.content === "string") return m.content;
  if (Array.isArray(m.content)) {
    return m.content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const p = part as Record<string, unknown>;
          if (p.type === "text" && typeof p.text === "string") return p.text;
        }
        return "";
      })
      .join("");
  }
  return "";
}

function resolveContextUsage(
  ctx?: OmpExtensionContext,
): { used: number; limit: number } | undefined {
  const usage = ctx?.getContextUsage?.();
  if (!usage) return undefined;
  const used =
    typeof usage.used === "number"
      ? usage.used
      : typeof usage.tokens === "number"
        ? usage.tokens
        : undefined;
  const limit =
    typeof usage.limit === "number"
      ? usage.limit
      : typeof usage.contextWindow === "number"
        ? usage.contextWindow
        : undefined;
  if (used !== undefined && limit !== undefined && limit > 0) {
    return { used, limit };
  }
  return undefined;
}

function toMascotModelRef(m?: OmpModelInfo): MascotModelRef | undefined {
  if (!m?.id) return undefined;
  return {
    providerID: m.providerID ?? m.provider ?? "omp",
    id: m.id,
    name: m.name || m.id,
  };
}

export default function agentMascotExtension(pi: OmpExtensionAPI) {
  const endpoint = process.env.AGENT_MASCOT_ENDPOINT || DEFAULT_BRIDGE_URL;
  let sessionId = `omp:${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  let sessionTitle = `omp (${path.basename(process.cwd())})`;
  let textBuffer = "";
  let lastContextUsage: { used: number; limit: number } | undefined;
  let lastModel: MascotModelRef | undefined;
  let currentMode: "code" | "plan" = "code";
  let lastThinkingLevel: string | undefined = pi.getThinkingLevel?.();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const pushToMascot = async (
    state: MascotState,
    detail?: string,
    sourceEvent?: string,
    toolName?: string,
  ) => {
    if (stopped) return;
    const payload: MascotEvent = {
      state,
      detail,
      sessionId,
      toolName,
      sourceEvent,
      model: lastModel,
      agent: currentMode,
      thinkingLevel: lastThinkingLevel,
      contextUsage: lastContextUsage,
      timestamp: Date.now(),
    };
    try {
      await fetch(`${endpoint}/event`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {
      // Mascot app not running; ignore
    }
  };

  const upsertSession = async () => {
    try {
      await fetch(`${endpoint}/sessions/upsert`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: sessionId, title: sessionTitle }),
      });
    } catch {
      // Ignore
    }
  };

  const removeSession = async () => {
    try {
      await fetch(`${endpoint}/sessions/remove`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: sessionId }),
      });
    } catch {
      // Ignore
    }
  };

  const syncModes = async () => {
    try {
      await fetch(`${endpoint}/agents?harness=omp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([
          {
            id: "code",
            name: "code",
            description: "Standard coding mode",
            color: "#38bdf8",
          },
          {
            id: "plan",
            name: "plan",
            description: "Read-only planning mode",
            color: "#f59e0b",
          },
        ]),
      });
    } catch {
      // Ignore
    }
  };

  const syncModels = async (ctx: OmpExtensionContext) => {
    try {
      const list = ctx.models?.list?.() ?? [];
      if (list.length === 0) return;
      const payload = list
        .filter((m) => typeof m.id === "string")
        .map((m) => ({
          id: m.id,
          providerID: m.providerID ?? m.provider ?? "omp",
          name: m.name || m.id,
        }));
      await fetch(`${endpoint}/models?harness=omp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {
      // Ignore
    }
  };

  const startReplyPolling = (ctx: OmpExtensionContext) => {
    if (pollTimer) return;
    pollTimer = setInterval(async () => {
      if (stopped) return;
      try {
        const res = await fetch(
          `${endpoint}/replies?prefix=${encodeURIComponent(sessionId)}`,
        );
        if (!res.ok) return;
        const replies = (await res.json()) as Array<{
          sessionId: string;
          text: string;
        }>;
        for (const reply of replies) {
          if (reply.sessionId === "omp:__create__") {
            await ctx.newSession?.();
            await upsertSession();
            await pushToMascot("idle", undefined, "session_start");
            continue;
          }
          if (reply.sessionId === `__switch_thinking__:${sessionId}` && reply.text) {
            const nextLevel = reply.text.trim();
            if (nextLevel) {
              pi.setThinkingLevel?.(nextLevel);
              lastThinkingLevel = pi.getThinkingLevel?.() ?? nextLevel;
              await pushToMascot("idle", undefined, "thinking_switched");
            }
            continue;
          }
          if (reply.sessionId === `__switch_agent__:${sessionId}` && reply.text) {
            const nextMode = reply.text.trim() === "plan" ? "plan" : "code";
            if (nextMode !== currentMode) {
              currentMode = nextMode;
              await pi.sendUserMessage?.("/plan");
              await pushToMascot("idle", undefined, "mode_switched");
            }
            continue;
          }
          if (reply.sessionId === `__switch_model__:${sessionId}` && reply.text) {
            try {
              const ref = JSON.parse(reply.text) as {
                providerID: string;
                id: string;
              };
              const list = ctx.models?.list?.() ?? [];
              const found = list.find(
                (m) =>
                  m.id === ref.id &&
                  (m.providerID ?? m.provider ?? "omp") === ref.providerID,
              );
              const target: OmpModelInfo = found ?? {
                id: ref.id,
                provider: ref.providerID,
                providerID: ref.providerID,
              };
              await pi.setModel?.(target);
              lastModel = toMascotModelRef(target) ?? {
                providerID: ref.providerID,
                id: ref.id,
                name: ref.id,
              };
              await pushToMascot("idle", undefined, "model_switched");
            } catch {
              // Ignore model switch failure
            }
            continue;
          }
          if (reply.sessionId === `__rename__:${sessionId}` && reply.text) {
            sessionTitle = reply.text.trim();
            void upsertSession();
            continue;
          }
          const trimmed = reply.text.trim();
          if (!trimmed) continue;

          if (trimmed === "/compact") {
            if (ctx.compact) {
              await ctx.compact();
            } else {
              await pi.sendUserMessage?.("/compact");
            }
            continue;
          }
          if (trimmed === "/new") {
            await ctx.newSession?.();
            continue;
          }
          await pi.sendUserMessage?.(trimmed, { deliverAs: "steer" });
        }
      } catch {
        // Mascot bridge not running; ignore
      }
    }, 450);
  };

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.sessionId) {
      sessionId = ctx.sessionId.startsWith("omp:")
        ? ctx.sessionId
        : `omp:${ctx.sessionId}`;
    }
    if (ctx.cwd) {
      sessionTitle = `omp (${path.basename(ctx.cwd)})`;
    }
    lastContextUsage = resolveContextUsage(ctx) ?? lastContextUsage;
    lastModel =
      toMascotModelRef(ctx.models?.current?.() ?? ctx.model) ?? lastModel;
    lastThinkingLevel = pi.getThinkingLevel?.() ?? lastThinkingLevel ?? "off";
    await upsertSession();
    await syncModes();
    await syncModels(ctx);
    await pushToMascot("idle", undefined, "session_start");
    startReplyPolling(ctx);
  });

  pi.on("agent_start", async () => {
    textBuffer = "";
    await pushToMascot("thinking", "Thinking...", "agent_start");
  });

  pi.on("turn_start", async () => {
    textBuffer = "";
    await pushToMascot("thinking", "Thinking...", "turn_start");
  });

  pi.on("tool_call", async (event) => {
    const toolName =
      typeof event.toolName === "string" ? event.toolName : undefined;
    await pushToMascot(
      "working",
      formatToolAction(toolName),
      "tool_call",
      toolName,
    );
  });

  pi.on("tool_execution_start", async (event) => {
    const toolName =
      typeof event.toolName === "string" ? event.toolName : undefined;
    await pushToMascot(
      "working",
      formatToolAction(toolName),
      "tool_execution_start",
      toolName,
    );
  });

  pi.on("message_update", async (event) => {
    const ame =
      event.assistantMessageEvent &&
      typeof event.assistantMessageEvent === "object"
        ? (event.assistantMessageEvent as Record<string, unknown>)
        : undefined;
    const delta =
      typeof ame?.delta === "string"
        ? ame.delta
        : typeof event.delta === "string"
          ? event.delta
          : "";
    if (delta) {
      textBuffer += delta;
      await pushToMascot("speaking", textBuffer, "message_update");
      return;
    }
    const full = extractTextFromMessage(event.message);
    if (full) {
      textBuffer = full;
      await pushToMascot("speaking", textBuffer, "message_update");
    }
  });

  pi.on("message_end", async (event) => {
    const full = extractTextFromMessage(event.message) || textBuffer;
    if (full) {
      textBuffer = full;
      await pushToMascot("speaking", full, "message_end");
    }
  });

  pi.on("turn_end", async (_event, ctx) => {
    lastContextUsage = resolveContextUsage(ctx) ?? lastContextUsage;
    lastModel =
      toMascotModelRef(ctx.models?.current?.() ?? ctx.model) ?? lastModel;
    lastThinkingLevel = pi.getThinkingLevel?.() ?? lastThinkingLevel;
    await pushToMascot("idle", textBuffer || undefined, "turn_end");
  });

  pi.on("agent_end", async (_event, ctx) => {
    lastContextUsage = resolveContextUsage(ctx) ?? lastContextUsage;
    lastModel =
      toMascotModelRef(ctx.models?.current?.() ?? ctx.model) ?? lastModel;
    lastThinkingLevel = pi.getThinkingLevel?.() ?? lastThinkingLevel;
    await pushToMascot("idle", textBuffer || undefined, "agent_end");
  });

  pi.on("session_shutdown", async () => {
    stopped = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    await removeSession();
  });
}
