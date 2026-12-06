export interface OmpModelInfo {
  id: string;
  provider?: string;
  providerID?: string;
  name?: string;
}

export interface OmpContextUsage {
  tokens?: number;
  contextWindow?: number;
  used?: number;
  limit?: number;
}

export interface OmpExtensionContext {
  cwd?: string;
  sessionId?: string;
  model?: OmpModelInfo;
  models?: {
    current?: () => OmpModelInfo | undefined;
    list?: () => OmpModelInfo[];
  };
  getContextUsage?: () => OmpContextUsage | undefined;
  newSession?: () => Promise<void> | void;
  compact?: () => Promise<void> | void;
}

export type OmpEventHandler = (
  event: Record<string, unknown>,
  ctx: OmpExtensionContext,
) => Promise<unknown> | unknown;

export interface OmpExtensionAPI {
  on: (eventName: string, handler: OmpEventHandler) => void;
  setModel?: (model: OmpModelInfo) => Promise<void> | void;
  getThinkingLevel?: () => string | undefined;
  setThinkingLevel?: (level: string) => void;
  sendUserMessage?: (
    text: string,
    options?: { deliverAs?: "steer" | "followUp" | string },
  ) => Promise<void> | void;
}
