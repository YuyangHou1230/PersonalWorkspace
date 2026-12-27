import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    hmr: {
      port: 1421,
    },
    proxy: {
      '/api': {
        target: 'http://localhost:3180',
        changeOrigin: true,
      },
    },
    watch: {
      ignored: ['**/src-tauri/**', '**/server/data/**'],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@uiw') || id.includes('@codemirror') || id.includes('codemirror') || id.includes('@lezer')) {
            return 'editor';
          }
          if (id.includes('@zxcvbn-ts')) return 'zxcvbn';
          if (
            id.includes('react-markdown') ||
            id.includes('remark') ||
            id.includes('rehype') ||
            id.includes('micromark') ||
            id.includes('mdast') ||
            id.includes('unified') ||
            id.includes('hast') ||
            id.includes('unist')
          ) {
            return 'markdown';
          }
          return undefined;
        },
      },
    },
  },
});
