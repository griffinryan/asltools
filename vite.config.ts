import { defineConfig } from 'vite';

const coopCoepHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp'
};

export default defineConfig({
  server: {
    port: 5173,
    headers: coopCoepHeaders
  },
  preview: {
    headers: coopCoepHeaders
  }
});
