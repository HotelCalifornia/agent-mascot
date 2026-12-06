import { Plugin } from "@opencode/plugin";
import {
  DEFAULT_BRIDGE_URL,
  type MascotEvent,
  type MascotModelRef,
  type MascotPromptAction,
  type MascotPromptChoice,
  type MascotState,
} from "@agent-mascot/protocol";

interface PluginOptions {
  endpoint?: string;
}

const callIdToToolName = new Map<string, string>();
const sessionTextBuffers = new Map<string, string>();
const sessionContextUsage = new Map<string, { used: number; limit: number }>();
const sessionActiveModel = new Map<string, MascotModelRef>();
const sessionActiveAgent = new Map<string, string>();
const sessionThinkingLevel = new Map<string, string>();
const modelContextLimits = new Map<string, number>();
const modelDisplayNames = new Map<string, string>();
const modelVariants = new Map<string, string[]>();

/**
 * Converts internal tool names into friendly, natural status descriptions.
 * Never leaks raw call IDs (e.g. "call_12345") to the UI.
 */
function formatToolAction(rawName?: string): string {
  if (!rawName) return "Working...";
  if (/^(call_|toolu_|tc_|[0-9a-f]{8}-[0-9a-f]{4})/i.test(rawName)) {
    return "Working...";
  }

  const name = rawName.toLowerCase();
  switch (name) {
    case "shell":
    case "bash":
    case "terminal":
    case "exec":
      return "Running command...";
    case "read":
    case "read_file":
    case "readfile":
      return "Reading file...";
    case "edit":
    case "edit_file":
    case "editfile":
      return "Editing file...";
    case "write":
    case "write_file":
    case "writefile":
      return "Writing file...";
    case "glob":
    case "find_files":
      return "Searching files...";
    case "grep":
    case "search":
    case "find_in_files":
      return "Searching code...";
    case "websearch":
    case "google_search":
      return "Searching web...";
    case "webfetch":
    case "fetch":
      return "Fetching webpage...";
    case "question":
    case "ask":
      return "Asking question...";
    case "subagent":
    case "agent":
      return "Delegating task...";
    case "generate_image":
      return "Generating image...";
    case "generate_video":
      return "Generating video...";
    default: {
      const clean = rawName.replace(/^tools\./, "").replace(/[_\.]/g, " ");
      const capitalized = clean.charAt(0).toUpperCase() + clean.slice(1);
      return `Using ${capitalized}...`;
    }
  }
}

/**
 * Maps OpenCode V2 server events into high-level MascotState transitions.
 * Returns null for events that shouldn't change the mascot's state.
 */
