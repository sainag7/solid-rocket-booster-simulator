import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Relative asset URLs let the same build run at a site root or under a project
  // subpath such as https://<user>.github.io/<repo>/.
  base: './',
  build: { outDir: 'dist/client', emptyOutDir: true },
  server: { host: '127.0.0.1' },
});
