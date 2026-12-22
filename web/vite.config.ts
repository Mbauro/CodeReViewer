import { defineConfig } from 'vite';
import path from 'node:path';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: __dirname,
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 4000,
    // index.html = the UI the CLI serves; desktop.html = the window of the desktop app, which frames it next to the terminals
    rollupOptions: { input: { index: path.resolve(__dirname, 'index.html'), desktop: path.resolve(__dirname, 'desktop.html') } },
  },
  server: { proxy: { '/api': 'http://127.0.0.1:4870' } },
});
