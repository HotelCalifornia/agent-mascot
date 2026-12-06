import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  VRM,
  VRMExpressionPresetName,
  VRMHumanBoneName,
  VRMLoaderPlugin,
  VRMUtils,
} from "@pixiv/three-vrm";
import type { MascotState } from "@agent-mascot/protocol";

type IdleFidget =
  | "none"
  | "stretch"
  | "yawn"
  | "lookAround"
  | "lookAtTail"
  | "sway"
  | "sit";

const FIDGET_DURATIONS: Record<Exclude<IdleFidget, "none">, number> = {
  stretch: 3.6,
  yawn: 3.0,
  lookAround: 4.2,
  lookAtTail: 4.5,
  sway: 4.5,
  sit: 8.5,
};

export class VrmController {
  public readonly vrm: VRM;
  public readonly lookAtTarget = new THREE.Object3D();
  private state: MascotState = "idle";
  private elapsed = 0;
  private nextBlinkAt = 2.5;
  private blinkProgress = -1;
  private currentGaze = new THREE.Vector3(0, 1.2, 3.0);

  private activeFidget: IdleFidget = "none";
  private fidgetElapsed = 0;
  private fidgetDir = 1;
  private nextFidgetAt = 10;
  private isSeated = false;
  private seatProgress = 0;
  private baseHipsY: number | null = null;
  private skirtBones: Array<{
    bone: THREE.Object3D;
    restQuat: THREE.Quaternion;
    localAxis: THREE.Vector3;
    maxLift: number;
  }> = [];
  private skirtChildBones: Array<{
    bone: THREE.Object3D;
    restQuat: THREE.Quaternion;
  }> = [];

  private constructor(vrm: VRM) {
    this.vrm = vrm;
    if (this.vrm.lookAt) {
      this.vrm.lookAt.target = this.lookAtTarget;
      this.vrm.lookAt.autoUpdate = true;
    }
    this.vrm.scene.add(this.lookAtTarget);
    const hips = this.vrm.humanoid?.getNormalizedBoneNode(VRMHumanBoneName.Hips);
    if (hips) {
      this.baseHipsY = hips.position.y;
    }
    this.initSkirtBones();
  }

  private initSkirtBones() {
    const rawHips = this.vrm.humanoid?.getRawBoneNode(VRMHumanBoneName.Hips);
    if (!rawHips) return;
    this.vrm.scene.updateMatrixWorld(true);
    const hipsPos = new THREE.Vector3();
    rawHips.getWorldPosition(hipsPos);

    const rootSkirtRe = /^Skirt[_A-Za-z0-9.]+/i;
    const bonePos = new THREE.Vector3();
    const boneWorldQuat = new THREE.Quaternion();
    const liftedRoots = new Set<THREE.Object3D>();

    this.vrm.scene.traverse((obj) => {
      if (!(obj as THREE.Bone).isBone) return;
      if (!rootSkirtRe.test(obj.name)) return;
      // Only control root skirt segments (skip child chain segments like Skirt_Q.L.001)
      if (obj.parent && rootSkirtRe.test(obj.parent.name)) return;

      obj.getWorldPosition(bonePos);
      const dx = bonePos.x - hipsPos.x;
      const dz = bonePos.z - hipsPos.z;
      const horiz = Math.hypot(dx, dz);
      if (horiz < 1e-4) return;

      const nx = dx / horiz;
      const nz = dz / horiz;
      // Smoothly taper lift from front (nz > 0.6 -> 1.0) through sides (nz = 0 -> ~0.48) to back (nz < -0.55 -> 0)
      const frontWeight = THREE.MathUtils.clamp((nz + 0.55) / 1.15, 0, 1);
      if (frontWeight <= 0.01) return;

      // Front bones lift cleanly forward (minimal Z-splay so center seam doesn't pinch); side bones flare outward
      const splayScale = 1 - 0.65 * frontWeight;
      const axisScene = new THREE.Vector3(-nz, 0, nx * splayScale).normalize();
      obj.getWorldQuaternion(boneWorldQuat);
      const localAxis = axisScene.applyQuaternion(boneWorldQuat.invert()).normalize();

      this.skirtBones.push({
        bone: obj,
        restQuat: obj.quaternion.clone(),
        localAxis,
        maxLift: 1.12 * frontWeight,
      });
      liftedRoots.add(obj);
    });

    // Also keep child segments of lifted skirt chains from drooping under spring-bone gravity while seated
    for (const root of liftedRoots) {
      root.traverse((child) => {
        if (child !== root && (child as THREE.Bone).isBone) {
          this.skirtChildBones.push({
            bone: child,
            restQuat: child.quaternion.clone(),
          });
        }
      });
    }
  }

