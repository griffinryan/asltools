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

const canvas = document.getElementById('fireflyCanvas') as HTMLCanvasElement | null;
const guestButton = document.getElementById('guestLogin') as HTMLButtonElement | null;
const authStatus = document.getElementById('authStatus');
const displayNameInput = document.getElementById('displayName') as HTMLInputElement | null;

const setStatus = (message: string) => {
  if (authStatus) authStatus.textContent = message;
};

const getGuestName = () => {
  const value = displayNameInput?.value.trim();
  return value && value.length > 0 ? value : 'Guest Operator';
};

const initGuest = () => {
  const guestId = crypto.randomUUID();
  const payload = {
    id: guestId,
    displayName: getGuestName(),
    createdAt: new Date().toISOString()
  };
  localStorage.setItem('rtv_guest', JSON.stringify(payload));
  localStorage.setItem('rtv_auth_mode', 'guest');
  window.location.href = '/app/';
};

const initOAuth = (provider: string) => {
  setStatus(`OAuth for ${provider} is not wired yet. Continuing as guest for now.`);
  localStorage.setItem('rtv_auth_mode', `oauth:${provider}`);
  initGuest();
};

if (guestButton) {
  guestButton.addEventListener('click', () => initGuest());
}

document.querySelectorAll('[data-provider]').forEach((button) => {
  button.addEventListener('click', () => {
    const provider = (button as HTMLElement).dataset.provider ?? 'provider';
    initOAuth(provider);
  });
});

if (!canvas) {
  throw new Error('Missing firefly canvas');
}

const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const scene = new Scene();
const camera = new PerspectiveCamera(50, 1, 0.1, 40);
const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(scene, camera);
const bloomPass = new UnrealBloomPass(new Vector2(1, 1), 0.7, 0.6, 0.85);

composer.addPass(renderPass);
composer.addPass(bloomPass);

const fireflyCount = 360;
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
  opacity: 0.6,
  blending: AdditiveBlending,
  depthWrite: false
});

const points = new Points(geometry, material);
scene.add(points);

camera.position.set(0, 0, 8.5);

const pointer = new Vector2(0, 0);
window.addEventListener('pointermove', (event) => {
  pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
  pointer.y = -(event.clientY / window.innerHeight) * 2 + 1;
});

const resize = () => {
  const { innerWidth, innerHeight } = window;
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
  const parallax = prefersReducedMotion ? 0 : 0.2;
  camera.position.x = pointer.x * parallax;
  camera.position.y = pointer.y * parallax * 0.6;
  camera.lookAt(0, 0, 0);
  composer.render();
  requestAnimationFrame(animate);
};

animate();
