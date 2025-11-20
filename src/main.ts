import { App } from './core/app';

const root = document.documentElement;

async function boot() {
  const app = new App();
  await app.initialize();

  const startBtn = document.getElementById('start');
  const stopBtn = document.getElementById('stop');

  startBtn?.addEventListener('click', () => app.start());
  stopBtn?.addEventListener('click', () => app.stop());

  // Expose for quick debugging
  (window as any).aslApp = app;
}

boot().catch((err) => {
  console.error('Failed to boot app', err);
  root.style.setProperty('background', '#2d0f0f');
});
