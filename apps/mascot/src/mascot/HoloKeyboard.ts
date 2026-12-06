import * as THREE from "three";

interface KeyCap {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  baseY: number;
  glow: number;
}

/**
 * Procedural translucent holographic keyboard that floats in front of the
 * mascot during the "working" state and animates keystrokes.
 */
export class HoloKeyboard {
  public readonly group = new THREE.Group();

  private readonly deckMat: THREE.MeshBasicMaterial;
  private readonly edgeMat: THREE.LineBasicMaterial;
  private readonly keys: KeyCap[] = [];

  private active = false;
  private visibility = 0;
  private elapsed = 0;
  private nextKeyAt = 0;

  constructor() {
    this.group.visible = false;
    // Tilt gently up toward the mascot's face
    this.group.rotation.x = -0.22;

    // Translucent holographic deck
    const deckGeo = new THREE.BoxGeometry(0.44, 0.01, 0.16);
    this.deckMat = new THREE.MeshBasicMaterial({
      color: 0x0ea5e9,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const deck = new THREE.Mesh(deckGeo, this.deckMat);
    this.group.add(deck);

    // Crisp glowing wireframe border
    const edges = new THREE.EdgesGeometry(deckGeo);
    this.edgeMat = new THREE.LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0,
    });
    this.group.add(new THREE.LineSegments(edges, this.edgeMat));

    // Spacebar nearest the mascot (-Z)
    const spaceGeo = new THREE.BoxGeometry(0.18, 0.008, 0.024);
    const spaceMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const spaceMesh = new THREE.Mesh(spaceGeo, spaceMat);
    spaceMesh.position.set(0, 0.01, -0.052);
    this.group.add(spaceMesh);
    this.keys.push({ mesh: spaceMesh, mat: spaceMat, baseY: 0.01, glow: 0 });

    // 3 rows of tiny holographic keycaps extending away from the mascot (+Z)
    const rows = 3;
    const cols = 10;
    const keyGeo = new THREE.BoxGeometry(0.032, 0.008, 0.028);
    const startX = -((cols - 1) * 0.04) / 2;
    const startZ = -0.016;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const mat = new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(keyGeo, mat);
        const baseY = 0.01;
        mesh.position.set(startX + c * 0.04, baseY, startZ + r * 0.036);
        this.group.add(mesh);
        this.keys.push({ mesh, mat, baseY, glow: 0 });
      }
    }
  }

  public setActive(active: boolean) {
    this.active = active;
  }

  /**
   * Positions and scales the keyboard in front of the avatar's chest/hands.
   */
  public alignToAvatar(avatarRoot: THREE.Object3D) {
    avatarRoot.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(avatarRoot);
    if (box.isEmpty()) return;

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const scale = THREE.MathUtils.clamp(size.y / 1.4, 0.55, 1.35);

    this.group.scale.setScalar(scale);
    this.group.position.set(
      center.x,
      center.y - size.y * 0.02,
      center.z + size.z * 0.45 + 0.24 * scale,
    );
  }

  public update(delta: number) {
    this.elapsed += delta;
    const target = this.active ? 1 : 0;
    this.visibility = THREE.MathUtils.lerp(
      this.visibility,
      target,
      Math.min(1, delta * 9),
    );

    if (this.visibility < 0.01) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;

    // Gentle holographic hover
    this.group.position.y += Math.sin(this.elapsed * 3.2) * 0.0003;

    this.deckMat.opacity = 0.22 * this.visibility;
    this.edgeMat.opacity = 0.85 * this.visibility;

    // Trigger random keystroke pulses while active
    if (this.active && this.elapsed >= this.nextKeyAt) {
      this.nextKeyAt = this.elapsed + 0.055 + Math.random() * 0.06;
      const idx = Math.floor(Math.random() * this.keys.length);
      this.keys[idx].glow = 1;
    }

    for (const k of this.keys) {
      k.glow = Math.max(0, k.glow - delta * 6.5);
      k.mat.opacity = (0.32 + k.glow * 0.65) * this.visibility;
      k.mat.color.setHex(k.glow > 0.35 ? 0xe0f2fe : 0x38bdf8);
      k.mesh.position.y = k.baseY - k.glow * 0.004;
    }
  }
}
