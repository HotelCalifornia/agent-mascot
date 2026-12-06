import * as THREE from "three";

/**
 * Procedural translucent holographic stool that fades in beneath the mascot
 * during the idle "sit" posture and scales to the active model's hip height.
 */
export class HoloStool {
  public readonly group = new THREE.Group();

  private readonly seatMesh: THREE.Mesh;
  private readonly seatEdges: THREE.LineSegments;
  private readonly stemMesh: THREE.Mesh;
  private readonly footRingMesh: THREE.Mesh;
  private readonly baseMesh: THREE.Mesh;
  private readonly baseEdges: THREE.LineSegments;

  private readonly fillMats: THREE.MeshBasicMaterial[] = [];
  private readonly lineMats: THREE.LineBasicMaterial[] = [];

  private active = false;
  private visibility = 0;
  private elapsed = 0;

  constructor() {
    this.group.visible = false;

    const makeFill = () => {
      const m = new THREE.MeshBasicMaterial({
        color: 0x0ea5e9,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      this.fillMats.push(m);
      return m;
    };

    const makeLine = () => {
      const m = new THREE.LineBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0,
      });
      this.lineMats.push(m);
      return m;
    };

    // Round holographic seat cushion (unit height centered at local y = 0)
    const seatGeo = new THREE.CylinderGeometry(0.16, 0.15, 0.032, 24);
    this.seatMesh = new THREE.Mesh(seatGeo, makeFill());
    this.group.add(this.seatMesh);

    this.seatEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(seatGeo),
      makeLine(),
    );
    this.group.add(this.seatEdges);

    // Central pedestal stem (unit height = 1, scaled dynamically to seatHeight)
    const stemGeo = new THREE.CylinderGeometry(0.022, 0.028, 1, 14);
    this.stemMesh = new THREE.Mesh(stemGeo, makeFill());
    this.group.add(this.stemMesh);

    // Footrest ring
    const ringGeo = new THREE.TorusGeometry(0.11, 0.008, 10, 24);
    ringGeo.rotateX(Math.PI / 2);
    this.footRingMesh = new THREE.Mesh(ringGeo, makeFill());
    this.group.add(this.footRingMesh);

    // Circular base plate on the ground (y = 0)
    const baseGeo = new THREE.CylinderGeometry(0.14, 0.155, 0.014, 24);
    this.baseMesh = new THREE.Mesh(baseGeo, makeFill());
    this.baseMesh.position.y = 0.007;
    this.group.add(this.baseMesh);

    this.baseEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(baseGeo),
      makeLine(),
    );
    this.baseEdges.position.y = 0.007;
    this.group.add(this.baseEdges);
  }

  public setActive(active: boolean) {
    this.active = active;
  }

  public update(delta: number, seatHeight = 0.28) {
    const rate = this.active ? delta * 4.5 : -delta * 5.0;
    this.visibility = Math.max(0, Math.min(1, this.visibility + rate));

    if (this.visibility <= 0.001) {
      this.group.visible = false;
      return;
    }

    this.group.visible = true;
    this.elapsed += delta;

    const clampedH = Math.max(0.12, seatHeight);
    this.seatMesh.position.y = clampedH;
    this.seatEdges.position.y = clampedH;

    const stemH = Math.max(0.05, clampedH - 0.02);
    this.stemMesh.scale.set(1, stemH, 1);
    this.stemMesh.position.y = 0.014 + stemH / 2;

    this.footRingMesh.position.y = clampedH * 0.42;

    const pulse = 0.9 + Math.sin(this.elapsed * 3.0) * 0.1;
    const fillOpacity = 0.24 * this.visibility * pulse;
    const lineOpacity = 0.72 * this.visibility * pulse;

    for (const m of this.fillMats) {
      m.opacity = fillOpacity;
    }
    for (const m of this.lineMats) {
      m.opacity = lineOpacity;
    }
  }
}
