---
name: release-mascot-app
description: Build, verify, and package the standalone Agent Mascot desktop application (macOS .app/.dmg, Windows, Linux), including bundle hygiene, Tauri v2 capabilities, and macOS full-screen overlay verification.
---

# Release Mascot App

Use this workflow when building or troubleshooting the standalone bundled `Agent Mascot` application.

## 1. Pre-Build Hygiene Checks
1. **No raw `.blend` files in `public/`:** Verify `apps/mascot/public/models/` contains only `.vrm` files (source `.blend` files belong in `assets/source-models/`).
2. **Tauri v2 Capabilities:** Check `apps/mascot/src-tauri/capabilities/default.json` includes all window patterns (`"main"`, `"mascot_*"`, `"bubble_*"`) and permissions (`"core:default"`, `"core:window:allow-start-dragging"`, `"core:window:allow-hide"`).
3. **macOS Overlay Ordering:** Verify `tauri.conf.json` has `"windows": []` so `main` is spawned in `.setup()` *after* `app.set_activation_policy(tauri::ActivationPolicy::Accessory)`.

## 2. Typecheck & Build
```bash
npm --workspace=opencode-agent-mascot run typecheck
npm run build
```

Outputs on macOS:
- `apps/mascot/src-tauri/target/release/bundle/macos/Agent Mascot.app`
- `apps/mascot/src-tauri/target/release/bundle/dmg/Agent Mascot_0.1.0_aarch64.dmg`

## 3. Clean Relaunch & Health Check
```bash
kill -9 $(pgrep -f "Agent Mascot|agent-mascot|tauri dev") 2>/dev/null || true
sleep 1
open "apps/mascot/src-tauri/target/release/bundle/macos/Agent Mascot.app"
sleep 2
curl -s http://127.0.0.1:47890/health
```

## 4. Verify macOS Full-Screen Overlay (Optional)
Confirm all mascot and bubble windows are on `Layer: 1001` and `OnScreen: true`:

```bash
swift -e '
import Cocoa
let list = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
for w in list where (w[kCGWindowOwnerName as String] as? String ?? "").lowercased().contains("mascot") {
    print("Layer:", w[kCGWindowLayer as String] ?? 0, "Bounds:", w[kCGWindowBounds as String] ?? [:])
}
'
```
