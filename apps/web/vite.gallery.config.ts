import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Development/test-only gallery build. The production `vite build` continues
// to use index.html and `dist/`; this entry emits `dist-gallery/` instead so
// the fixture cannot leak into the packaged application.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 4174,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    outDir: 'dist-gallery',
    assetsDir: 'assets',
    emptyOutDir: true,
    rollupOptions: {
      input: 'gallery.html',
    },
  },
});
