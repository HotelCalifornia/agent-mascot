import "./style.css";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  MascotEvent,
  MascotModelRef,
  MascotPromptAction,
  MascotState,
} from "@agent-mascot/protocol";
import { MascotScene } from "./mascot/MascotScene";
import { subscribeMascotEvents } from "./bridge/eventClient";
import { renderMarkdown } from "./ui/markdown";
import {
  configureVroid,
  getVroidStatus,
  isTauri,
  loadVroidModel,
  onVroidAuth,
  startVroidAuth,
} from "./bridge/vroidClient";

const isBubbleMode =
  new URLSearchParams(window.location.search).get("mode") === "bubble";

if (isBubbleMode) {
  document.body.classList.add("bubble-mode");
  const bubble = document.getElementById("speech-bubble") as HTMLDivElement;
  const speechText = document.getElementById("speech-text") as HTMLSpanElement;
  const speechTitle = document.getElementById("speech-title") as HTMLSpanElement | null;
  const speechClose = document.getElementById("speech-close") as HTMLButtonElement | null;
  const speechContent = document.getElementById("speech-content") as HTMLDivElement | null;
  const header = bubble.querySelector(".speech-bubble-header") as HTMLDivElement | null;
  const contextRing = document.getElementById("context-ring") as HTMLSpanElement | null;
  const contextRingFill = document.getElementById("context-ring-fill") as SVGCircleElement | null;
  const modelPill = document.getElementById("model-pill") as HTMLButtonElement | null;
  const modelMenu = document.getElementById("model-menu") as HTMLDivElement | null;
  const agentPill = document.getElementById("agent-pill") as HTMLButtonElement | null;
  const agentMenu = document.getElementById("agent-menu") as HTMLDivElement | null;
  const thinkingPill = document.getElementById("thinking-pill") as HTMLButtonElement | null;
  const thinkingMenu = document.getElementById("thinking-menu") as HTMLDivElement | null;
  const promptActionsEl = document.getElementById("prompt-actions") as HTMLDivElement | null;
  const replyForm = document.getElementById("reply-form") as HTMLFormElement | null;
  const replyInput = document.getElementById("reply-input") as HTMLTextAreaElement | null;
  const commandMenu = document.getElementById("command-menu") as HTMLDivElement | null;

  type KnownCmd = { name: string; description?: string };
  const fallbackCommands: KnownCmd[] = [
    { name: "compact", description: "Compact session context" },
    { name: "init", description: "Initialize project instructions" },
    { name: "review", description: "Review recent changes" },
    { name: "new", description: "Start a new session" },
    { name: "clear", description: "Clear session view" },
  ];
  let cachedCommands: KnownCmd[] = fallbackCommands;
  let filteredCommands: KnownCmd[] = [];
  let selectedCmdIdx = 0;

  const refreshCommands = async () => {
    if (!isTauri()) return;
    try {
      const list = await invoke<KnownCmd[]>("list_known_commands");
      if (list.length > 0) {
        const seen = new Set(list.map((c) => c.name));
        cachedCommands = [
          ...list,
          ...fallbackCommands.filter((f) => !seen.has(f.name)),
        ];
        if (replyInput?.value.startsWith("/")) {
          renderCommandMenu();
        }
      }
    } catch {
      // Keep fallback commands
    }
  };
  void refreshCommands();

  const hideCommandMenu = () => {
    filteredCommands = [];
    selectedCmdIdx = 0;
    commandMenu?.classList.add("hidden");
  };

  const renderCommandMenu = () => {
    if (!commandMenu || !replyInput) return;
    const val = replyInput.value;
    if (!val.startsWith("/") || val.includes("\n") || val.includes(" ")) {
      hideCommandMenu();
      return;
    }
    const query = val.slice(1).toLowerCase();
    const starts = cachedCommands.filter((c) =>
      c.name.toLowerCase().startsWith(query),
    );
    const contains = cachedCommands.filter(
      (c) =>
        !c.name.toLowerCase().startsWith(query) &&
        c.name.toLowerCase().includes(query),
    );
    filteredCommands = [...starts, ...contains];
    if (filteredCommands.length === 0) {
      hideCommandMenu();
      return;
    }
    selectedCmdIdx = Math.max(
      0,
      Math.min(selectedCmdIdx, filteredCommands.length - 1),
    );
    commandMenu.innerHTML = "";
    filteredCommands.forEach((cmd, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `command-item${idx === selectedCmdIdx ? " active" : ""}`;
      btn.innerHTML = `<span class="command-name">/${cmd.name}</span><span class="command-desc">${cmd.description ?? ""}</span>`;
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        replyInput.value = `/${cmd.name} `;
        autoResizeInput();
        hideCommandMenu();
        replyInput.focus();
      });
      commandMenu.appendChild(btn);
      if (idx === selectedCmdIdx) {
        btn.scrollIntoView({ block: "nearest" });
      }
    });
    commandMenu.classList.remove("hidden");
  };

  const autoResizeInput = () => {
    if (!replyInput) return;
    replyInput.style.height = "auto";
    replyInput.style.height = `${Math.min(replyInput.scrollHeight, 84)}px`;
  };

  type BubbleMsg = {
    title: string;
    detail: string;
    visible: boolean;
    model?: MascotModelRef | null;
    agent?: string | null;
    thinkingLevel?: string | null;
    contextUsage?: { used: number; limit: number } | null;
    promptActions?: MascotPromptAction | null;
  };

  type KnownAgentItem = {
    id: string;
    name?: string;
    description?: string;
    color?: string;
  };

  let lastKnownUsage: { used: number; limit: number } | null = null;
  let lastKnownModel: MascotModelRef | null = null;
  let lastKnownAgent: string | null = null;
  let lastKnownThinking: string | null = null;
  let knownAgentsCache: KnownAgentItem[] = [];
  let activePromptActions: MascotPromptAction | null = null;

  const DEFAULT_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"];

  const updateThinkingPill = (level?: string | null) => {
    if (!thinkingPill) return;
    if (level) {
      lastKnownThinking = level;
    }
    const hasVariants = (lastKnownModel?.variants?.length ?? 0) > 0;
    const effective = lastKnownThinking ?? (hasVariants ? "default" : null);
    if (!effective) {
      thinkingPill.classList.add("hidden");
      return;
    }
    thinkingPill.textContent = effective;
    thinkingPill.title = `Thinking: ${effective}`;
    thinkingPill.setAttribute("data-tooltip", `Thinking: ${effective} (click to switch)`);
    thinkingPill.classList.remove("hidden");
  };

  if (thinkingPill && thinkingMenu) {
    thinkingPill.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      agentMenu?.classList.add("hidden");
      modelMenu?.classList.add("hidden");
      if (!thinkingMenu.classList.contains("hidden")) {
        thinkingMenu.classList.add("hidden");
        return;
      }
      const levels =
        lastKnownModel?.variants && lastKnownModel.variants.length > 0
          ? lastKnownModel.variants
          : DEFAULT_THINKING_LEVELS;
      thinkingMenu.innerHTML = "";
      for (const lvl of levels) {
        const isCurrent = lastKnownThinking === lvl;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `command-item${isCurrent ? " active" : ""}`;
        const nameSpan = document.createElement("span");
        nameSpan.className = "command-name";
        nameSpan.textContent = lvl;
        btn.appendChild(nameSpan);
        btn.addEventListener("mousedown", async (ev) => {
          if (ev.button !== 0) return;
          ev.preventDefault();
          thinkingMenu.classList.add("hidden");
          updateThinkingPill(lvl);
          if (isTauri()) {
            await invoke("switch_thinking_level", { level: lvl });
          }
        });
        thinkingMenu.appendChild(btn);
      }
      thinkingMenu.classList.remove("hidden");
    });
  }

  const DEFAULT_AGENT_PALETTE = [
    "#38bdf8",
    "#f59e0b",
    "#34d399",
    "#a78bfa",
    "#f472b6",
    "#fb7185",
  ];

  const resolveAgentColor = (id: string, explicitColor?: string): string => {
    if (explicitColor && CSS.supports("color", explicitColor)) {
      return explicitColor;
    }
    const key = id.trim().toLowerCase();
    if (key === "build") return "#38bdf8";
    if (key === "plan") return "#f59e0b";
    if (key === "explore") return "#34d399";
    if (key === "general") return "#a78bfa";
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    }
    return DEFAULT_AGENT_PALETTE[hash % DEFAULT_AGENT_PALETTE.length];
  };

  const applyAgentPillColor = (id: string, explicitColor?: string) => {
    if (!agentPill) return;
    const color = resolveAgentColor(id, explicitColor);
    agentPill.style.borderColor = `color-mix(in srgb, ${color} 55%, transparent)`;
    agentPill.style.backgroundColor = `color-mix(in srgb, ${color} 18%, transparent)`;
    agentPill.style.color = `color-mix(in srgb, ${color} 35%, #ffffff)`;
  };

  const refreshKnownAgents = async () => {
    if (!isTauri()) return [] as KnownAgentItem[];
    try {
      const agents = await invoke<KnownAgentItem[]>("list_known_agents");
      knownAgentsCache = agents;
      return agents;
    } catch {
      return knownAgentsCache;
    }
  };

  const updateAgentPill = (agent?: string | null) => {
    if (!agentPill) return;
    if (agent) {
      lastKnownAgent = agent;
    }
    const effective = lastKnownAgent;
    if (!effective) {
      agentPill.classList.add("hidden");
      return;
    }
    const matched = knownAgentsCache.find((a) => a.id === effective);
    agentPill.textContent = matched?.name || effective;
    agentPill.title = effective;
    agentPill.setAttribute("data-tooltip", `Agent: ${matched?.name || effective} (click to switch)`);
    applyAgentPillColor(effective, matched?.color);
    agentPill.classList.remove("hidden");
    if (!matched && isTauri()) {
      void refreshKnownAgents().then((list) => {
        const found = list.find((a) => a.id === lastKnownAgent);
        if (found) {
          agentPill.textContent = found.name || found.id;
          applyAgentPillColor(found.id, found.color);
        }
      });
    }
  };

  if (agentPill && agentMenu) {
    agentPill.addEventListener("mousedown", async (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      modelMenu?.classList.add("hidden");
      if (!agentMenu.classList.contains("hidden")) {
        agentMenu.classList.add("hidden");
        return;
      }
      if (!isTauri()) return;
      try {
        const agents = await refreshKnownAgents();
        if (agents.length === 0) return;
        agentMenu.innerHTML = "";

        const appendAgentBtn = (a: KnownAgentItem, isCurrent: boolean) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `command-item${isCurrent ? " active" : ""}`;
          const nameSpan = document.createElement("span");
          nameSpan.className = "command-name";
          nameSpan.textContent = a.name || a.id;
          const resolvedColor = resolveAgentColor(a.id, a.color);
          nameSpan.style.color = `color-mix(in srgb, ${resolvedColor} 45%, #ffffff)`;
          const descSpan = document.createElement("span");
          descSpan.className = "command-desc";
          descSpan.textContent = a.description || "";
          btn.appendChild(nameSpan);
          btn.appendChild(descSpan);
          btn.addEventListener("mousedown", async (ev) => {
            if (ev.button !== 0) return;
            ev.preventDefault();
            agentMenu.classList.add("hidden");
            updateAgentPill(a.id);
            await invoke("switch_session_agent", { agentId: a.id });
          });
          agentMenu.appendChild(btn);
        };

        const current = agents.find((a) => a.id === lastKnownAgent);
        if (current) {
          appendAgentBtn(current, true);
        }
        const rest = agents
          .filter((a) => a.id !== lastKnownAgent)
          .sort((a, b) =>
            (a.name || a.id).localeCompare(b.name || b.id, undefined, {
              sensitivity: "base",
            }),
          );
        for (const a of rest) {
          appendAgentBtn(a, false);
        }
        agentMenu.classList.remove("hidden");
      } catch {
        // Ignore agent list failure
      }
    });
  }

  const updateModelPill = (model?: MascotModelRef | null) => {
    if (!modelPill) return;
    if (model && model.id) {
      lastKnownModel = model;
    }
    const effective = lastKnownModel;
    if (!effective || !effective.id) {
      modelPill.classList.add("hidden");
      return;
    }
    const display = effective.name || effective.id;
    modelPill.textContent = display;
    modelPill.title = `${effective.providerID}/${effective.id}`;
    modelPill.setAttribute("data-tooltip", `Model: ${display} (click to switch)`);
    modelPill.classList.remove("hidden");
  };

  if (modelPill && modelMenu) {
    modelPill.addEventListener("mousedown", async (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      agentMenu?.classList.add("hidden");
      if (!modelMenu.classList.contains("hidden")) {
        modelMenu.classList.add("hidden");
        return;
      }
      if (!isTauri()) return;
      try {
        const models = await invoke<
          Array<{ id: string; providerID: string; name?: string; variants?: string[] }>
        >("list_known_models");
        if (models.length === 0) return;
        modelMenu.innerHTML = "";

        const isCurrentModel = (m: { id: string; providerID: string }) =>
          lastKnownModel?.id === m.id &&
          lastKnownModel?.providerID === m.providerID;

        const appendModelBtn = (
          m: { id: string; providerID: string; name?: string; variants?: string[] },
          isCurrent: boolean,
        ) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `command-item${isCurrent ? " active" : ""}`;
          const nameSpan = document.createElement("span");
          nameSpan.className = "command-name";
          nameSpan.textContent = m.name || m.id;
          const provSpan = document.createElement("span");
          provSpan.className = "command-desc";
          provSpan.textContent = m.providerID;
          btn.appendChild(nameSpan);
          btn.appendChild(provSpan);
          btn.addEventListener("mousedown", async (ev) => {
            if (ev.button !== 0) return;
            ev.preventDefault();
            modelMenu.classList.add("hidden");
            const nextModel: MascotModelRef = {
              providerID: m.providerID,
              id: m.id,
              name: m.name || m.id,
              variants: m.variants,
            };
            updateModelPill(nextModel);
            await invoke("switch_session_model", {
              providerId: m.providerID,
              modelId: m.id,
            });
          });
          modelMenu.appendChild(btn);
        };

        // 1. Pin current model at top
        const current = models.find(isCurrentModel);
        if (current) {
          appendModelBtn(current, true);
        }

        // 2. Group remaining models by provider (alphabetical) and sort alphabetically within each group
        const groups = new Map<string, Array<{ id: string; providerID: string; name?: string }>>();
        for (const m of models) {
          if (isCurrentModel(m)) continue;
          const prov = m.providerID || "other";
          let arr = groups.get(prov);
          if (!arr) {
            arr = [];
            groups.set(prov, arr);
          }
          arr.push(m);
        }
        const sortedProviders = Array.from(groups.keys()).sort((a, b) =>
          a.localeCompare(b, undefined, { sensitivity: "base" }),
        );
        const compareModelNames = (a: string, b: string) => {
          const tokA = a.split(/(\d+(?:\.\d+)?)/);
          const tokB = b.split(/(\d+(?:\.\d+)?)/);
          const len = Math.max(tokA.length, tokB.length);
          for (let i = 0; i < len; i++) {
            const sa = tokA[i] ?? "";
            const sb = tokB[i] ?? "";
            if (sa === sb) continue;
            const na = /^\d+(?:\.\d+)?$/.test(sa) ? Number.parseFloat(sa) : null;
            const nb = /^\d+(?:\.\d+)?$/.test(sb) ? Number.parseFloat(sb) : null;
            if (na !== null && nb !== null) {
              // Descending version numbers (newest first)
              if (na !== nb) return nb - na;
            }
            const cmp = sa.localeCompare(sb, undefined, { sensitivity: "base" });
            if (cmp !== 0) return cmp;
          }
          return 0;
        };

        for (const prov of sortedProviders) {
          const header = document.createElement("div");
          header.className = "model-group-header";
          header.textContent = prov;
          modelMenu.appendChild(header);
          const list = groups.get(prov)!;
          list.sort((a, b) =>
            compareModelNames(a.name || a.id, b.name || b.id),
          );
          for (const m of list) {
            appendModelBtn(m, false);
          }
        }
        modelMenu.classList.remove("hidden");
      } catch {
        // Ignore model list failure
      }
    });
  }

  const updateContextRing = (usage?: { used: number; limit: number } | null) => {
    if (!contextRing || !contextRingFill) return;
    if (usage && usage.limit > 0) {
      lastKnownUsage = usage;
    }
    const effective = lastKnownUsage;
    if (!effective || effective.limit <= 0) {
      contextRing.classList.add("hidden");
      return;
    }
    const pct = Math.max(0, Math.min(1, effective.used / effective.limit));
    const circumference = 2 * Math.PI * 6.5;
    contextRingFill.style.strokeDashoffset = `${circumference * (1 - pct)}`;
    contextRingFill.style.stroke =
      pct > 0.9 ? "#f87171" : pct > 0.7 ? "#fbbf24" : "#60a5fa";
    const fmt = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`);
    contextRing.setAttribute(
      "data-tooltip",
      `Context: ${fmt(effective.used)} / ${fmt(effective.limit)} (${Math.round(pct * 100)}%)`,
    );
    contextRing.classList.remove("hidden");
  };

  const renderPromptActions = (actions?: MascotPromptAction | null) => {
    activePromptActions = actions && actions.choices.length > 0 ? actions : null;
    if (!promptActionsEl) return;
    if (!actions || actions.choices.length === 0) {
      promptActionsEl.innerHTML = "";
      promptActionsEl.classList.add("hidden");
      return;
    }
    promptActionsEl.innerHTML = "";
    for (const choice of actions.choices) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "prompt-choice-btn";
      const labelEl = document.createElement("span");
      labelEl.className = "prompt-choice-label";
      labelEl.textContent = choice.label;
      btn.appendChild(labelEl);
      if (choice.description) {
        const descEl = document.createElement("span");
        descEl.className = "prompt-choice-desc";
        descEl.textContent = choice.description;
        btn.appendChild(descEl);
      }
      let triggered = false;
      const selectChoice = async () => {
        if (triggered) return;
        triggered = true;
        activePromptActions = null;
        promptActionsEl.classList.add("hidden");
        if (isTauri()) {
          await invoke("submit_prompt_action", {
            actionJson: JSON.stringify({
              kind: actions.kind,
              id: actions.id,
              fieldKey: actions.fieldKey,
              value: choice.value,
            }),
          });
        }
        renderBubble({
          title: "Thinking",
          detail: `Selected: **${choice.label}**`,
          visible: true,
        });
      };
      // Trigger on mousedown so a single click works even when the overlay window isn't focused
      btn.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        void selectChoice();
      });
      btn.addEventListener("click", () => void selectChoice());
      promptActionsEl.appendChild(btn);
    }
    promptActionsEl.classList.remove("hidden");
  };

  const renderBubble = (payload: BubbleMsg) => {
    if (!payload.visible) {
      bubble.classList.add("hidden");
      return;
    }
    if (speechTitle) speechTitle.textContent = payload.title;
    updateAgentPill(payload.agent);
    updateModelPill(payload.model);
    updateThinkingPill(payload.thinkingLevel);
    updateContextRing(payload.contextUsage);
    renderPromptActions(payload.promptActions);
    if (payload.detail) {
      speechText.innerHTML = renderMarkdown(payload.detail);
      if (speechContent) speechContent.style.display = "";
    } else {
      speechText.innerHTML = "";
      if (speechContent) speechContent.style.display = "none";
      replyInput?.focus();
    }
    bubble.classList.remove("hidden");
    if (speechContent) {
      speechContent.scrollTop = speechContent.scrollHeight;
    }
  };

  if (replyForm && replyInput) {
    replyInput.addEventListener("input", () => {
      autoResizeInput();
      renderCommandMenu();
    });

    replyInput.addEventListener("focus", () => {
      void refreshCommands();
    });

    const submitReply = async () => {
      const text = replyInput.value.trim();
      if (!text) return;
      hideCommandMenu();
      replyInput.value = "";
      autoResizeInput();
      replyInput.disabled = true;
      try {
        // If a form prompt is active, submit typed text as the custom form answer
        if (activePromptActions?.kind === "form" && activePromptActions.fieldKey) {
          const pending = activePromptActions;
          activePromptActions = null;
          promptActionsEl?.classList.add("hidden");
          if (isTauri()) {
            await invoke("submit_prompt_action", {
              actionJson: JSON.stringify({
                kind: "form",
                id: pending.id,
                fieldKey: pending.fieldKey,
                value: text,
              }),
            });
          }
          renderBubble({
            title: "Thinking",
            detail: `Answered: **${text}**`,
            visible: true,
          });
          return;
        }

        if (isTauri()) {
          await invoke("send_reply", { sessionId: null, text });
        }
        renderBubble({ title: "Thinking", detail: "Sending reply...", visible: true });
      } catch (err) {
        replyInput.value = text;
        autoResizeInput();
        renderBubble({
          title: "Error",
          detail: typeof err === "string" ? err : String(err),
          visible: true,
        });
      } finally {
        replyInput.disabled = false;
        replyInput.focus();
      }
    };

    replyForm.addEventListener("submit", (e) => {
      e.preventDefault();
      void submitReply();
    });

    replyInput.addEventListener("keydown", (e) => {
      if (filteredCommands.length > 0 && !commandMenu?.classList.contains("hidden")) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          selectedCmdIdx = (selectedCmdIdx + 1) % filteredCommands.length;
          renderCommandMenu();
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          selectedCmdIdx =
            (selectedCmdIdx - 1 + filteredCommands.length) % filteredCommands.length;
          renderCommandMenu();
          return;
        }
        if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
          e.preventDefault();
          const chosen = filteredCommands[selectedCmdIdx];
          if (chosen) {
            replyInput.value = `/${chosen.name} `;
            autoResizeInput();
            hideCommandMenu();
          }
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          hideCommandMenu();
          return;
        }
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void submitReply();
      }
    });
  }

  if (isTauri()) {
    const win = getCurrentWebviewWindow();
    if (header) {
      header.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
        e.preventDefault();
        void invoke("start_bubble_drag");
      });
    }
    if (speechClose) {
      speechClose.addEventListener("click", () => {
        void win.hide();
      });
    }
    void win.listen<{ title: string; detail: string; visible: boolean }>(
      "mascot://bubble",
      (evt) => {
        if (evt.payload) renderBubble(evt.payload);
      },
    );
    void invoke<{ title: string; detail: string; visible: boolean } | null>(
      "get_initial_bubble",
    ).then((initial) => {
      if (initial) renderBubble(initial);
    });
  }
} else {
  initMascotWindow();
}

function initMascotWindow() {

const canvas = document.getElementById("mascot-canvas") as HTMLCanvasElement;
const badge = document.getElementById("state-badge") as HTMLSpanElement;
const bubble = document.getElementById("speech-bubble") as HTMLDivElement;
const speechText = document.getElementById("speech-text") as HTMLSpanElement;
const speechTitle = document.getElementById("speech-title") as HTMLSpanElement | null;
const speechClose = document.getElementById("speech-close") as HTMLButtonElement | null;
const speechContent = document.getElementById("speech-content") as HTMLDivElement | null;
const replyForm = document.getElementById("reply-form") as HTMLFormElement | null;
const replyInput = document.getElementById("reply-input") as HTMLInputElement | null;

if (speechClose) {
  speechClose.addEventListener("click", () => {
    bubble.classList.add("hidden");
  });
}

if (replyForm && replyInput) {
  const submitReply = async () => {
    const text = replyInput.value.trim();
    if (!text) return;

    replyInput.value = "";
    replyInput.disabled = true;
    try {
      if (isTauri()) {
        await invoke("send_reply", {
          sessionId: boundSessionId ?? null,
          text,
        });
      }
      applyMascotEvent({
        state: "thinking",
        detail: "Sending reply...",
        sessionId: boundSessionId,
        timestamp: Date.now(),
      });
    } catch (err) {
      replyInput.value = text;
      applyMascotEvent({
        state: "error",
        detail: typeof err === "string" ? err : "Could not send reply",
        sessionId: boundSessionId,
        timestamp: Date.now(),
      });
    } finally {
      replyInput.disabled = false;
      replyInput.focus();
    }
  };

  replyForm.addEventListener("submit", (e) => {
    e.preventDefault();
    void submitReply();
  });

  replyInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitReply();
    }
  });
}
const fileInput = document.getElementById("vrm-file-input") as HTMLInputElement;
const dragHandle = document.getElementById("drag-handle") as HTMLButtonElement;
const chatBtn = document.getElementById("chat-btn") as HTMLButtonElement | null;
const sessionsBtn = document.getElementById("sessions-btn") as HTMLButtonElement | null;
const mascotCloseBtn = document.getElementById("mascot-close-btn") as HTMLButtonElement | null;
const sessionsModal = document.getElementById("sessions-modal") as HTMLDivElement | null;
const sessionsClose = document.getElementById("sessions-close") as HTMLButtonElement | null;
const sessionNewBtn = document.getElementById("session-new-btn") as HTMLButtonElement | null;
const sessionHarnessPicker = document.getElementById("session-harness-picker") as HTMLDivElement | null;
const sessionStatus = document.getElementById("session-status") as HTMLDivElement | null;
const sessionsList = document.getElementById("sessions-list") as HTMLDivElement | null;

async function refreshSessionsModal() {
  if (!sessionsList) return;
  const prevScroll = sessionsList.scrollTop;
  if (sessionsList.children.length === 0) {
    sessionsList.innerHTML = `<div class="vroid-status">Loading...</div>`;
  }
  try {
    const sessions = isTauri()
      ? await invoke<Array<{ id: string; title?: string }>>("list_known_sessions")
      : [];
    if (sessions.length === 0) {
      sessionsList.innerHTML = `<div class="vroid-status">No active OpenCode sessions found</div>`;
      return;
    }
    sessionsList.innerHTML = "";
    for (const s of sessions) {
      const row = document.createElement("div");
      row.className = "session-row";

      const btn = document.createElement("button");
      btn.className = `session-item${boundSessionId === s.id ? " active" : ""}`;
      btn.textContent = s.title || s.id;
      btn.title = s.id;
      btn.addEventListener("click", async () => {
        boundSessionId = s.id;
        if (isTauri()) {
          await invoke("bind_window_session", { sessionId: s.id });
        }
        sessionsModal?.classList.add("hidden");
        applyMascotEvent({
          state: "idle",
          sessionId: s.id,
          timestamp: Date.now(),
        });
      });

      const renameBtn = document.createElement("button");
      renameBtn.className = "session-close-btn";
      renameBtn.textContent = "✎";
      renameBtn.title = "Rename session";
      renameBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const input = document.createElement("input");
        input.type = "text";
        input.className = "session-rename-input";
        input.value = s.title || s.id;
        row.replaceChildren(input);
        input.focus();
        input.select();

        let committed = false;
        const commit = async () => {
          if (committed) return;
          committed = true;
          const nextTitle = input.value.trim();
          if (nextTitle && nextTitle !== (s.title || s.id) && isTauri()) {
            await invoke("rename_session", { sessionId: s.id, title: nextTitle });
          }
          void refreshSessionsModal();
        };

        input.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            void commit();
          } else if (ev.key === "Escape") {
            committed = true;
            void refreshSessionsModal();
          }
        });
        input.addEventListener("blur", () => void commit());
      });

      const closeBtn = document.createElement("button");
      closeBtn.className = "session-close-btn";
      closeBtn.textContent = "✕";
      closeBtn.title = "Close session";
      closeBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (boundSessionId === s.id) {
          boundSessionId = undefined;
        }
        row.remove();
        if (isTauri()) {
          await invoke("close_session", { sessionId: s.id });
        }
      });

      row.appendChild(btn);
      row.appendChild(renameBtn);
      row.appendChild(closeBtn);
      sessionsList.appendChild(row);
    }
    sessionsList.scrollTop = prevScroll;
  } catch {
    sessionsList.innerHTML = `<div class="vroid-status">Could not load sessions</div>`;
  }
}

if (sessionsBtn && sessionsModal) {
  sessionsBtn.addEventListener("click", () => {
    sessionHarnessPicker?.classList.add("hidden");
    sessionStatus?.classList.add("hidden");
    sessionsModal.classList.remove("hidden");
    void refreshSessionsModal();
  });
}

if (sessionsClose && sessionsModal) {
  sessionsClose.addEventListener("click", () => {
    sessionsModal.classList.add("hidden");
  });
}

const triggerCreateSession = async (harness?: string) => {
  if (!isTauri()) return;
  try {
    await invoke("create_new_session", { harness: harness ?? null });
    sessionHarnessPicker?.classList.add("hidden");
    sessionStatus?.classList.add("hidden");
    sessionsModal?.classList.add("hidden");
    applyMascotEvent({
      state: "thinking",
      detail: `Creating new ${harness === "omp" ? "omp" : "OpenCode"} session...`,
      timestamp: Date.now(),
    });
  } catch (err) {
    if (sessionStatus) {
      sessionStatus.textContent = String(err);
      sessionStatus.classList.remove("hidden");
    }
  }
};

if (sessionNewBtn && sessionsModal) {
  sessionNewBtn.addEventListener("click", async () => {
    if (!isTauri()) return;
    sessionStatus?.classList.add("hidden");
    try {
      const harnesses = await invoke<string[]>("list_active_harnesses");
      if (harnesses.length === 0) {
        sessionHarnessPicker?.classList.add("hidden");
        if (sessionStatus) {
          sessionStatus.textContent = "Starting OpenCode server...";
          sessionStatus.classList.remove("hidden");
        }
        await triggerCreateSession("opencode");
        return;
      }
      if (harnesses.length === 1) {
        await triggerCreateSession(harnesses[0]);
        return;
      }
      if (sessionHarnessPicker) {
        sessionHarnessPicker.innerHTML = "";
        for (const h of harnesses) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "session-harness-btn";
          btn.textContent = h === "opencode" ? "OpenCode" : "omp";
          btn.addEventListener("click", () => void triggerCreateSession(h));
          sessionHarnessPicker.appendChild(btn);
        }
        sessionHarnessPicker.classList.remove("hidden");
      }
    } catch (err) {
      if (sessionStatus) {
        sessionStatus.textContent = String(err);
        sessionStatus.classList.remove("hidden");
      }
    }
  });
}

if (chatBtn) {
  chatBtn.addEventListener("click", () => {
    if (isTauri()) {
      void invoke("update_bubble", {
        title: "New Message",
        detail: "",
        visible: true,
        model: null,
        agent: null,
        thinkingLevel: null,
      });
    } else {
      bubble.classList.remove("hidden");
      replyInput?.focus();
    }
  });
}

if (mascotCloseBtn) {
  mascotCloseBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (isTauri()) {
      await invoke("close_mascot_window");
    }
  });
}

// Window dragging via HUD handle or Shift+Left-drag (linked with bubble) / Ctrl+Left-drag (mascot only)
if (isTauri()) {
  dragHandle.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    void invoke("start_mascot_drag", { independent: e.ctrlKey });
  });

  canvas.addEventListener("mousedown", (e) => {
    if (e.button === 0 && (e.shiftKey || e.ctrlKey)) {
      e.preventDefault();
      e.stopPropagation();
      void invoke("start_mascot_drag", { independent: e.ctrlKey });
    }
  });
}

const scene = new MascotScene(canvas);
let idleResetTimer: number | undefined;
let boundSessionId: string | undefined;
let lastBubbleTitle = "";

function applyMascotEvent(event: MascotEvent) {
  // If this window is bound to a specific session, ignore events for other sessions
  if (event.sessionId) {
    if (!boundSessionId) {
      boundSessionId = event.sessionId;
    } else if (boundSessionId !== event.sessionId) {
      return;
    }
  }

  window.clearTimeout(idleResetTimer);

  if (event.detail?.startsWith("__fidget:")) {
    const fidget = event.detail.slice("__fidget:".length) as
      | "stretch"
      | "yawn"
      | "lookAround"
      | "lookAtTail"
      | "sway"
      | "sit";
    scene.triggerFidget(fidget);
    return;
  }

  scene.setState(event.state);

  const cleanDetail = event.detail
    ? event.detail.replace(/running\s+(call_|toolu_|tc_)\w+/i, "Working...")
    : undefined;

  badge.textContent = event.state;
  badge.title = cleanDetail || event.state;
  badge.className = `badge state-${event.state}`;

  const isDoneOverwritingResponse =
    event.state === "success" &&
    cleanDetail === "Done!" &&
    lastBubbleTitle === "Response";

  if (cleanDetail && !isDoneOverwritingResponse) {
    const title =
      event.state === "speaking" || (event.state === "success" && cleanDetail !== "Done!")
        ? "Response"
        : event.state === "thinking"
          ? "Thinking"
          : event.state === "working"
            ? "Working"
            : event.state === "asking"
              ? "Question"
              : "Status";

    lastBubbleTitle = title;
    if (speechTitle) speechTitle.textContent = title;

    if (isTauri()) {
      void invoke("update_bubble", {
        title,
        detail: cleanDetail,
        visible: true,
        model: event.model ?? null,
        agent: event.agent ?? null,
        thinkingLevel: event.thinkingLevel ?? null,
        contextUsage: event.contextUsage ?? null,
        promptActions: event.promptActions ?? null,
      });
    } else {
      speechText.innerHTML = renderMarkdown(cleanDetail);
      bubble.classList.remove("hidden");
      if (speechContent) {
        speechContent.scrollTop = speechContent.scrollHeight;
      }
    }
  } else if (!cleanDetail && (event.state !== "idle" || lastBubbleTitle !== "Response")) {
    lastBubbleTitle = "";
    if (isTauri()) {
      void invoke("update_bubble", {
        title: "",
        detail: "",
        visible: false,
        model: null,
        agent: null,
        thinkingLevel: null,
        contextUsage: null,
        promptActions: null,
      });
    } else {
      bubble.classList.add("hidden");
    }
  }

  // Return to idle shortly after a transient success state
  if (event.state === "success") {
    idleResetTimer = window.setTimeout(() => {
      applyMascotEvent({ state: "idle", timestamp: Date.now() });
    }, 2500);
  }
}

// Listen for live events from OpenCode via the Tauri bridge
void subscribeMascotEvents(applyMascotEvent);

// Listen for model switch commands from the system tray menu
if (isTauri()) {
  const win = getCurrentWebviewWindow();
  void win.listen<string>("mascot://switch-model", (evt) => {
    if (evt.payload) {
      void scene.loadVrmFromUrl(evt.payload);
    }
  });
}

// Preview buttons in HUD
const previewFidgets = [
  "stretch",
  "yawn",
  "lookAround",
  "lookAtTail",
  "sway",
  "sit",
] as const;
let lastPreviewFidgetIdx = -1;

document
  .querySelectorAll<HTMLButtonElement>(".state-strip button")
  .forEach((btn) => {
    btn.addEventListener("click", () => {
      const state = btn.dataset.state as MascotState | undefined;
      if (!state) return;
      if (state === "idle") {
        // Successive clicks on idle cycle deterministically through all fidgets (including sit)
        lastPreviewFidgetIdx = (lastPreviewFidgetIdx + 1) % previewFidgets.length;
        const fidget = previewFidgets[lastPreviewFidgetIdx];
        badge.textContent = `idle · ${fidget}`;
        badge.className = "badge state-idle";
        applyMascotEvent({
          state: "idle",
          detail: `__fidget:${fidget}`,
          timestamp: Date.now(),
        });
        return;
      }
      applyMascotEvent({
        state,
        detail: `Preview: ${state}`,
        timestamp: Date.now(),
      });
    });
  });

// Load VRM via file picker
fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  void scene.loadVrmFromUrl(url);
});

// Load VRM via drag-and-drop onto the mascot window
window.addEventListener("dragover", (e) => {
  e.preventDefault();
});

window.addEventListener("drop", (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (!file || !file.name.toLowerCase().endsWith(".vrm")) return;
  const url = URL.createObjectURL(file);
  void scene.loadVrmFromUrl(url);
});

// VRoid Hub integration
const vroidBtn = document.getElementById("vroid-btn") as HTMLButtonElement;
const vroidModal = document.getElementById("vroid-modal") as HTMLDivElement;
const vroidClose = document.getElementById("vroid-close") as HTMLButtonElement;
const vroidStatusEl = document.getElementById("vroid-status") as HTMLDivElement;
const vroidClientId = document.getElementById(
  "vroid-client-id",
) as HTMLInputElement;
const vroidClientSecret = document.getElementById(
  "vroid-client-secret",
) as HTMLInputElement;
const vroidAuthBtn = document.getElementById(
  "vroid-auth-btn",
) as HTMLButtonElement;
const vroidModelInput = document.getElementById(
  "vroid-model-input",
) as HTMLInputElement;
const vroidLoadBtn = document.getElementById(
  "vroid-load-btn",
) as HTMLButtonElement;

async function refreshVroidStatus(autoload = false) {
  if (!isTauri()) {
    vroidStatusEl.textContent = "Requires Tauri desktop app";
    return;
  }
  const status = await getVroidStatus();
  if (status.clientId) {
    vroidClientId.value = status.clientId;
  }
  if (status.defaultModelId) {
    vroidModelInput.value = status.defaultModelId;
  }
  vroidStatusEl.textContent = status.authenticated
    ? "Connected to VRoid Hub"
    : status.configured
      ? "Configured — click Save & Sign In"
      : "Enter Client ID & Secret from hub.vroid.com";

  if (autoload && status.authenticated && status.defaultModelId) {
    try {
      const buf = await loadVroidModel(status.defaultModelId);
      await scene.loadVrmFromBuffer(buf);
    } catch (err) {
      vroidStatusEl.textContent = `Autoload failed: ${String(err)}`;
    }
  }
}

vroidBtn.addEventListener("click", () => {
  vroidModal.classList.remove("hidden");
  void refreshVroidStatus(false);
});

vroidClose.addEventListener("click", () => {
  vroidModal.classList.add("hidden");
});

vroidAuthBtn.addEventListener("click", async () => {
  try {
    await configureVroid({
      clientId: vroidClientId.value,
      clientSecret: vroidClientSecret.value,
      defaultModelId: vroidModelInput.value,
    });
    vroidStatusEl.textContent = "Opening VRoid Hub in browser...";
    await startVroidAuth();
  } catch (err) {
    vroidStatusEl.textContent = `Error: ${String(err)}`;
  }
});

vroidLoadBtn.addEventListener("click", async () => {
  vroidStatusEl.textContent = "Fetching download license & VRM...";
  try {
    const buf = await loadVroidModel(vroidModelInput.value);
    await scene.loadVrmFromBuffer(buf);
    vroidStatusEl.textContent = "Loaded model from VRoid Hub";
    vroidModal.classList.add("hidden");
  } catch (err) {
    vroidStatusEl.textContent = `Load failed: ${String(err)}`;
  }
});

void onVroidAuth((res) => {
  if (res.ok) {
    vroidStatusEl.textContent = "Connected! Click Load Model.";
  } else {
    vroidStatusEl.textContent = `Auth failed: ${res.error ?? "unknown"}`;
  }
});

void refreshVroidStatus(true);
}