  public static async loadFromBuffer(buffer: ArrayBuffer): Promise<VrmController> {
    const blob = new Blob([buffer], { type: "model/gltf-binary" });
    const url = URL.createObjectURL(blob);
    try {
      return await VrmController.load(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  public static async load(url: string): Promise<VrmController> {
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    const gltf = await loader.loadAsync(url);
    const vrm = gltf.userData.vrm as VRM | undefined;
    if (!vrm) {
      throw new Error("Loaded GLTF does not contain VRM data");
    }

    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.combineSkeletons(gltf.scene);
    VRMUtils.rotateVRM0(vrm);

    vrm.scene.traverse((obj) => {
      obj.frustumCulled = false;
    });

    return new VrmController(vrm);
  }

  public setState(state: MascotState) {
    if (this.state !== state) {
      this.state = state;
      this.activeFidget = "none";
      this.fidgetElapsed = 0;
      if (state === "idle") {
        this.nextFidgetAt = this.elapsed + 8 + Math.random() * 8;
      } else {
        this.isSeated = false;
      }
    }
  }

  public triggerFidget(fidget: Exclude<IdleFidget, "none">) {
    this.state = "idle";
    if (fidget === "sit") {
      this.isSeated = true;
      this.activeFidget = "none";
      this.fidgetElapsed = 0;
      this.nextFidgetAt = this.elapsed + 8 + Math.random() * 8;
      return;
    }
    this.activeFidget = fidget;
    this.fidgetElapsed = 0;
    this.fidgetDir = Math.random() < 0.5 ? 1 : -1;
  }

  private setBoneRotation(
    bone: VRMHumanBoneName,
    x: number,
    y: number,
    z: number,
    lerpFactor: number,
  ) {
    const node = this.vrm.humanoid?.getNormalizedBoneNode(bone);
    if (!node) return;
    const target = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));
    node.quaternion.slerp(target, lerpFactor);
  }

  private updateExpressions(delta: number) {
    const em = this.vrm.expressionManager;
    if (!em) return;

    // Blinking
    if (this.elapsed >= this.nextBlinkAt && this.blinkProgress < 0) {
      this.blinkProgress = 0;
    }
    let blinkValue = 0;
    if (this.blinkProgress >= 0) {
      this.blinkProgress += delta * 7;
      blinkValue = Math.sin(Math.min(this.blinkProgress, 1) * Math.PI);
      if (this.blinkProgress >= 1) {
        this.blinkProgress = -1;
        this.nextBlinkAt = this.elapsed + 2.2 + Math.random() * 3.5;
      }
    }
    em.setValue(VRMExpressionPresetName.Blink, blinkValue);

    // Clear mood presets before applying current state
    em.setValue(VRMExpressionPresetName.Happy, 0);
    em.setValue(VRMExpressionPresetName.Sad, 0);
    em.setValue(VRMExpressionPresetName.Surprised, 0);
    em.setValue(VRMExpressionPresetName.Relaxed, 0);
    em.setValue(VRMExpressionPresetName.Aa, 0);

    switch (this.state) {
      case "idle":
        if (this.activeFidget === "yawn") {
          const p = Math.min(1, this.fidgetElapsed / FIDGET_DURATIONS.yawn);
          const env = Math.sin(p * Math.PI);
          em.setValue(VRMExpressionPresetName.Aa, env * 0.85);
          em.setValue(VRMExpressionPresetName.Blink, Math.max(blinkValue, env * 0.75));
        } else if (this.activeFidget === "stretch") {
          const p = Math.min(1, this.fidgetElapsed / FIDGET_DURATIONS.stretch);
          const env = Math.sin(p * Math.PI);
          em.setValue(VRMExpressionPresetName.Happy, env * 0.45);
          em.setValue(VRMExpressionPresetName.Blink, Math.max(blinkValue, env * 0.5));
        }
        break;
      case "speaking": {
        const mouth = (Math.sin(this.elapsed * 14) * 0.5 + 0.5) * 0.65;
        em.setValue(VRMExpressionPresetName.Aa, mouth);
        em.setValue(VRMExpressionPresetName.Happy, 0.2);
        break;
      }
      case "asking":
        em.setValue(VRMExpressionPresetName.Surprised, 0.55);
        break;
      case "success":
        em.setValue(VRMExpressionPresetName.Happy, 0.9);
        break;
      case "error":
        em.setValue(VRMExpressionPresetName.Sad, 0.8);
        break;
      default:
        break;
    }
  }

  public getHeadWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    const headNode = this.vrm.humanoid?.getNormalizedBoneNode(VRMHumanBoneName.Head);
    if (headNode) {
      return headNode.getWorldPosition(out);
    }
    return out.set(0, 1.2, 0);
  }

