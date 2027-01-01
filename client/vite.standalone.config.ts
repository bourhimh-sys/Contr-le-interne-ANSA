// Compilation de la version HTML autonome : un seul fichier contenant l'interface, l'API et le moteur PostgreSQL (PGlite).
import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import path from 'node:path';

const r = (p: string) => path.resolve(__dirname, p);
const S = r('src/standalone/shims');

// Les modules WebAssembly de PGlite sont fournis à partir des ressources embarquées :
// on neutralise ses références d'URL pour éviter leur duplication non compressée.
const stripPgliteAssets = (): Plugin => ({
  name: 'strip-pglite-assets',
  enforce: 'pre',
  transform(code, id) {
    if (!id.includes('@electric-sql/pglite')) return null;
    return code.replace(/new URL\(\s*["'](?:\.\/)?(pglite\.wasm|pglite\.data|initdb\.wasm)["']\s*,\s*import\.meta\.url\s*\)/g, 'new URL("about:blank")');
  },
});

export default defineConfig({
  plugins: [stripPgliteAssets(), react(), viteSingleFile({ removeViteModuleLoader: true })],
  resolve: {
    alias: [
      { find: /^\.\.\/db\/index\.js$/, replacement: r('src/standalone/db.ts') },
      { find: /^\.\/db\/index\.js$/, replacement: r('src/standalone/db.ts') },
      { find: /^(\.\.\/lib|\.)\/fonts\.js$/, replacement: r('src/standalone/fonts.ts') },
      { find: /^(\.\.\/lib|\.)\/storage\.js$/, replacement: r('src/standalone/storage.ts') },
      { find: /^(\.\.\/lib|\.)\/official-logo\.js$/, replacement: r('src/standalone/official-logo.ts') },
      { find: /^tesseract\.js$/, replacement: r('../server/node_modules/tesseract.js/dist/tesseract.esm.min.js') },
      { find: /^mammoth$/, replacement: r('../server/node_modules/mammoth/mammoth.browser.js') },
      { find: /^express$/, replacement: `${S}/express.ts` },
      { find: /^multer$/, replacement: `${S}/multer.ts` },
      { find: /^express-rate-limit$/, replacement: `${S}/rate-limit.ts` },
      { find: /^(node:)?crypto$/, replacement: `${S}/crypto.ts` },
      { find: /^(node:)?fs$/, replacement: `${S}/fs.ts` },
      { find: /^(node:)?url$/, replacement: `${S}/url.ts` },
      { find: /^(node:)?path$/, replacement: r('node_modules/path-browserify/index.js') },
      { find: /^pdfkit$/, replacement: r('../server/node_modules/pdfkit/js/pdfkit.browser.mjs') },
      { find: /^exceljs$/, replacement: r('../server/node_modules/exceljs/dist/exceljs.min.js') },
      { find: /^buffer$/, replacement: r('node_modules/buffer/index.js') },
    ],
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: 'dist-standalone',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 50_000,
    rollupOptions: { input: r('standalone.html') },
  },
});
