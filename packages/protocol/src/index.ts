export type MascotState =
  | "idle"
  | "thinking"
  | "working"
  | "speaking"
  | "asking"
  | "success"
  | "error";

export interface MascotPromptChoice {
  label: string;
  description?: string;
  value: string;
}

export interface MascotPromptAction {
  kind: "form" | "permission";
  id: string;
  fieldKey?: string;
  choices: MascotPromptChoice[];
}

export interface MascotModelRef {
  providerID: string;
  id: string;
  name?: string;
  variants?: string[];
}

export interface MascotEvent {
  state: MascotState;
  /** Short human-readable label (e.g. tool name or status) */
  detail?: string;
  /** OpenCode session ID associated with this event */
  sessionId?: string;
  /** Tool name when state === "working" */
  toolName?: string;
  /** Source event type from OpenCode */
  sourceEvent?: string;
  /** Optional model URL override when spawning a session window */
  modelUrl?: string;
  /** Active LLM model for this session */
  model?: MascotModelRef;
  /** Active agent ID (or omp mode) for this session */
  agent?: string;
  /** Active thinking/reasoning level for this session */
  thinkingLevel?: string;
  /** Optional context window usage stats */
  contextUsage?: {
    used: number;
    limit: number;
  };
  /** Optional interactive choices for form/permission prompts */
  promptActions?: MascotPromptAction;
  /** Epoch ms timestamp */
  timestamp: number;
}

export const DEFAULT_BRIDGE_URL = "http://127.0.0.1:47890";
