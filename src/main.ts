import { App } from './core/app';
import { resolveAuthState } from './core/auth';
import { LoadingController } from './core/loading-controller';

const root = document.documentElement;

async function boot() {
  const loader = new LoadingController({
    screen: document.getElementById('loadingScreen'),
    percentEl: document.getElementById('loadingPercent'),
    labelEl: document.getElementById('loadingLabel'),
    detailEl: document.getElementById('loadingDetail'),
    barFillEl: document.getElementById('loadingBarFill')
  });
  loader.definePhase('auth', 0.08, 'Verifying session');
  loader.definePhase('memory', 0.1, 'Syncing memory');
  loader.definePhase('object', 0.14, 'Booting vision models');
  loader.definePhase('tracker', 0.3, 'Requesting camera');
  loader.definePhase('avatar', 0.3, 'Loading avatar');
  loader.definePhase('ui', 0.08, 'Final checks');
  loader.start();
  loader.setDetail('Verifying session…');

  await nextPaint();
  const auth = await resolveAuthState();
  if (!auth) {
    loader.setDetail('Redirecting to sign-in…');
    window.location.href = '/';
    return;
  }
  loader.completePhase('auth', 'Session ready');
  const userBadge = document.getElementById('userBadge');
  if (userBadge) {
    userBadge.textContent = `User: ${auth.displayName}`;
  }

  const app = new App({ displayName: auth.displayName, auth, loading: loader });
  await app.initialize();
  loader.completePhase('ui', 'Interface ready');
  loader.finish();
  void import('./app-fireflies-three');

  const startBtn = document.getElementById('start');
  const stopBtn = document.getElementById('stop');

  startBtn?.addEventListener('click', () => app.start());
  stopBtn?.addEventListener('click', () => app.stop());

  // Expose for quick debugging
  (window as any).app = app;
}

boot().catch((err) => {
  console.error('Failed to boot app', err);
  root.style.setProperty('background', '#2d0f0f');
});

function nextPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
