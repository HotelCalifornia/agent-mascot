import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface VroidStatus {
  configured: boolean;
  authenticated: boolean;
  clientId: string;
  defaultModelId?: string | null;
}

export interface VroidAuthResult {
  ok: boolean;
  error?: string;
}

export function isTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

export async function getVroidStatus(): Promise<VroidStatus> {
  return invoke<VroidStatus>("vroid_get_status");
}

export async function configureVroid(input: {
  clientId: string;
  clientSecret: string;
  defaultModelId?: string;
}): Promise<void> {
  await invoke("vroid_configure", {
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    defaultModelId: input.defaultModelId ?? null,
  });
}

export async function startVroidAuth(): Promise<void> {
  await invoke("vroid_start_auth");
}

export async function loadVroidModel(
  characterModelId: string,
): Promise<ArrayBuffer> {
  const bytes = await invoke<number[]>("vroid_load_model", {
    characterModelId,
  });
  return new Uint8Array(bytes).buffer;
}

export async function onVroidAuth(
  handler: (result: VroidAuthResult) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  return listen<VroidAuthResult>("vroid://auth", (evt) => {
    if (evt.payload) handler(evt.payload);
  });
}
