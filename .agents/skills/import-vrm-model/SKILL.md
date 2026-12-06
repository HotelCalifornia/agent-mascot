---
name: import-vrm-model
description: Import a new .vrm or .blend character model into Agent Mascot, convert .blend sources headlessly with Blender's VRM Add-on, verify humanoid bones and expressions, and wire the model into the system tray switcher.
---

# Import VRM Model

Use this workflow when adding a new 3D character model (`.vrm` or `.blend` archive) to `agent-mascot`.

## 1. Keep Source Assets Out of `public/`
- **Never** unpack `.blend`, `.psd`, or large preview archives into `apps/mascot/public/models/` (Tauri bundles everything in `public/`).
- Place raw archives and `.blend` source files under `assets/source-models/<model-name>/`.
- Place only the final `.vrm` file in `apps/mascot/public/models/<slug>.vrm`.

## 2. Converting `.blend` to VRM 1.0 Headlessly
If the model is a `.blend` file:
1. Ensure Blender 4.2+ and `VRM_Addon_for_Blender` are installed.
2. Add an entry to `jobs` in `scripts/export_blend_to_vrm.py` (or run Blender headlessly):
   - Auto-map humanoid bones: `bpy.ops.vrm.assign_vrm1_humanoid_human_bones_automatically(armature_object_name=...)`
   - Bind shape keys (`expr_smile`, `expr_blink`, `viseme_a`, etc.) to `ext.vrm1.expressions.preset.*` across all facial meshes.
   - Export with `bpy.ops.export_scene.vrm(filepath=...)`.
3. Run `./scripts/export_blend_to_vrm.py` and verify the output `.vrm` exists in `apps/mascot/public/models/`.

## 3. Validate VRM Rig & Expressions
Quickly inspect the exported `.vrm` glTF JSON chunk to confirm required humanoid bones (`hips`, `spine`, `chest`, `head`, arms, legs):

```bash
python3 -c '
import struct, json, sys
with open(sys.argv[1], "rb") as f:
    f.seek(12)
    n, _ = struct.unpack("<II", f.read(8))
    data = json.loads(f.read(n))
vrmc = data.get("extensions", {}).get("VRMC_vrm", {})
print("Bones:", sorted(vrmc.get("humanoid", {}).get("humanBones", {}).keys()))
print("Expressions:", sorted(vrmc.get("expressions", {}).get("preset", {}).keys()))
' apps/mascot/public/models/<slug>.vrm
```

## 4. Wire Into the System Tray Switcher
1. In `apps/mascot/src-tauri/src/lib.rs`, add a `MenuItem` under `TrayIconBuilder` emitting `mascot://switch-model` with `"/models/<slug>.vrm"`.
2. Rebuild with `npm run build` (or test live with `POST http://127.0.0.1:47890/event` passing `"modelUrl": "/models/<slug>.vrm"`).
