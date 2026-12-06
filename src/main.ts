import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRM, VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { AgentState, subscribeAgentEvents } from "./events";

const wrap = document.getElementById("canvas-wrap")!;
const statusPill = document.getElementById("status-pill")!;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(
  30,
  wrap.clientWidth / wrap.clientHeight,
  0.1,
  20,
);
camera.position.set(0, 1.35, 2.6);

const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
renderer.setSize(wrap.clientWidth, wrap.clientHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0x000000, 0);
wrap.appendChild(renderer.domElement);

const keyLight = new THREE.DirectionalLight(0xffffff, 2.0);
keyLight.position.set(1.2, 2.0, 2.0);
scene.add(keyLight);

const fillLight = new THREE.AmbientLight(0xdbeafe, 1.1);
scene.add(fillLight);

let currentVrm: VRM | null = null;
let fallbackMesh: THREE.Mesh | null = null;
let currentState: AgentState = "idle";
let stateChangedAt = performance.now();

const stateColors: Record<AgentState, number> = {
  idle: 0x38bdf8,
  thinking: 0xa78bfa,
  working: 0x34d399,
  done: 0xfacc15,
  error: 0xf87171,
};

function createFallbackOrb() {
  const geo = new THREE.IcosahedronGeometry(0.45, 2);
  const mat = new THREE.MeshStandardMaterial({
    color: stateColors.idle,
    roughness: 0.25,
    metalness: 0.35,
  });
  fallbackMesh = new THREE.Mesh(geo, mat);
  fallbackMesh.position.set(0, 1.25, 0);
  scene.add(fallbackMesh);
}

const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));

loader.load(
  "/models/mascot.vrm",
  (gltf) => {
    const vrm = gltf.userData.vrm as VRM;
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.combineSkeletons(gltf.scene);
    vrm.scene.rotation.y = Math.PI;
    scene.add(vrm.scene);
    currentVrm = vrm;
  },
  undefined,
  () => {
    statusPill.textContent = "drop mascot.vrm in public/models/";
    createFallbackOrb();
  },
);

subscribeAgentEvents(({ state, detail }) => {
  currentState = state;
  stateChangedAt = performance.now();
  statusPill.textContent = detail ? `${state}: ${detail}` : state;
  if (fallbackMesh) {
    (fallbackMesh.material as THREE.MeshStandardMaterial).color.setHex(
      stateColors[state],
    );
  }
});

window.addEventListener("resize", () => {
  camera.aspect = wrap.clientWidth / wrap.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(wrap.clientWidth, wrap.clientHeight);
});

const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);
  const delta = clock.getDelta();
  const t = clock.elapsedTime;

  if (currentVrm) {
    const head = currentVrm.humanoid?.getNormalizedBoneNode("head");
    const spine = currentVrm.humanoid?.getNormalizedBoneNode("spine");

    if (spine) {
      // Gentle idle breathing
      spine.rotation.x = Math.sin(t * 1.6) * 0.025;
    }

    if (head) {
      if (currentState === "thinking") {
        head.rotation.z = 0.14 + Math.sin(t * 2.0) * 0.03;
        head.rotation.y = Math.sin(t * 1.1) * 0.1;
      } else if (currentState === "working") {
        head.rotation.x = 0.08 + Math.sin(t * 6.0) * 0.04;
        head.rotation.z = 0;
      } else if (currentState === "error") {
        head.rotation.y = Math.sin(t * 16.0) * 0.12;
      } else {
        head.rotation.z = Math.sin(t * 0.9) * 0.03;
        head.rotation.y = Math.sin(t * 0.5) * 0.06;
        head.rotation.x = 0;
      }
    }

    // Periodic blink + state expressions
    const blinkCycle = t % 4.2;
    const blink = blinkCycle > 4.05 ? Math.sin(((blinkCycle - 4.05) / 0.15) * Math.PI) : 0;
    currentVrm.expressionManager?.setValue("blink", blink);

    const sinceChange = (performance.now() - stateChangedAt) / 1000;
    currentVrm.expressionManager?.setValue(
      "happy",
      currentState === "done" && sinceChange < 3 ? 0.8 : 0,
    );

    currentVrm.update(delta);
  }

  if (fallbackMesh) {
    const speed = currentState === "working" ? 2.5 : currentState === "thinking" ? 1.4 : 0.6;
    fallbackMesh.rotation.y += delta * speed;
    fallbackMesh.position.y = 1.25 + Math.sin(t * 2.0) * 0.05;
  }

  renderer.render(scene, camera);
}

animate();