  /**
   * Computes a world-space anchor just below the mascot's hands for props like the keyboard.
   */
  public getHandsAnchorPosition(out: THREE.Vector3): boolean {
    const left = this.vrm.humanoid?.getNormalizedBoneNode(VRMHumanBoneName.LeftHand);
    const right = this.vrm.humanoid?.getNormalizedBoneNode(VRMHumanBoneName.RightHand);
    if (!left || !right) return false;
    const lp = new THREE.Vector3();
    const rp = new THREE.Vector3();
    left.getWorldPosition(lp);
    right.getWorldPosition(rp);
    out.set(
      (lp.x + rp.x) * 0.5,
      Math.min(lp.y, rp.y) - 0.045,
      Math.max(lp.z, rp.z) + 0.04,
    );
    return true;
  }

  public getStoolAnchor(out: THREE.Vector3): {
    active: boolean;
    seatHeight: number;
  } {
    const active = this.seatProgress > 0.08;
    const hips = this.vrm.humanoid?.getNormalizedBoneNode(VRMHumanBoneName.Hips);
    if (!hips) {
      out.set(0, 0, -0.02);
      return { active, seatHeight: 0.26 };
    }
    const hipsWorld = new THREE.Vector3();
    hips.getWorldPosition(hipsWorld);
    out.set(hipsWorld.x, 0, hipsWorld.z - 0.03);
    const seatHeight = Math.max(0.14, hipsWorld.y - 0.04);
    return { active, seatHeight };
  }

