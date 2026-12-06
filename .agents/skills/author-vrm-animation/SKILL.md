---
name: author-vrm-animation
description: Add or refine procedural VRM 1.0 state poses (thinking, working, speaking, etc.) and idle fidget animations (sit, yawn, stretch, lookAtTail) in VrmController.ts, avoiding coordinate inversion and clothing clipping.
---

# Author VRM Animation

Use this workflow when adding or tuning animations in `apps/mascot/src/mascot/VrmController.ts`.

## 1. VRM 1.0 Normalized Bone Conventions
- Models face **`+Z`** (toward the camera), **`+Y`** is up, **`+X`** is viewer's right (character's left).
- **Head gaze:** `yaw = +atan2(dir.x, dir.z)`, `pitch = -asin(dir.y)`.
- **Arms (from T-pose):**
  - `LeftUpperArm` lowers with `-Z` (e.g. `-1.15`), swings forward with `-Y`.
  - `RightUpperArm` lowers with `+Z` (e.g. `+1.15`), swings forward with `+Y`.
  - `LeftLowerArm` bends forward/inward with `-Y`; `RightLowerArm` with `+Y`.
- **Legs:**
  - `UpperLeg` swings forward with `-X`; `LowerLeg` bends backward at the knee with `+X`.

## 2. Prevent Pose Leaking & Clipping
- **Always relax unused bones:** Any bone rotated by a state or fidget (`LeftLowerArm`, `RightLowerArm`, `Spine`, `Hips`, `UpperLeg`, `LowerLeg`) MUST be slerped back to neutral `(0, 0, 0)` when that state/fidget is not active.
- **Avoid double-slerping:** Do not reset a bone to `0` earlier in `update()` if the active state/fidget also rotates that bone in the same frame.
- **Clothing/skirt clearance:** For chibi or short-skirt models, raise arms slightly (`z = ±0.7`) during `working`, and tilt `Hips` slightly back (`x = -0.24`) with a counter-pitched `Spine` (`+0.28`) when sitting so skirts follow the thighs.
- **Scale translations to model height:** Never hardcode large hip Y-drops; scale relative to `this.baseHipsY` (e.g. `Math.min(0.45, this.baseHipsY * 0.58)`).

## 3. Live Testing
- Click **`idle`** repeatedly in the HUD to cycle random fidgets, or click `think`/`work`/`speak`/`ask`/`done`/`err`.
- Trigger any specific fidget on demand via the local bridge:

```bash
curl -s -X POST http://127.0.0.1:47890/event \
  -H 'content-type: application/json' \
  -d '{"state":"idle","sessionId":"<session_id>","detail":"__fidget:lookAtTail","timestamp":1}'
```
