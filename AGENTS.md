# Agent Guidelines (`agent-mascot`)

## Architecture Overview

- **Monorepo (npm workspaces):**
  - `apps/mascot`: Tauri v2 desktop app (`src/` TypeScript + Three.js/VRM frontend, `src-tauri/` Rust backend).
  - `packages/protocol`: Shared `MascotEvent` and `MascotState` TypeScript types.
  - `packages/opencode-plugin`: OpenCode server plugin (`opencode-agent-mascot`) subscribing to `ctx.event.subscribe()` and polling the mascot bridge.
  - `packages/omp-plugin`: Oh My Pi extension (`omp-agent-mascot`) subscribing to `ExtensionAPI` events and polling `omp:`-prefixed replies.
- **Local HTTP Bridge (`127.0.0.1:47890`):**
  - `GET /health` — liveness check.
  - `POST /event` — routes `MascotEvent` to the matching session window (spawning one if needed).
  - `GET /replies` — drains queued user replies / `__create__` / `__switch_model__` / `__switch_agent__` / `__switch_thinking__` requests (supports `?prefix=` and `?excludePrefix=` for multi-harness isolation).
  - `POST /sessions` — updates known OpenCode sessions (preserving `omp:` entries) for the HUD session picker.
  - `POST /sessions/upsert` & `POST /sessions/remove` — registers/removes individual `omp:` sessions.
  - `POST /commands` — updates known OpenCode slash commands for reply-box autocomplete.
  - `POST /models` — updates known LLM models per harness (`?harness=omp` or default `opencode`) for the bubble model switcher.
  - `POST /agents` — updates known agents/modes per harness (`?harness=omp` or default `opencode`) for the bubble agent/mode switcher.
  - `GET /vroid/callback` — VRoid Hub OAuth PKCE callback.

## Key Technical Invariants

1. **macOS Full-Screen Overlay Ordering:**
   - `tauri.conf.json` keeps `"windows": []`. The `main` window MUST be spawned dynamically in `.setup()` **after** `app.set_activation_policy(tauri::ActivationPolicy::Accessory)`. Pre-creating it statically binds it to Space 1 and prevents it from floating over full-screen apps.
   - All overlay windows (`main`, `mascot_*`, `bubble_*`) must call `configure_macos_overlay_window()` on the main thread (`orderOut` -> `setHidesOnDeactivate(false)` -> `setCollectionBehavior(CanJoinAllSpaces | FullScreenAuxiliary)` -> `setLevel(1001)` -> `orderFrontRegardless`).
2. **Tauri v2 Capabilities & Concurrency:**
   - `apps/mascot/src-tauri/capabilities/default.json` must list all window label patterns (`"main"`, `"mascot_*"`, `"bubble_*"`) and required window permissions (`core:window:allow-start-dragging`, `core:window:allow-hide`).
   - `update_bubble` must hold `SessionRegistry::bubble_create_lock` when checking/building `bubble_*` windows so concurrent streaming events never spawn stacked duplicate windows.
   - Avoid `backdrop-filter` / `contain: paint` on `.speech-bubble` (causes `WKWebView` scroll ghosting across macOS Spaces), and use in-webview CSS `data-tooltip` popups instead of native `title` attributes (which render below `level 1001` windows).
3. **VRM 1.0 Coordinate Conventions (`VrmController.ts`):**
   - Normalized VRM 1.0 models face `+Z` with `+Y` up and `+X` to the viewer's right.
   - Look-at yaw is `+atan2(dir.x, dir.z)` and pitch is `-asin(dir.y)`.
   - `UpperLeg` forward bend is `-X`, `LowerLeg` backward knee bend is `+X`.
   - Always relax bones not controlled by the active state/fidget so poses don't leak across state transitions.
4. **Bundle Hygiene:**
   - Keep `.blend` source files and large raw assets in `assets/source-models/`, never in `apps/mascot/public/`, so `tauri build` stays lean.
5. **OpenCode Event & SDK Schema:**
   - Event payloads live on `event.data` (e.g. `event.data.sessionID`, `event.data.delta`, `event.data.text`).
   - Tool names arrive on `session.tool.input.started` (`data.name`) while `session.tool.called` only carries `data.id`; maintain the `callIdToToolName` map and never leak raw `call_*` IDs to the UI.
   - SDK list/get methods (`ctx.session.list()`, `ctx.command.list()`, `ctx.model.list()`, `ctx.session.context()`) may return `{ data: ... }` wrappers; always unwrap `.data` when present.
   - `session.usage.updated` reports cumulative session tokens; compute active context window usage from the latest `m.type === "assistant"` message in `ctx.session.context()` (`input + output + cache.read`) against `model.limit.context`.

## Verification Commands

- OpenCode plugin typecheck: `npm --workspace=opencode-agent-mascot run typecheck`
- `omp` plugin typecheck: `npm --workspace=omp-agent-mascot run typecheck`
- Frontend build: `npm --workspace=@agent-mascot/mascot run build`
- Rust check: `cargo check` (in `apps/mascot/src-tauri`)
- Full release bundle: `npm run build`
