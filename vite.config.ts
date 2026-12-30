import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, './src/web'),
    },
  },
  build: {
    outDir: 'dist/ui',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/approve': 'http://127.0.0.1:8787',
      '/config': 'http://127.0.0.1:8787',
      '/files': 'http://127.0.0.1:8787',
      '/file': 'http://127.0.0.1:8787',
      '/project': 'http://127.0.0.1:8787',
      '/settings': 'http://127.0.0.1:8787',
      '/stop': 'http://127.0.0.1:8787',
      '/sessions': 'http://127.0.0.1:8787',
      '/shells': 'http://127.0.0.1:8787',
    },
  },
});