function mapOpenCodeEvent(event: Record<string, unknown>): MascotEvent | null {
  const type = typeof event.type === "string" ? event.type : undefined;
  if (!type) return null;

  const data =
    (event.data as Record<string, unknown> | undefined) ??
    (event.properties as Record<string, unknown> | undefined) ??
    event;
  const formObj = data.form as Record<string, unknown> | undefined;
  const sessionId =
    typeof data.sessionID === "string"
      ? data.sessionID
      : typeof formObj?.sessionID === "string"
        ? formObj.sessionID
        : undefined;

  const rawId = typeof data.id === "string" ? data.id : undefined;
  const rawName =
    typeof data.name === "string"
      ? data.name
      : typeof data.tool === "string"
        ? data.tool
        : undefined;

  // Track call ID -> tool name mappings
  if (rawId && rawName && !/^(call_|toolu_|tc_)/i.test(rawName)) {
    callIdToToolName.set(rawId, rawName);
    if (callIdToToolName.size > 200) {
      const firstKey = callIdToToolName.keys().next().value;
      if (firstKey) callIdToToolName.delete(firstKey);
    }
  }

  const resolvedToolName =
    rawName ?? (rawId ? callIdToToolName.get(rawId) : undefined);

  const make = (state: MascotState, detail?: string): MascotEvent => ({
    state,
    detail,
    sessionId,
    toolName: resolvedToolName,
    sourceEvent: type,
    contextUsage: sessionId ? sessionContextUsage.get(sessionId) : undefined,
    model: sessionId ? sessionActiveModel.get(sessionId) : undefined,
    agent: sessionId ? sessionActiveAgent.get(sessionId) : undefined,
    thinkingLevel: sessionId ? sessionThinkingLevel.get(sessionId) : undefined,
    timestamp: Date.now(),
  });

  if (type === "session.usage.updated" && sessionId) {
    // Wait for async context refresh in setup() so we use the latest step's active context
    return null;
  }

  switch (type) {
    case "session.execution.started":
      if (sessionId) sessionTextBuffers.delete(sessionId);
      return make("thinking", "Thinking...");

    case "session.step.started":
    case "session.reasoning.started":
    case "session.reasoning.delta":
      return make("thinking", "Thinking...");

    case "session.tool.input.started":
    case "session.tool.called":
    case "session.tool.progress":
      return make("working", formatToolAction(resolvedToolName));

    case "session.text.started": {
      if (sessionId) sessionTextBuffers.set(sessionId, "");
      return make("speaking", "Responding...");
    }

    case "session.text.delta": {
      const delta = typeof data.delta === "string" ? data.delta : "";
      const current = (sessionId ? sessionTextBuffers.get(sessionId) : "") || "";
      const updated = current + delta;
      if (sessionId) sessionTextBuffers.set(sessionId, updated);
      return make("speaking", updated || "Responding...");
    }

    case "session.text.ended": {
      const fullText =
        typeof data.text === "string"
          ? data.text
          : (sessionId ? sessionTextBuffers.get(sessionId) : "");
      if (sessionId && fullText) sessionTextBuffers.set(sessionId, fullText);
      return make("speaking", fullText || "Done!");
    }

    case "permission.asked": {
      const reqId = typeof data.id === "string" ? data.id : undefined;
      const action = typeof data.action === "string" ? data.action : "permission";
      const resources = Array.isArray(data.resources)
        ? data.resources.filter((r): r is string => typeof r === "string")
        : [];
      const msg = typeof data.message === "string" ? data.message : "";
      const lines = [`**Permission requested:** \`${action}\``];
      if (msg) lines.push(msg);
      for (const r of resources.slice(0, 4)) {
        lines.push(`- \`${r}\``);
      }
      const ev = make("asking", lines.join("\n"));
      if (reqId) {
        ev.promptActions = {
          kind: "permission",
          id: reqId,
          choices: [
            { label: "Allow once", value: "once" },
            { label: "Always allow", value: "always" },
            { label: "Reject", value: "reject" },
          ],
        };
      }
      return ev;
    }

    case "form.created": {
      const formId = typeof formObj?.id === "string" ? formObj.id : undefined;
      const title =
        typeof formObj?.title === "string" ? formObj.title : "Input requested";
      const fields = Array.isArray(formObj?.fields)
        ? (formObj.fields as Array<Record<string, unknown>>)
        : [];
      const lines = [`**${title}**`];
      let promptActions: MascotPromptAction | undefined;
      for (const f of fields.slice(0, 4)) {
        const fKey = typeof f.key === "string" ? f.key : undefined;
        const fTitle = typeof f.title === "string" ? f.title : "";
        const fDesc = typeof f.description === "string" ? f.description : "";
        if (fTitle) lines.push(fTitle);
        if (fDesc) lines.push(fDesc);
        const opts = Array.isArray(f.options)
          ? (f.options as Array<Record<string, unknown>>)
          : [];
        const choices: MascotPromptChoice[] = [];
        for (const opt of opts.slice(0, 6)) {
          const label = typeof opt.label === "string" ? opt.label : "";
          const value = typeof opt.value === "string" ? opt.value : label;
          const desc = typeof opt.description === "string" ? opt.description : undefined;
          if (label) {
            choices.push({ label, description: desc, value });
          }
        }
        if (formId && fKey && choices.length > 0 && !promptActions) {
          promptActions = {
            kind: "form",
            id: formId,
            fieldKey: fKey,
            choices,
          };
        }
      }
      const ev = make("asking", lines.join("\n"));
      if (promptActions) {
        ev.promptActions = promptActions;
      }
      return ev;
    }

    case "form.replied":
    case "form.cancelled":
    case "permission.replied":
      return make("thinking", "Thinking...");

    case "session.tool.failed":
    case "session.step.failed":
    case "session.execution.failed":
    case "session.compaction.failed":
      return make("error", "Something failed");

    case "session.execution.succeeded": {
      const text = sessionId ? sessionTextBuffers.get(sessionId) : undefined;
      return make("success", text || "Done!");
    }

    case "session.idle":
    case "session.execution.interrupted":
      return make("idle");

    default:
      return null;
  }
}

