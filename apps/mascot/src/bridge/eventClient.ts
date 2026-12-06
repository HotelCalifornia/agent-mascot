import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { MascotEvent } from "@agent-mascot/protocol";

export type MascotEventHandler = (event: MascotEvent) => void;

export interface GlobalCursorEvent {
  x: number;
  y: number;
}

export async function subscribeCursorPosition(
  onCursor: (pos: GlobalCursorEvent) => void,
): Promise<() => void> {
  if ("__TAURI_INTERNALS__" in window) {
    const win = getCurrentWebviewWindow();
    return await win.listen<GlobalCursorEvent>("mascot://cursor", (evt) => {
      if (evt.payload) {
        onCursor(evt.payload);
      }
    });
  }
  return () => {};
}

/**
 * Subscribes to mascot state updates targeted specifically to this window
 * and hydrates the initial state.
 */
export async function subscribeMascotEvents(
  onEvent: MascotEventHandler,
): Promise<() => void> {
  // Running inside Tauri v2 webview
  if ("__TAURI_INTERNALS__" in window) {
    const win = getCurrentWebviewWindow();
    const unlisten = await win.listen<MascotEvent>("mascot://state", (evt) => {
      if (evt.payload) {
        onEvent(evt.payload);
      }
    });

    try {
      const initial = await invoke<MascotEvent | null>("get_initial_state");
      if (initial) {
        onEvent(initial);
      }
    } catch {
      // Ignore if command unavailable
    }

    return unlisten;
  }

  // Browser preview fallback: no-op unsubscribe
  return () => {};
}
