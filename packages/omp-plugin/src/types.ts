export interface OmpContextUsage {
  tokens?: number;
  contextWindow?: number;
  used?: number;
  limit?: number;
}

export interface OmpExtensionContext {
  cwd?: string;
  sessionId?: string;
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
  sendUserMessage?: (
    text: string,
    options?: { deliverAs?: "steer" | "followUp" | string },
  ) => Promise<void> | void;
}
