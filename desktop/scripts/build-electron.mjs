import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const outDir = path.join(desktopDir, 'dist-electron');

fs.mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [
    path.join(desktopDir, 'electron', 'main.ts'),
    path.join(desktopDir, 'electron', 'preload.ts'),
    path.join(desktopDir, 'electron', 'fetcher.ts'),
    path.join(desktopDir, 'electron', 'library.ts'),
  ],
  outdir: outDir,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  outExtension: { '.js': '.cjs' },
  sourcemap: false,
});

console.log('Built desktop/dist-electron/*.cjs');
