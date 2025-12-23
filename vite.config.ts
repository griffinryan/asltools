import { defineConfig } from 'vite';
import { resolve } from 'node:path';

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
  },
  build: {
    rollupOptions: {
      input: {
        landing: resolve(__dirname, 'index.html'),
        app: resolve(__dirname, 'app/index.html')
      }
    }
  }
});
