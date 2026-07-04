import { defineConfig } from 'vite';
import { realtimeTokenPlugin } from './vite-plugin-realtime-token';

const coopCoepHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp'
};

export default defineConfig({
  plugins: [realtimeTokenPlugin()],
  server: {
    port: 5173,
    headers: coopCoepHeaders
  },
  preview: {
    headers: coopCoepHeaders
  }
});
