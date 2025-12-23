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
const authStatus = document.getElementById('authStatus');
const authPanels = document.querySelector('.auth-panels') as HTMLElement | null;
const authPanelWindow = document.querySelector('.auth-panel-window') as HTMLElement | null;
const authCard = document.querySelector('.auth-card') as HTMLElement | null;
const authUnlock = document.getElementById('authUnlock') as HTMLButtonElement | null;
const tabButtons = Array.from(document.querySelectorAll('[data-auth-tab]')) as HTMLButtonElement[];

const guestNameInput = document.getElementById('guestName') as HTMLInputElement | null;
const loginEmailInput = document.getElementById('loginEmail') as HTMLInputElement | null;
const loginPasswordInput = document.getElementById('loginPassword') as HTMLInputElement | null;
const registerNameInput = document.getElementById('registerName') as HTMLInputElement | null;
const registerEmailInput = document.getElementById('registerEmail') as HTMLInputElement | null;
const registerPasswordInput = document.getElementById('registerPassword') as HTMLInputElement | null;

const guestButton = document.getElementById('guestLogin') as HTMLButtonElement | null;
const loginButton = document.getElementById('loginSubmit') as HTMLButtonElement | null;
const registerButton = document.getElementById('registerSubmit') as HTMLButtonElement | null;

const PROFILE_KEY = 'rtv_profile';
const MODE_KEY = 'rtv_auth_mode';
const TOKEN_KEY = 'rtv_auth_token';
const USER_ID_KEY = 'rtv_user_id';
const SESSION_ID_KEY = 'rtv_session_id';

const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const setStatus = (message: string) => {
  if (authStatus) authStatus.textContent = message;
};

const getApiBase = (): string | null => {
  const base = (import.meta as any).env?.VITE_API_BASE_URL as string | undefined;
  if (!base) return null;
  return base.endsWith('/') ? base.slice(0, -1) : base;
};

const setTab = (tab: string) => {
  if (!authPanels) return;
  authPanels.dataset.tab = tab;
  tabButtons.forEach((btn) => {
    btn.dataset.active = btn.dataset.authTab === tab ? 'true' : 'false';
  });
  if (authPanelWindow) {
    const panels = Array.from(authPanels.querySelectorAll('.auth-panel')) as HTMLElement[];
    const index = tab === 'signin' ? 1 : tab === 'create' ? 2 : 0;
    const active = panels[index];
    if (active) {
      requestAnimationFrame(() => {
        authPanelWindow.style.height = `${active.offsetHeight}px`;
      });
    }
  }
};

const saveProfileName = (displayName: string) => {
  localStorage.setItem(PROFILE_KEY, JSON.stringify({ displayName }));
};

const initGuest = () => {
  const displayName = guestNameInput?.value.trim() || 'Guest Operator';
  const payload = {
    id: crypto.randomUUID(),
    displayName,
    createdAt: new Date().toISOString()
  };
  localStorage.setItem('rtv_guest', JSON.stringify(payload));
  localStorage.setItem(MODE_KEY, 'guest');
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_ID_KEY);
  localStorage.removeItem(SESSION_ID_KEY);
  saveProfileName(displayName);
  window.location.href = '/app/';
};

const saveSession = (data: { user?: { id?: string; display_name?: string }; session?: { id?: string; token?: string } }) => {
  if (data.user?.id) localStorage.setItem(USER_ID_KEY, data.user.id);
  if (data.session?.id) localStorage.setItem(SESSION_ID_KEY, data.session.id);
  if (data.session?.token) localStorage.setItem(TOKEN_KEY, data.session.token);
  if (data.user?.display_name) saveProfileName(data.user.display_name);
};

const loginUser = async () => {
  const apiBase = getApiBase();
  if (!apiBase) {
    setStatus('API base URL missing. Set VITE_API_BASE_URL.');
    return;
  }
  const email = loginEmailInput?.value.trim().toLowerCase();
  const password = loginPasswordInput?.value ?? '';
  if (!email || !password) {
    setStatus('Enter email and password.');
    return;
  }
  setStatus('Signing in...');
  const response = await fetch(`${apiBase}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  if (!response.ok) {
    setStatus('Sign in failed. Check credentials.');
    return;
  }
  const data = (await response.json()) as {
    user?: { id?: string; display_name?: string };
    session?: { id?: string; token?: string };
  };
  localStorage.setItem(MODE_KEY, 'user');
  saveSession(data);
  window.location.href = '/app/';
};

const registerUser = async () => {
  const apiBase = getApiBase();
  if (!apiBase) {
    setStatus('API base URL missing. Set VITE_API_BASE_URL.');
    return;
  }
  const displayName = registerNameInput?.value.trim();
  const email = registerEmailInput?.value.trim().toLowerCase();
  const password = registerPasswordInput?.value ?? '';
  if (!displayName || !email || password.length < 8) {
    setStatus('Enter name, email, and password (8+ chars).');
    return;
  }
  setStatus('Creating account...');
  const response = await fetch(`${apiBase}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName, email, password })
  });
  if (!response.ok) {
    setStatus('Account creation failed. Try another email.');
    return;
  }
  const data = (await response.json()) as {
    user?: { id?: string; display_name?: string };
    session?: { id?: string; token?: string };
  };
  localStorage.setItem(MODE_KEY, 'user');
  saveSession(data);
  window.location.href = '/app/';
};

if (guestButton) {
  guestButton.addEventListener('click', () => initGuest());
}
if (loginButton) {
  loginButton.addEventListener('click', () => {
    void loginUser();
  });
}
if (registerButton) {
  registerButton.addEventListener('click', () => {
    void registerUser();
  });
}

const unlockAuth = () => {
  if (!authCard) return;
  if (authCard.dataset.authState === 'unlocked') return;
  authCard.dataset.authState = 'unlocked';
  authUnlock?.setAttribute('aria-expanded', 'true');
  setStatus('');
  setTab('signin');
};

if (authUnlock) {
  authUnlock.addEventListener('click', () => {
    unlockAuth();
  });
  authUnlock.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    unlockAuth();
  });
}

tabButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const tab = button.dataset.authTab ?? 'guest';
    setStatus('');
    setTab(tab);
  });
});

setTab('signin');

if (!canvas) {
  throw new Error('Missing firefly canvas');
}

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
  if (!prefersReducedMotion) {
    points.rotation.y += 0.0006;
    points.rotation.x += 0.00025;
  }
  camera.lookAt(0, 0, 0);
  composer.render();
  requestAnimationFrame(animate);
};

animate();
