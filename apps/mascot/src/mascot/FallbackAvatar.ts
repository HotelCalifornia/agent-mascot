import * as THREE from "three";
import type { MascotState } from "@agent-mascot/protocol";

const STATE_COLORS: Record<MascotState, number> = {
  idle: 0x38bdf8,
  thinking: 0x818cf8,
  working: 0xfbbf24,
  speaking: 0x34d399,
  asking: 0xf472b6,
  success: 0x4ade80,
  error: 0xf87171,
};

/**
 * Procedural 3D companion shown when no .vrm file is loaded yet.
 */
export class FallbackAvatar {
  public readonly group = new THREE.Group();
  private readonly headGroup = new THREE.Group();
  private readonly bodyMesh: THREE.Mesh;
  private readonly leftArm: THREE.Mesh;
  private readonly rightArm: THREE.Mesh;
  private readonly visorMat: THREE.MeshStandardMaterial;
  private readonly antennaTipMat: THREE.MeshStandardMaterial;
  private state: MascotState = "idle";
  private elapsed = 0;

  constructor() {
    const shellMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.35,
      metalness: 0.2,
    });
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.6,
      metalness: 0.3,
    });
    this.visorMat = new THREE.MeshStandardMaterial({
      color: STATE_COLORS.idle,
      emissive: STATE_COLORS.idle,
      emissiveIntensity: 0.9,
      roughness: 0.2,
    });
    this.antennaTipMat = new THREE.MeshStandardMaterial({
      color: STATE_COLORS.idle,
      emissive: STATE_COLORS.idle,
      emissiveIntensity: 1.1,
    });

    // Body
    this.bodyMesh = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.24, 0.28, 8, 16),
      shellMat,
    );
    this.bodyMesh.position.y = 0.72;
    this.group.add(this.bodyMesh);

    // Arms
    const armGeo = new THREE.CapsuleGeometry(0.065, 0.18, 6, 12);
    this.leftArm = new THREE.Mesh(armGeo, darkMat);
    this.leftArm.position.set(-0.34, 0.76, 0);
    this.group.add(this.leftArm);

    this.rightArm = new THREE.Mesh(armGeo, darkMat);
    this.rightArm.position.set(0.34, 0.76, 0);
    this.group.add(this.rightArm);

    // Head
    this.headGroup.position.set(0, 1.24, 0);
    const headMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.44, 0.34, 0.34),
      shellMat,
    );
    this.headGroup.add(headMesh);

    const visorFace = new THREE.Mesh(
      new THREE.PlaneGeometry(0.34, 0.2),
      darkMat,
    );
    visorFace.position.set(0, 0, 0.172);
    this.headGroup.add(visorFace);

    // Eyes
    const eyeGeo = new THREE.CapsuleGeometry(0.025, 0.04, 4, 8);
    const leftEye = new THREE.Mesh(eyeGeo, this.visorMat);
    leftEye.position.set(-0.08, 0.01, 0.178);
    const rightEye = new THREE.Mesh(eyeGeo, this.visorMat);
    rightEye.position.set(0.08, 0.01, 0.178);
    this.headGroup.add(leftEye, rightEye);

    // Antenna
    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.015, 0.015, 0.14, 8),
      darkMat,
    );
    stem.position.set(0, 0.24, 0);
    const tip = new THREE.Mesh(
      new THREE.SphereGeometry(0.04, 12, 12),
      this.antennaTipMat,
    );
    tip.position.set(0, 0.32, 0);
    this.headGroup.add(stem, tip);

    this.group.add(this.headGroup);
  }

  public setState(state: MascotState) {
    this.state = state;
    const color = STATE_COLORS[state];
    this.visorMat.color.setHex(color);
    this.visorMat.emissive.setHex(color);
    this.antennaTipMat.color.setHex(color);
    this.antennaTipMat.emissive.setHex(color);
  }

  public update(delta: number, gazeTarget?: THREE.Vector3 | null) {
    this.elapsed += delta;
    const t = this.elapsed;

    // Gentle hover
    this.group.position.y = Math.sin(t * 2.2) * 0.04;

    switch (this.state) {
      case "idle":
        if (gazeTarget) {
          const headPos = new THREE.Vector3();
          this.headGroup.getWorldPosition(headPos);
          const dir = new THREE.Vector3().subVectors(gazeTarget, headPos).normalize();
          const targetYaw = THREE.MathUtils.clamp(Math.atan2(dir.x, dir.z), -0.35, 0.35);
          const targetPitch = THREE.MathUtils.clamp(-Math.asin(dir.y), -0.2, 0.2);
          this.headGroup.rotation.y = THREE.MathUtils.lerp(
            this.headGroup.rotation.y,
            targetYaw,
            delta * 6,
          );
          this.headGroup.rotation.x = THREE.MathUtils.lerp(
            this.headGroup.rotation.x,
            targetPitch,
            delta * 6,
          );
        } else {
          this.headGroup.rotation.set(
            Math.sin(t * 1.1) * 0.05,
            Math.sin(t * 0.7) * 0.12,
            0,
          );
        }
        this.leftArm.rotation.z = 0.18 + Math.sin(t * 2) * 0.05;
        this.rightArm.rotation.z = -0.18 - Math.sin(t * 2) * 0.05;
        break;

      case "thinking":
        this.headGroup.rotation.set(-0.1, Math.sin(t * 1.5) * 0.2, 0.14);
        this.leftArm.rotation.z = 0.2;
        this.rightArm.rotation.z = -1.1 + Math.sin(t * 3) * 0.08;
        break;

      case "working":
        this.headGroup.rotation.set(0.15, Math.sin(t * 5) * 0.1, 0);
        this.leftArm.rotation.z = 0.6 + Math.sin(t * 10) * 0.25;
        this.rightArm.rotation.z = -0.6 - Math.cos(t * 10) * 0.25;
        break;

      case "speaking":
        this.headGroup.rotation.set(
          Math.sin(t * 6) * 0.08,
          Math.sin(t * 2.5) * 0.1,
          0,
        );
        this.leftArm.rotation.z = 0.35 + Math.sin(t * 5) * 0.18;
        this.rightArm.rotation.z = -0.35 - Math.sin(t * 5) * 0.18;
        break;

      case "asking":
        this.headGroup.rotation.set(-0.08, 0, 0.24);
        this.leftArm.rotation.z = 0.2;
        this.rightArm.rotation.z = -2.2 + Math.sin(t * 4) * 0.15;
        break;

      case "success":
        this.group.position.y = Math.abs(Math.sin(t * 6)) * 0.14;
        this.headGroup.rotation.set(-0.1, 0, 0);
        this.leftArm.rotation.z = 2.4;
        this.rightArm.rotation.z = -2.4;
        break;

      case "error":
        this.headGroup.rotation.set(0.2, Math.sin(t * 16) * 0.14, 0);
        this.leftArm.rotation.z = 0.4;
        this.rightArm.rotation.z = -0.4;
        break;
    }
  }
}
