import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const kit = fileURLToPath(new URL('../homeview-agent/packages/a2ui-kit', import.meta.url));

export default defineConfig({
  root: fileURLToPath(new URL('./apps/surface', import.meta.url)),
  plugins: [vue({ template: { compilerOptions: { isCustomElement: tag => tag === 'hv-a2ui-surface' } } })],
  resolve: {
    dedupe: ['@a2ui/web_core'],
    alias: {
      '@homeview/a2ui-kit/styles.css': kit + '/src/styles.css',
      '@homeview/a2ui-kit': kit + '/src/index.ts',
      '@homeview/protocol': root + 'packages/protocol/index.ts',
    },
  },
  server: { fs: { allow: [root, kit] } },
  build: {
    outDir: '../../dist/public',
    emptyOutDir: true,
    target: 'chrome120',
    rollupOptions: {
      output: { manualChunks: { 'a2ui-core': ['@a2ui/web_core'] } },
    },
  },
});
