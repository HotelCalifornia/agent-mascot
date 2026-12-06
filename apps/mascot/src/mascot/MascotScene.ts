import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { MascotState } from "@agent-mascot/protocol";
import { FallbackAvatar } from "./FallbackAvatar";
import { HoloKeyboard } from "./HoloKeyboard";
import { HoloStool } from "./HoloStool";
import { VrmController } from "./VrmController";
import { subscribeCursorPosition } from "../bridge/eventClient";

export class MascotScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly clock = new THREE.Clock();

  private fallback: FallbackAvatar | null = null;
  private vrmController: VrmController | null = null;
  private readonly holoKeyboard = new HoloKeyboard();
  private readonly holoStool = new HoloStool();
  private currentState: MascotState = "idle";
  private rafId = 0;
  private mouseNdc = new THREE.Vector2(0, 0);
  private hasPointer = false;
  private lastPointerAt = 0;
  private unlistenCursor: (() => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.camera = new THREE.PerspectiveCamera(
      32,
      window.innerWidth / window.innerHeight,
      0.1,
      20,
    );
    this.camera.position.set(0, 1.25, 2.25);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 1.05, 0);
    this.controls.enablePan = false;
    this.controls.minDistance = 1.1;
    this.controls.maxDistance = 4.5;
    this.controls.update();

    // Lighting
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
    keyLight.position.set(1.5, 2.5, 2.0);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.8);
    rimLight.position.set(-1.5, 1.8, -1.8);
    this.scene.add(rimLight);

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.7));

    // Start with the procedural fallback mascot
    this.fallback = new FallbackAvatar();
    this.scene.add(this.fallback.group);
    this.scene.add(this.holoKeyboard.group);
    this.scene.add(this.holoStool.group);
    this.frameObject(this.fallback.group);
    this.holoKeyboard.alignToAvatar(this.fallback.group);

    window.addEventListener("resize", this.onResize);
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerleave", this.onPointerLeave);
    window.addEventListener("blur", this.onPointerLeave);

    void subscribeCursorPosition((pos) => {
      // Global cursor coordinates relative to window center
      this.mouseNdc.x = THREE.MathUtils.clamp(pos.x, -4.5, 4.5);
      this.mouseNdc.y = THREE.MathUtils.clamp(pos.y, -3.5, 3.5);
      this.hasPointer = true;
      this.lastPointerAt = performance.now();
    }).then((unlisten) => {
      this.unlistenCursor = unlisten;
    });

    this.startLoop();

    // Attempt to autoload /models/mascot.vrm if present
    void this.tryAutoloadDefaultVrm();
  }

  private async tryAutoloadDefaultVrm() {
    const params = new URLSearchParams(window.location.search);
    const modelUrl = params.get("model") || "/models/mzem-claude.vrm";
    try {
      const res = await fetch(modelUrl, { method: "HEAD" });
      if (res.ok) {
        await this.loadVrmFromUrl(modelUrl);
      }
    } catch {
      // No default VRM present; keep fallback avatar.
    }
  }

  public async loadVrmFromBuffer(buffer: ArrayBuffer) {
    const controller = await VrmController.loadFromBuffer(buffer);
    this.mountVrm(controller);
  }

  public async loadVrmFromUrl(url: string) {
    const controller = await VrmController.load(url);
    this.mountVrm(controller);
  }

  private mountVrm(controller: VrmController) {
    if (this.fallback) {
      this.scene.remove(this.fallback.group);
      this.fallback = null;
    }
    if (this.vrmController) {
      this.scene.remove(this.vrmController.vrm.scene);
    }

    this.vrmController = controller;
    this.vrmController.setState(this.currentState);
    this.scene.add(this.vrmController.vrm.scene);
    this.frameObject(this.vrmController.vrm.scene);
    this.holoKeyboard.alignToAvatar(this.vrmController.vrm.scene);
  }

  private frameObject(object: THREE.Object3D) {
    object.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(object);
    if (box.isEmpty()) return;

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const distY = (size.y * 1.18) / (2 * Math.tan(vFov / 2));
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);
    const distX = (size.x * 1.18) / (2 * Math.tan(hFov / 2));
    const dist = Math.max(distY, distX, 1.2);

    this.controls.target.copy(center);
    this.camera.position.set(center.x, center.y + size.y * 0.04, center.z + dist);
    this.controls.maxDistance = Math.max(4.5, dist * 2.5);
    this.controls.update();
  }

  public setState(state: MascotState) {
    this.currentState = state;
    this.fallback?.setState(state);
    this.vrmController?.setState(state);
    this.holoKeyboard.setActive(state === "working");
  }

  public triggerFidget(
    fidget: "stretch" | "yawn" | "lookAround" | "lookAtTail" | "sway" | "sit",
  ) {
    this.currentState = "idle";
    this.holoKeyboard.setActive(false);
    this.vrmController?.triggerFidget(fidget);
  }

  private onPointerMove = (e: PointerEvent) => {
    this.mouseNdc.x = (e.clientX / window.innerWidth) * 2 - 1;
    this.mouseNdc.y = -(e.clientY / window.innerHeight) * 2 + 1;
    this.hasPointer = true;
    this.lastPointerAt = performance.now();
  };

  private onPointerLeave = () => {
    // Keep global pointer tracking active; only clear if no global pointer updates
  };

  private onResize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  };

  private startLoop() {
    const tick = () => {
      this.rafId = requestAnimationFrame(tick);
      const delta = Math.min(this.clock.getDelta(), 0.1);

      // Relax back forward after 4s without pointer movement
      if (this.hasPointer && performance.now() - this.lastPointerAt > 4000) {
        this.hasPointer = false;
      }

      let gazeTarget: THREE.Vector3 | null = null;
      if (this.hasPointer) {
        const cursor3D = new THREE.Vector3(this.mouseNdc.x, this.mouseNdc.y, 0.5);
        cursor3D.unproject(this.camera);
        const rayDir = cursor3D.sub(this.camera.position).normalize();
        const distToOrigin = this.camera.position.length();
        gazeTarget = this.camera.position.clone().add(rayDir.multiplyScalar(distToOrigin * 0.85));
      }

      this.fallback?.update(delta, gazeTarget);
      this.vrmController?.update(delta, gazeTarget);
      if (this.currentState === "working" && this.vrmController) {
        const handAnchor = new THREE.Vector3();
        if (this.vrmController.getHandsAnchorPosition(handAnchor)) {
          this.holoKeyboard.group.position.lerp(handAnchor, Math.min(1, delta * 10));
        }
      }
      this.holoKeyboard.update(delta);

      if (this.vrmController) {
        const stoolAnchor = new THREE.Vector3();
        const stoolInfo = this.vrmController.getStoolAnchor(stoolAnchor);
        this.holoStool.setActive(stoolInfo.active);
        if (stoolInfo.active) {
          this.holoStool.group.position.lerp(stoolAnchor, Math.min(1, delta * 10));
        }
        this.holoStool.update(delta, stoolInfo.seatHeight);
      } else {
        this.holoStool.setActive(false);
        this.holoStool.update(delta);
      }
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    tick();
  }

  public dispose() {
    cancelAnimationFrame(this.rafId);
    this.unlistenCursor?.();
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerleave", this.onPointerLeave);
    window.removeEventListener("blur", this.onPointerLeave);
    this.controls.dispose();
    this.renderer.dispose();
  }
}
