import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('./apps/surface', import.meta.url)),
  plugins: [vue()],
  resolve: { alias: {
    '@homeview/protocol': fileURLToPath(new URL('./packages/protocol/index.ts', import.meta.url)),
  } },
  build: {
    outDir: '../../dist/public',
    emptyOutDir: true,
    target: 'chrome120',
  },
});
