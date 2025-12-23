import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  PerspectiveCamera,
  Points,
  PointsMaterial,
  Scene,
  Vector2,
  WebGLRenderer
} from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

const canvas = document.getElementById('appFireflyCanvas') as HTMLCanvasElement | null;
if (!canvas) {
  throw new Error('Missing app firefly canvas');
}

const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const MAX_DPR = 1.5;

const scene = new Scene();
const camera = new PerspectiveCamera(50, 1, 0.1, 40);
const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
renderer.setPixelRatio(Math.min(MAX_DPR, window.devicePixelRatio || 1));
const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(scene, camera);
const bloomPass = new UnrealBloomPass(new Vector2(1, 1), 0.6, 0.6, 0.85);

composer.addPass(renderPass);
composer.addPass(bloomPass);

const fireflyCount = prefersReducedMotion ? 140 : 220;
const bounds = {
  x: 10,
  y: 6,
  z: 8
};

const positions = new Float32Array(fireflyCount * 3);
const velocities = new Float32Array(fireflyCount * 3);

for (let i = 0; i < fireflyCount; i += 1) {
  const base = i * 3;
  positions[base] = (Math.random() - 0.5) * bounds.x;
  positions[base + 1] = (Math.random() - 0.5) * bounds.y;
  positions[base + 2] = (Math.random() - 0.5) * bounds.z;

  velocities[base] = (Math.random() - 0.5) * 0.006;
  velocities[base + 1] = (Math.random() - 0.5) * 0.006;
  velocities[base + 2] = (Math.random() - 0.5) * 0.004;
}

const geometry = new BufferGeometry();
geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));

const material = new PointsMaterial({
  size: 0.09,
  color: new Color(0x9ad7ff),
  transparent: true,
  opacity: 0.55,
  blending: AdditiveBlending,
  depthWrite: false
});

const points = new Points(geometry, material);
scene.add(points);

camera.position.set(0, 0, 8.5);

const resize = () => {
  const { innerWidth, innerHeight } = window;
  const pixelRatio = Math.min(MAX_DPR, window.devicePixelRatio || 1);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
};

window.addEventListener('resize', resize);
resize();

const updateFireflies = () => {
  const speed = prefersReducedMotion ? 0.25 : 1;
  for (let i = 0; i < fireflyCount; i += 1) {
    const base = i * 3;
    positions[base] += velocities[base] * speed;
    positions[base + 1] += velocities[base + 1] * speed;
    positions[base + 2] += velocities[base + 2] * speed;

    if (positions[base] > bounds.x / 2) positions[base] = -bounds.x / 2;
    if (positions[base] < -bounds.x / 2) positions[base] = bounds.x / 2;
    if (positions[base + 1] > bounds.y / 2) positions[base + 1] = -bounds.y / 2;
    if (positions[base + 1] < -bounds.y / 2) positions[base + 1] = bounds.y / 2;
    if (positions[base + 2] > bounds.z / 2) positions[base + 2] = -bounds.z / 2;
    if (positions[base + 2] < -bounds.z / 2) positions[base + 2] = bounds.z / 2;
  }
  geometry.attributes.position.needsUpdate = true;
};

const animate = () => {
  updateFireflies();
  if (!prefersReducedMotion) {
    points.rotation.y += 0.0006;
    points.rotation.x += 0.00025;
  }
  camera.lookAt(0, 0, 0);
  composer.render();
  requestAnimationFrame(animate);
};

animate();
