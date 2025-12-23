import { App } from './core/app';
import { resolveAuthState } from './core/auth';

const root = document.documentElement;

async function boot() {
  const auth = await resolveAuthState();
  if (!auth) {
    window.location.href = '/';
    return;
  }
  const userBadge = document.getElementById('userBadge');
  if (userBadge) {
    userBadge.textContent = `User: ${auth.displayName}`;
  }

  const app = new App({ displayName: auth.displayName, auth });
  await app.initialize();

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