export default Plugin.define({
  id: "agent-mascot",
  setup(ctx) {
    const options = (ctx.options ?? {}) as PluginOptions;
    const endpoint = (options.endpoint ?? DEFAULT_BRIDGE_URL).replace(/\/$/, "");
    const controller = new AbortController();

    let lastSentKey = "";
    let lastSentAt = 0;
    let lastSentTextAt = 0;

    async function pushToMascot(payload: MascotEvent) {
      const now = Date.now();
      // Throttle streaming text deltas to ~10-12 updates/sec
      if (payload.state === "speaking" && payload.sourceEvent === "session.text.delta") {
        if (now - lastSentTextAt < 80) {
          return;
        }
        lastSentTextAt = now;
      }

      const dedupeKey = `${payload.state}:${payload.detail ?? ""}`;
      // Throttle identical high-frequency updates (e.g. static reasoning deltas)
      if (dedupeKey === lastSentKey && now - lastSentAt < 250) {
        return;
      }
      lastSentKey = dedupeKey;
      lastSentAt = now;

      try {
        await fetch(`${endpoint}/event`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
      } catch {
        // Desktop mascot app may not be running; ignore connection errors.
      }
    }

    const refreshContextUsage = async (sessionId: string) => {
      try {
        const rawCtx = (await ctx.session.context({
          sessionID: sessionId,
        } as never)) as unknown as
          | Array<{
              type?: string;
              role?: string;
              model?: { providerID?: string; id?: string };
              tokens?: Record<string, unknown>;
            }>
          | {
              data?: Array<{
                type?: string;
                role?: string;
                model?: { providerID?: string; id?: string };
                tokens?: Record<string, unknown>;
              }>;
            };
        const msgs = Array.isArray(rawCtx)
          ? rawCtx
          : Array.isArray(rawCtx?.data)
            ? rawCtx.data
            : [];

        let lastMsg: (typeof msgs)[number] | undefined;
        let used = 0;
        for (let i = msgs.length - 1; i >= 0; i--) {
          const m = msgs[i];
          const tok = m?.tokens;
          if ((m?.type === "assistant" || m?.role === "assistant") && tok) {
            const inp = typeof tok.input === "number" ? tok.input : 0;
            const out = typeof tok.output === "number" ? tok.output : 0;
            const cache = tok.cache as Record<string, unknown> | undefined;
            const cacheRead = typeof cache?.read === "number" ? cache.read : 0;
            const candidate = inp + out + cacheRead;
            if (candidate > 0) {
              used = candidate;
              lastMsg = m;
              const msgMeta = m as unknown as { agent?: string; variant?: string };
              if (msgMeta.agent) {
                sessionActiveAgent.set(sessionId, msgMeta.agent);
              }
              if (msgMeta.variant) {
                sessionThinkingLevel.set(sessionId, msgMeta.variant);
              }
              break;
            }
          }
        }
        if (used <= 0) return;

        // Resolve the active model context limit
        let limit = 200_000;
        try {
          let modelRef = lastMsg?.model;
          if (!modelRef?.id) {
            const rawSes = (await ctx.session.get({
              sessionID: sessionId,
            } as never)) as unknown as {
              model?: { providerID?: string; id?: string };
              data?: { model?: { providerID?: string; id?: string } };
            };
            modelRef = rawSes?.model ?? rawSes?.data?.model;
          }
          if (modelRef?.id) {
            const key = `${modelRef.providerID ?? ""}:${modelRef.id}`;
            if (modelContextLimits.has(key)) {
              limit = modelContextLimits.get(key)!;
            } else {
              const rawModels = (await ctx.model.list()) as unknown as
                | Array<{ id?: string; providerID?: string; name?: string; limit?: { context?: number } }>
                | { data?: Array<{ id?: string; providerID?: string; name?: string; limit?: { context?: number } }> };
              const models = Array.isArray(rawModels)
                ? rawModels
                : Array.isArray(rawModels?.data)
                  ? rawModels.data
                  : [];
              for (const m of models) {
                if (m.id) {
                  const mKey = `${m.providerID ?? ""}:${m.id}`;
                  if (typeof m.limit?.context === "number") {
                    modelContextLimits.set(mKey, m.limit.context);
                  }
                  if (m.name) {
                    modelDisplayNames.set(mKey, m.name);
                  }
                }
              }
              if (modelContextLimits.has(key)) {
                limit = modelContextLimits.get(key)!;
              }
            }
            sessionActiveModel.set(sessionId, {
              providerID: modelRef.providerID ?? "",
              id: modelRef.id,
              name: modelDisplayNames.get(key) ?? modelRef.id,
              variants: modelVariants.get(key),
            });
          }
        } catch {
          // Keep default limit
        }

        sessionContextUsage.set(sessionId, { used, limit });
      } catch {
        // Ignore context lookup failures
      }
    };

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          signal: controller.signal,
        })) {
          const ev = event as unknown as Record<string, unknown>;
          if (
            ev.type === "session.usage.updated" ||
            ev.type === "session.step.ended" ||
            ev.type === "session.model.selected"
          ) {
            const d = (ev.data as Record<string, unknown> | undefined) ?? {};
            if (typeof d.sessionID === "string") {
              void refreshContextUsage(d.sessionID);
            }
          }
          const mapped = mapOpenCodeEvent(ev);
          if (mapped) {
            await pushToMascot(mapped);
          }
        }
      } catch {
        // Aborted on plugin unload
      }
    })();

    // Sync open OpenCode sessions & slash commands to the mascot bridge
    const syncSessions = async () => {
      if (controller.signal.aborted) return;
      try {
        const raw = (await ctx.session.list()) as unknown as
          | Array<{ id?: string; title?: string }>
          | { data?: Array<{ id?: string; title?: string }> };
        const list = Array.isArray(raw)
          ? raw
          : Array.isArray(raw?.data)
            ? raw.data
            : [];
        const payload = list
          .filter((s) => typeof s.id === "string")
          .slice(0, 25)
          .map((s) => ({ id: s.id!, title: s.title || s.id! }));
        await fetch(`${endpoint}/sessions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
      } catch {
        // Mascot bridge not running; ignore
      }
      try {
        const rawCmds = (await ctx.command.list()) as unknown as
          | Array<{ name?: string; description?: string }>
          | { data?: Array<{ name?: string; description?: string }> };
        const cmds = Array.isArray(rawCmds)
          ? rawCmds
          : Array.isArray(rawCmds?.data)
            ? rawCmds.data
            : [];
        const cmdPayload = cmds
          .filter((c) => typeof c.name === "string")
          .map((c) => ({ name: c.name!, description: c.description || "" }));
        await fetch(`${endpoint}/commands`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(cmdPayload),
          signal: controller.signal,
        });
      } catch {
        // Ignore if command list unavailable
      }
      try {
        const rawModels = (await ctx.model.list()) as unknown as
          | Array<{
              id?: string;
              providerID?: string;
              name?: string;
              limit?: { context?: number };
              variants?: Array<{ id?: string }>;
            }>
          | {
              data?: Array<{
                id?: string;
                providerID?: string;
                name?: string;
                limit?: { context?: number };
                variants?: Array<{ id?: string }>;
              }>;
            };
        const models = Array.isArray(rawModels)
          ? rawModels
          : Array.isArray(rawModels?.data)
            ? rawModels.data
            : [];
        const modelPayload = models
          .filter((m) => typeof m.id === "string" && typeof m.providerID === "string")
          .map((m) => {
            const mKey = `${m.providerID!}:${m.id!}`;
            if (typeof m.limit?.context === "number") {
              modelContextLimits.set(mKey, m.limit.context);
            }
            if (m.name) {
              modelDisplayNames.set(mKey, m.name);
            }
            const variants = Array.isArray(m.variants)
              ? m.variants
                  .map((v) => v.id)
                  .filter((id): id is string => typeof id === "string" && id.length > 0)
              : [];
            if (variants.length > 0) {
              modelVariants.set(mKey, variants);
            }
            return {
              id: m.id!,
              providerID: m.providerID!,
              name: m.name || m.id!,
              variants: variants.length > 0 ? variants : undefined,
            };
          });
        await fetch(`${endpoint}/models`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(modelPayload),
          signal: controller.signal,
        });
      } catch {
        // Ignore if model list unavailable
      }
      try {
        const rawAgents = (await ctx.agent.list()) as unknown as
          | Array<{ id?: string; name?: string; description?: string; color?: string; mode?: string; hidden?: boolean }>
          | { data?: Array<{ id?: string; name?: string; description?: string; color?: string; mode?: string; hidden?: boolean }> };
        const agents = Array.isArray(rawAgents)
          ? rawAgents
          : Array.isArray(rawAgents?.data)
            ? rawAgents.data
            : [];
        const agentPayload = agents
          .filter((a) => !a.hidden && a.mode !== "subagent" && (a.id || a.name))
          .map((a) => ({
            id: (a.id || a.name)!,
            name: a.name || a.id!,
            description: a.description || "",
            color: typeof a.color === "string" && a.color ? a.color : undefined,
          }));
        await fetch(`${endpoint}/agents`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(agentPayload),
          signal: controller.signal,
        });
      } catch {
        // Ignore if agent list unavailable
      }
    };
    void syncSessions();
    const sessionSyncTimer = setInterval(() => void syncSessions(), 5000);

    // Poll mascot bridge for user replies and session creation requests
    const replyPollTimer = setInterval(() => {
      if (controller.signal.aborted) return;
      void (async () => {
        try {
          const res = await fetch(`${endpoint}/replies?excludePrefix=omp:`, {
            signal: controller.signal,
          });
          if (!res.ok) return;
          const replies = (await res.json()) as Array<{
            sessionId: string;
            text: string;
          }>;
          for (const reply of replies) {
            if (reply.sessionId === "__create__") {
              try {
                const rawCreated = (await ctx.session.create({})) as unknown as
                  | { id?: string; data?: { id?: string } }
                  | undefined;
                const createdId = rawCreated?.id ?? rawCreated?.data?.id;
                if (createdId) {
                  await pushToMascot({
                    state: "idle",
                    sessionId: createdId,
                    timestamp: Date.now(),
                  });
                  if (reply.text) {
                    await ctx.session.prompt({
                      sessionID: createdId,
                      text: reply.text,
                    });
                  }
                  void syncSessions();
                }
              } catch {
                // Ignore create failure
              }
              continue;
            }
            if (reply.sessionId.startsWith("__switch_thinking__:") && reply.text) {
              const targetSid = reply.sessionId.slice("__switch_thinking__:".length);
              const nextLevel = reply.text.trim();
              if (nextLevel) {
                sessionThinkingLevel.set(targetSid, nextLevel);
                await pushToMascot({
                  state: "idle",
                  sessionId: targetSid,
                  thinkingLevel: nextLevel,
                  timestamp: Date.now(),
                });
              }
              continue;
            }
            if (reply.sessionId.startsWith("__switch_agent__:") && reply.text) {
              const targetSid = reply.sessionId.slice("__switch_agent__:".length);
              try {
                const nextAgent = reply.text.trim();
                if (nextAgent) {
                  await ctx.session.switchAgent({
                    sessionID: targetSid,
                    agent: nextAgent,
                  } as never);
                  sessionActiveAgent.set(targetSid, nextAgent);
                  await pushToMascot({
                    state: "idle",
                    sessionId: targetSid,
                    agent: nextAgent,
                    timestamp: Date.now(),
                  });
                }
              } catch {
                // Ignore agent switch failure
              }
              continue;
            }
            if (reply.sessionId.startsWith("__switch_model__:") && reply.text) {
              const targetSid = reply.sessionId.slice("__switch_model__:".length);
              try {
                const ref = JSON.parse(reply.text) as {
                  providerID: string;
                  id: string;
                };
                if (ref.providerID && ref.id) {
                  await ctx.session.switchModel({
                    sessionID: targetSid,
                    model: { providerID: ref.providerID, id: ref.id },
                  } as never);
                  const mKey = `${ref.providerID}:${ref.id}`;
                  const updatedModel: MascotModelRef = {
                    providerID: ref.providerID,
                    id: ref.id,
                    name: modelDisplayNames.get(mKey) ?? ref.id,
                  };
                  sessionActiveModel.set(targetSid, updatedModel);
                  await pushToMascot({
                    state: "idle",
                    sessionId: targetSid,
                    model: updatedModel,
                    timestamp: Date.now(),
                  });
                }
              } catch {
                // Ignore model switch failure
              }
              continue;
            }
            if (reply.sessionId.startsWith("__action__:") && reply.text) {
              const targetSid = reply.sessionId.slice("__action__:".length);
              try {
                const act = JSON.parse(reply.text) as {
                  kind: "form" | "permission";
                  id: string;
                  fieldKey?: string;
                  value: string;
                };
                if (act.kind === "form" && act.id && act.fieldKey) {
                  await ctx.session.form.reply({
                    sessionID: targetSid,
                    formID: act.id,
                    answer: { [act.fieldKey]: act.value },
                  } as never);
                } else if (act.kind === "permission" && act.id) {
                  await ctx.permission.reply({
                    sessionID: targetSid,
                    requestID: act.id,
                    reply: act.value as "once" | "always" | "reject",
                  } as never);
                }
              } catch {
                // Ignore action reply failure
              }
              continue;
            }
            if (reply.sessionId.startsWith("__rename__:") && reply.text) {
              const targetId = reply.sessionId.slice("__rename__:".length);
              try {
                await ctx.session.update({
                  sessionID: targetId,
                  title: reply.text,
                });
                void syncSessions();
              } catch {
                // Ignore rename failure
              }
              continue;
            }
            if (reply.sessionId === "__delete__" && reply.text) {
              try {
                await ctx.session.remove({ sessionID: reply.text });
                void syncSessions();
              } catch {
                // Ignore delete failure
              }
              continue;
            }
            if (!reply.sessionId || !reply.text) continue;
            try {
              const trimmed = reply.text.trim();
              if (trimmed.startsWith("/")) {
                const spaceIdx = trimmed.indexOf(" ");
                const cmdName =
                  spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx);
                const cmdArgs =
                  spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();
                if (cmdName === "compact") {
                  await ctx.session.compact({
                    sessionID: reply.sessionId,
                  } as never);
                  continue;
                }
                if (cmdName === "new") {
                  const rawCreated = (await ctx.session.create({})) as unknown as
                    | { id?: string; data?: { id?: string } }
                    | undefined;
                  const createdId = rawCreated?.id ?? rawCreated?.data?.id;
                  if (createdId) {
                    await pushToMascot({
                      state: "idle",
                      sessionId: createdId,
                      timestamp: Date.now(),
                    });
                    void syncSessions();
                  }
                  continue;
                }
                try {
                  await ctx.session.command({
                    sessionID: reply.sessionId,
                    command: cmdName,
                    arguments: cmdArgs,
                  } as never);
                  continue;
                } catch {
                  // Fall back to sending as a normal prompt if not a registered command
                }
              }
              const variant = sessionThinkingLevel.get(reply.sessionId);
              await ctx.session.prompt({
                sessionID: reply.sessionId,
                text: reply.text,
                ...(variant ? { variant } : {}),
              } as never);
            } catch {
              // Session may no longer exist; ignore
            }
          }
        } catch {
          // Mascot bridge not running; ignore
        }
      })();
    }, 500);

    return () => {
      clearInterval(sessionSyncTimer);
      clearInterval(replyPollTimer);
      controller.abort();
    };
  },
});