  public update(delta: number, worldGazeTarget?: THREE.Vector3 | null) {
    this.elapsed += delta;
    const t = this.elapsed;
    const k = Math.min(1, delta * 8);

    const headPos = new THREE.Vector3();
    this.getHeadWorldPosition(headPos);

    // Gaze and eye tracking
    if (this.state === "idle" && worldGazeTarget) {
      this.currentGaze.lerp(worldGazeTarget, Math.min(1, delta * 10));
      this.lookAtTarget.position.copy(this.currentGaze);

      const dir = new THREE.Vector3().subVectors(this.currentGaze, headPos).normalize();
      const yaw = THREE.MathUtils.clamp(Math.atan2(dir.x, dir.z), -0.45, 0.45);
      const pitch = THREE.MathUtils.clamp(-Math.asin(dir.y), -0.25, 0.25);
      const idleBreathing = Math.sin(t * 1.1) * 0.02;

      this.setBoneRotation(
        VRMHumanBoneName.Head,
        pitch * 0.5 + idleBreathing,
        yaw * 0.5,
        0,
        k,
      );
    } else {
      const forwardTarget = new THREE.Vector3(headPos.x, headPos.y, headPos.z + 3.0);
      this.currentGaze.lerp(forwardTarget, Math.min(1, delta * 6));
      this.lookAtTarget.position.copy(this.currentGaze);
    }

    // Subtle breathing on chest
    this.setBoneRotation(
      VRMHumanBoneName.Chest,
      Math.sin(t * 1.8) * 0.025,
      0,
      0,
      k,
    );

    // Advance idle fidget scheduler
    if (this.state === "idle") {
      if (this.activeFidget !== "none") {
        this.fidgetElapsed += delta;
        if (this.fidgetElapsed >= FIDGET_DURATIONS[this.activeFidget]) {
          this.activeFidget = "none";
          this.fidgetElapsed = 0;
          this.nextFidgetAt = t + 10 + Math.random() * 12;
        }
      } else if (t >= this.nextFidgetAt) {
        const pool: Array<Exclude<IdleFidget, "none">> = this.isSeated
          ? ["stretch", "yawn", "lookAround", "sway"]
          : ["stretch", "yawn", "lookAround", "lookAtTail", "sway", "sit"];
        const chosen = pool[Math.floor(Math.random() * pool.length)];
        if (chosen === "sit") {
          this.isSeated = true;
          this.nextFidgetAt = t + 10 + Math.random() * 12;
        } else {
          this.activeFidget = chosen;
          this.fidgetElapsed = 0;
          this.fidgetDir = Math.random() < 0.5 ? 1 : -1;
        }
      }
    } else if (this.activeFidget !== "none") {
      this.activeFidget = "none";
      this.fidgetElapsed = 0;
    }

    // Smoothly transition seated posture (0 = standing, 1 = seated)
    const seatRate = this.isSeated ? delta / 1.5 : -delta / 0.8;
    this.seatProgress = THREE.MathUtils.clamp(this.seatProgress + seatRate, 0, 1);

    const smooth = (x: number) => {
      const c = Math.max(0, Math.min(1, x));
      return c * c * (3 - 2 * c);
    };

    // Apply lower-body seated or standing posture
    const seatP = this.seatProgress;
    const leanForward = seatP > 0 && seatP < 1 ? Math.sin(seatP * Math.PI) * 0.24 : 0;
    const legEnv = smooth((seatP - 0.1) / 0.85);
    const hipEnv = smooth((seatP - 0.2) / 0.8);

    const hips = this.vrm.humanoid?.getNormalizedBoneNode(VRMHumanBoneName.Hips);
    if (hips && this.baseHipsY !== null) {
      const sitDrop = Math.min(0.18, this.baseHipsY * 0.24);
      hips.position.y = THREE.MathUtils.lerp(
        hips.position.y,
        this.baseHipsY - sitDrop * hipEnv,
        k,
      );
    }

    const isLookingAtTail =
      this.state === "idle" && this.activeFidget === "lookAtTail";

    if (seatP > 0.001) {
      this.setBoneRotation(VRMHumanBoneName.Hips, -0.14 * hipEnv, 0, 0, k);
      this.setBoneRotation(VRMHumanBoneName.LeftUpperLeg, -0.92 * legEnv, 0, 0.14 * legEnv, k);
      this.setBoneRotation(VRMHumanBoneName.RightUpperLeg, -0.92 * legEnv, 0, -0.14 * legEnv, k);
      const footSwing = seatP >= 0.99 ? Math.sin(t * 2.2) * 0.06 : 0;
      this.setBoneRotation(VRMHumanBoneName.LeftLowerLeg, 1.02 * legEnv + footSwing, 0, 0, k);
      this.setBoneRotation(VRMHumanBoneName.RightLowerLeg, 1.02 * legEnv - footSwing, 0, 0, k);
    } else if (!isLookingAtTail) {
      this.setBoneRotation(VRMHumanBoneName.Hips, 0, 0, 0, k);
      this.setBoneRotation(VRMHumanBoneName.LeftUpperLeg, 0, 0, 0, k);
      this.setBoneRotation(VRMHumanBoneName.RightUpperLeg, 0, 0, 0, k);
      this.setBoneRotation(VRMHumanBoneName.LeftLowerLeg, 0, 0, 0, k);
      this.setBoneRotation(VRMHumanBoneName.RightLowerLeg, 0, 0, 0, k);
    }

    const baseSpineX = 0.28 * hipEnv + leanForward;

    // Relax forearms and hands to neutral unless overridden by active fidget/state
    const isWorking = this.state === "working";
    const isThinking = this.state === "thinking";
    const isYawning = this.state === "idle" && this.activeFidget === "yawn";
    if (!isWorking && !isThinking && !isYawning) {
      this.setBoneRotation(VRMHumanBoneName.LeftLowerArm, 0, 0, 0, k);
      this.setBoneRotation(VRMHumanBoneName.RightLowerArm, 0, 0, 0, k);
    }
    if (!isThinking) {
      this.setBoneRotation(VRMHumanBoneName.RightHand, 0, 0, 0, k);
    }

    if (
      this.state !== "idle" ||
      (this.activeFidget !== "lookAround" &&
        this.activeFidget !== "lookAtTail" &&
        this.activeFidget !== "sway")
    ) {
      this.setBoneRotation(VRMHumanBoneName.Spine, baseSpineX, 0, 0, k);
    }

    switch (this.state) {
      case "idle":
        if (this.activeFidget === "stretch") {
          const p = Math.min(1, this.fidgetElapsed / FIDGET_DURATIONS.stretch);
          const env = Math.sin(p * Math.PI);
          this.setBoneRotation(VRMHumanBoneName.Chest, -0.1 * env, 0, 0, k);
          this.setBoneRotation(VRMHumanBoneName.Head, -0.18 * env, 0, 0, k);
          this.setBoneRotation(
            VRMHumanBoneName.LeftUpperArm,
            -0.25 * env,
            0,
            -1.15 + 1.55 * env,
            k,
          );
          this.setBoneRotation(
            VRMHumanBoneName.RightUpperArm,
            -0.25 * env,
            0,
            1.15 - 1.55 * env,
            k,
          );
        } else if (this.activeFidget === "yawn") {
          const p = Math.min(1, this.fidgetElapsed / FIDGET_DURATIONS.yawn);
          const env = Math.sin(p * Math.PI);
          this.setBoneRotation(VRMHumanBoneName.Head, -0.14 * env, 0.06 * env, 0.08 * env, k);
          this.setBoneRotation(VRMHumanBoneName.LeftUpperArm, 0.15 * hipEnv, -0.4 * hipEnv, -1.05, k);
          this.setBoneRotation(
            VRMHumanBoneName.RightUpperArm,
            -0.35 * env,
            0.6 * env,
            1.15 - 0.55 * env,
            k,
          );
          this.setBoneRotation(VRMHumanBoneName.RightLowerArm, -0.4 * env, 1.15 * env, 0, k);
          this.setBoneRotation(VRMHumanBoneName.LeftLowerArm, 0, 0, 0, k);
        } else if (this.activeFidget === "lookAround") {
          const p = Math.min(1, this.fidgetElapsed / FIDGET_DURATIONS.lookAround);
          const glance = Math.sin(p * Math.PI * 2);
          this.setBoneRotation(VRMHumanBoneName.Spine, baseSpineX, glance * 0.18, 0, k);
          this.setBoneRotation(VRMHumanBoneName.Head, 0.03, glance * 0.42, glance * 0.08, k);
          this.setBoneRotation(VRMHumanBoneName.LeftUpperArm, 0.15 * hipEnv, -0.4 * hipEnv, -1.05, k);
          this.setBoneRotation(VRMHumanBoneName.RightUpperArm, 0.15 * hipEnv, 0.4 * hipEnv, 1.05, k);
        } else if (this.activeFidget === "lookAtTail") {
          const p = Math.min(1, this.fidgetElapsed / FIDGET_DURATIONS.lookAtTail);
          const env = Math.sin(p * Math.PI);
          const d = this.fidgetDir;
          // Keep feet stationary on the ground while twisting & leaning the torso/head back to look at the tail
          this.setBoneRotation(VRMHumanBoneName.Hips, 0, 0, 0, k);
          this.setBoneRotation(VRMHumanBoneName.Spine, baseSpineX + 0.14 * env, 0.65 * env * d, -0.12 * env * d, k);
          this.setBoneRotation(VRMHumanBoneName.Chest, 0.1 * env, 0.45 * env * d, -0.06 * env * d, k);
          this.setBoneRotation(
            VRMHumanBoneName.Head,
            0.35 * env,
            0.65 * env * d,
            -0.14 * env * d,
            k,
          );
          this.setBoneRotation(VRMHumanBoneName.LeftUpperArm, 0, 0, -1.08, k);
          this.setBoneRotation(VRMHumanBoneName.RightUpperArm, 0, 0, 1.08, k);
        } else if (this.activeFidget === "sway") {
          const p = Math.min(1, this.fidgetElapsed / FIDGET_DURATIONS.sway);
          const sway = Math.sin(p * Math.PI * 3) * Math.sin(p * Math.PI);
          this.setBoneRotation(VRMHumanBoneName.Spine, baseSpineX, sway * 0.08, sway * 0.09, k);
          this.setBoneRotation(VRMHumanBoneName.Head, 0, sway * 0.12, -sway * 0.1, k);
          this.setBoneRotation(VRMHumanBoneName.LeftUpperArm, 0.15 * hipEnv, -0.4 * hipEnv, -1.05 + sway * 0.18, k);
          this.setBoneRotation(VRMHumanBoneName.RightUpperArm, 0.15 * hipEnv, 0.4 * hipEnv, 1.05 + sway * 0.18, k);
        } else {
          if (!worldGazeTarget) {
            this.setBoneRotation(
              VRMHumanBoneName.Head,
              Math.sin(t * 1.1) * 0.04,
              Math.sin(t * 0.6) * 0.1,
              0,
              k,
            );
          }
          this.setBoneRotation(
            VRMHumanBoneName.LeftUpperArm,
            0.15 * hipEnv,
            -0.4 * hipEnv,
            -1.15 + 0.17 * hipEnv - Math.sin(t * 1.8) * 0.04,
            k,
          );
          this.setBoneRotation(
            VRMHumanBoneName.RightUpperArm,
            0.15 * hipEnv,
            0.4 * hipEnv,
            1.15 - 0.17 * hipEnv + Math.sin(t * 1.8) * 0.04,
            k,
          );
        }
        break;

      case "thinking":
        this.setBoneRotation(
          VRMHumanBoneName.Head,
          -0.06,
          Math.sin(t * 0.9) * 0.1,
          0.14,
          k,
        );
        // Left arm folded gently across to support the pondering pose
        this.setBoneRotation(VRMHumanBoneName.LeftUpperArm, -0.1, -0.65, -0.9, k);
        this.setBoneRotation(VRMHumanBoneName.LeftLowerArm, -0.15, -1.05, 0, k);
        // Right arm raised and elbow bent so the hand rests tangent to the chin/cheek (🤔)
        this.setBoneRotation(VRMHumanBoneName.RightUpperArm, -0.45, 0.65, 0.72, k);
        this.setBoneRotation(VRMHumanBoneName.RightLowerArm, -0.55, 1.65, 0.2, k);
        this.setBoneRotation(VRMHumanBoneName.RightHand, -1.85, 0.45, 0.35, k);
        break;

      case "working":
        this.setBoneRotation(
          VRMHumanBoneName.Head,
          0.16,
          Math.sin(t * 3.5) * 0.08,
          0,
          k,
        );
        // Bring upper arms forward and slightly raised to clear clothing
        this.setBoneRotation(
          VRMHumanBoneName.LeftUpperArm,
          -0.2 + Math.sin(t * 12) * 0.06,
          -0.75,
          -0.7,
          k,
        );
        this.setBoneRotation(
          VRMHumanBoneName.RightUpperArm,
          -0.2 + Math.cos(t * 12) * 0.06,
          0.75,
          0.7,
          k,
        );
        // Bend elbows forward/inward with rapid alternating typing motion
        this.setBoneRotation(
          VRMHumanBoneName.LeftLowerArm,
          -0.35 + Math.sin(t * 16) * 0.14,
          -0.75,
          0,
          k,
        );
        this.setBoneRotation(
          VRMHumanBoneName.RightLowerArm,
          -0.35 + Math.cos(t * 16) * 0.14,
          0.75,
          0,
          k,
        );
        break;

      case "speaking":
        this.setBoneRotation(
          VRMHumanBoneName.Head,
          Math.sin(t * 5) * 0.06,
          Math.sin(t * 2) * 0.1,
          0,
          k,
        );
        this.setBoneRotation(
          VRMHumanBoneName.LeftUpperArm,
          -0.25,
          0,
          -0.95 - Math.sin(t * 4) * 0.12,
          k,
        );
        this.setBoneRotation(
          VRMHumanBoneName.RightUpperArm,
          -0.25,
          0,
          0.95 + Math.cos(t * 4) * 0.12,
          k,
        );
        break;

      case "asking":
        this.setBoneRotation(VRMHumanBoneName.Head, -0.05, 0, 0.22, k);
        this.setBoneRotation(VRMHumanBoneName.LeftUpperArm, 0, 0, -1.15, k);
        this.setBoneRotation(
          VRMHumanBoneName.RightUpperArm,
          -0.3,
          0,
          -0.45 - Math.sin(t * 4) * 0.1,
          k,
        );
        break;

      case "success":
        this.setBoneRotation(VRMHumanBoneName.Head, -0.1, 0, 0, k);
        this.setBoneRotation(VRMHumanBoneName.LeftUpperArm, 0, 0, 0.45, k);
        this.setBoneRotation(VRMHumanBoneName.RightUpperArm, 0, 0, -0.45, k);
        break;

      case "error":
        this.setBoneRotation(
          VRMHumanBoneName.Head,
          0.18,
          Math.sin(t * 14) * 0.12,
          0,
          k,
        );
        this.setBoneRotation(VRMHumanBoneName.LeftUpperArm, 0.2, 0, -1.1, k);
        this.setBoneRotation(VRMHumanBoneName.RightUpperArm, 0.2, 0, 1.1, k);
        break;
    }

    this.updateExpressions(delta);
    this.vrm.update(delta);

    // Apply seated skirt lift AFTER vrm.update() so springBoneManager doesn't pull the skirt back down through thighs
    if (legEnv > 0.001) {
      for (const sb of this.skirtBones) {
        const deltaQ = new THREE.Quaternion().setFromAxisAngle(
          sb.localAxis,
          sb.maxLift * legEnv,
        );
        const targetQ = sb.restQuat.clone().multiply(deltaQ);
        sb.bone.quaternion.slerp(targetQ, legEnv);
      }
      for (const cb of this.skirtChildBones) {
        cb.bone.quaternion.slerp(cb.restQuat, legEnv);
      }
    }
  }
}
