<div align="center">
  <img src="apps/mascot/src-tauri/icons/128x128@2x.png" width="128" height="128" alt="Agent Mascot icon" />
  <h1>Agent Mascot</h1>
  <p>A transparent, always-on-top 3D desktop mascot for <a href="https://opencode.ai">OpenCode</a> built with <strong>Tauri v2</strong>, <strong>Three.js</strong>, and <strong>VRM 1.0</strong> (<code>@pixiv/three-vrm</code>).</p>
</div>

Each active OpenCode session gets its own floating desktop avatar that reacts live to agent states (thinking, typing/working, speaking, asking, success, error), tracks your mouse cursor across the screen when idle, performs idle fidget animations, and displays streaming Markdown responses in a movable companion bubble with a reply input box.

## Features

- **VRM 1.0 & 0.x Support:** Load any `.vrm` avatar via the HUD picker, system tray menu, VRoid Hub OAuth (PKCE), or per-session `modelUrl`. Includes a procedural fallback avatar.
- **Live OpenCode & `omp` Integration:** Server plugin (`opencode-agent-mascot`) and `omp` extension (`omp-agent-mascot`) forward session lifecycle, tool activity, and streaming text output to the local HTTP bridge (`127.0.0.1:47890`).
- **Multi-Session Windows:** Automatically spawns a dedicated mascot window per active session (expanding leftward from the bottom-right corner) and auto-closes idle secondary windows after 120s.
- **macOS Full-Screen Overlay:** Configures `ActivationPolicy::Accessory`, `CanJoinAllSpaces | FullScreenAuxiliary`, and window level `1001` so mascots float above native full-screen apps and video players.
- **Detached Companion Response Bubble:** Renders streaming Markdown responses in a separate, draggable, scrollable overlay window positioned above the mascot.
  - **Multiline Reply Box:** Auto-growing textarea (`Enter` sends, `Shift+Enter` inserts a newline) plus a `💬` HUD button to start a new turn anytime.
  - **Slash (`/`) Commands:** Type `/` in the reply box to autocomplete and run registered commands (`Tab`/`Enter` to complete, `Enter` to send).
  - **Agent, Model & Thinking Strip:** Compact pill strip above the reply box showing the active agent/mode (color-coded for OpenCode agents and `omp` `code`/`plan` modes), active model (current model pinned at top, grouped by provider with newest versions first), and thinking/reasoning level — each clickable to switch mid-session.
  - **Context Window Ring:** Circular progress indicator in the bubble header showing active context usage (`used / limit (%)`) on hover.
- **Session Picker (`⚡`):** List active OpenCode and `omp` sessions, bind a window to any session, create a new session (`+ New Session` — auto-starts `opencode serve` if no harness is active, or lets you pick OpenCode vs. `omp` when both are connected), rename (`✎`), or dismiss (`✕`, persisted across restarts).
- **Global Cursor Eye-Tracking, Idle Fidgets & Props:** Tracks the OS cursor across the entire display while idle, performs randomized idle fidgets (stretch, yawn, look around, look at tail, sway, persistent stool-sitting with skirt-lift), and projects hand/seat-anchored holographic props (`HoloKeyboard` while `working`, `HoloStool` while `sit`).
- **Cross-Platform System Tray:** Native status bar / tray icon (macOS template menu bar icon, Windows system tray, GNOME/Linux AppIndicator) with Show/Hide, Dismiss Bubbles, Model Switcher, and Quit.

## Workspace Layout

```
agent-mascot/
├── apps/mascot/               # Tauri v2 + Vite + Three.js desktop app
│   ├── public/models/         # Bundled .vrm models
│   ├── src/                   # Frontend (Three.js scene, VRM controller, HUD, Markdown)
│   └── src-tauri/             # Rust backend (HTTP bridge, session registry, macOS overlay, tray)
├── packages/
│   ├── protocol/              # Shared TypeScript event & state types
│   ├── opencode-plugin/       # OpenCode server plugin (opencode-agent-mascot)
│   └── omp-plugin/            # Oh My Pi extension (omp-agent-mascot)
├── scripts/
│   └── export_blend_to_vrm.py # Headless Blender -> VRM 1.0 converter
└── assets/source-models/      # Non-bundled .blend source files
```

## Quick Start

### Development

```bash
npm install
npm run dev
```

### Build Standalone App

```bash
npm run build
```

On macOS, this outputs:
- `apps/mascot/src-tauri/target/release/bundle/macos/Agent Mascot.app`
- `apps/mascot/src-tauri/target/release/bundle/dmg/Agent Mascot_0.1.0_aarch64.dmg`

### OpenCode & `omp` Plugin Setup

- **OpenCode:** Register `opencode-agent-mascot` in `~/.config/opencode/opencode.json` (pointing to `packages/opencode-plugin`) so OpenCode streams session events to `http://127.0.0.1:47890`.
- **`omp` (Oh My Pi):** Link `packages/omp-plugin` (`omp plugin link ./packages/omp-plugin`).

### Converting `.blend` Models to `.vrm`

With Blender 4.2+ and `VRM_Addon_for_Blender` installed:

```bash
./scripts/export_blend_to_vrm.py
```

## Controls

- **Move mascot:** Drag the `✥` handle in the HUD or `Shift + Left-drag` anywhere on the mascot.
- **Orbit/Zoom camera:** Left-drag / scroll on the mascot canvas.
- **Send message (`💬`):** Opens the companion bubble in New Message mode (`Enter` sends, `Shift+Enter` adds a newline, `/` opens command autocomplete).
- **Sessions (`⚡`):** Bind, create (`+ New Session`), rename (`✎`), or close (`✕`) OpenCode sessions.
- **Preview states:** Click `idle` (cycles deterministically through `stretch`, `yawn`, `lookAround`, `lookAtTail`, `sway`, and `sit`), `think`, `work`, `speak`, `ask`, `done`, or `err` in the bottom HUD.

## Bring Your Own Models (VRM)

This repository does **not** redistribute third-party character model files. Out of the box, Agent Mascot renders the built-in procedural fallback avatar until you supply a `.vrm` file:

- Drop a `.vrm` file at `apps/mascot/public/models/mascot.vrm` (and/or `mzem-claude.vrm`, `kemei.vrm`, `xiaochai.vrm`) — these paths are gitignored.
- Or load any `.vrm` at runtime using the **VRM** button in the HUD or **VRoid Hub** OAuth.

### Tested Community Models (Download from Original Authors)

| Local Filename | Character | Author | Original Source |
| --- | --- | --- | --- |
| `bluefatfish.vrm` / `mascot.vrm` | BlueFatFish (DeepSeek Whale-chan) | 木子恶魔 (MZEM) | [Aplaybox](https://www.aplaybox.com/details/model/ayXkRzVflmnd) |
| `mzem-claude.vrm` | DS FatFish Claude Workwear Edition | 木子恶魔 (MZEM) | [Aplaybox](https://www.aplaybox.com/details/model/GEpblLG297r7) |
| `kemei.vrm` / `xiaochai.vrm` | 克妹与小柴 (Kemei & Xiaochai Q-version) | bruce5800 | [Aplaybox](https://www.aplaybox.com/details/model/PaVT4DT1R6Tl) |


