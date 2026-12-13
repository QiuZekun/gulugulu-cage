import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react()],
  build: {
    // Target modern Chromium (Electron 45+) so esbuild preserves ES2021+ logical assignment (`||=`)
    // used inside `@xterm/xterm 6.0` & `@xterm/addon-webgl 0.19` enum IIFEs instead of lowering
    // `let r; (...)(r ||= {})` into broken strict-mode `(void 0 || (n = {}))` (`ReferenceError: n is not defined`).
    target: 'es2022',
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    sourcemap: true
  }
});
