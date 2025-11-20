export function ensureCrossOriginIsolation(): void {
  const supported = typeof SharedArrayBuffer !== 'undefined';
  const isolated = (globalThis as any).crossOriginIsolated === true;

  if (supported && isolated) {
    console.info('[COOP/COEP] crossOriginIsolated: true — SharedArrayBuffer enabled');
    return;
  }

  const coop = document.querySelector('meta[http-equiv="Cross-Origin-Opener-Policy"]');
  const coep = document.querySelector('meta[http-equiv="Cross-Origin-Embedder-Policy"]');

  console.warn('[COOP/COEP] SharedArrayBuffer unavailable or page not isolated.');
  console.warn('Add headers:', {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp'
  });

  if (!coop || !coep) {
    console.warn('Consider adding <meta> tags during local dev to mirror deployment headers.');
  }
}
