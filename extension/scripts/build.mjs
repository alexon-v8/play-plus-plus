import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(__dirname, '..');
const distDir = path.join(extDir, 'dist');
const watch = process.argv.includes('--watch');

fs.mkdirSync(distDir, { recursive: true });
fs.copyFileSync(path.join(extDir, 'manifest.json'), path.join(distDir, 'manifest.json'));
fs.copyFileSync(path.join(extDir, 'popup.html'), path.join(distDir, 'popup.html'));
const iconsSrcDir = path.join(extDir, 'icons');
const iconsDistDir = path.join(distDir, 'icons');
if (fs.existsSync(iconsSrcDir)) {
  fs.cpSync(iconsSrcDir, iconsDistDir, { recursive: true });
}

const buildOptions = {
  entryPoints: {
    content: path.join(extDir, 'src', 'content.ts'),
    popup: path.join(extDir, 'src', 'popup.tsx'),
  },
  outdir: distDir,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome120',
  minify: true,
  sourcemap: false,
};

if (watch) {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
  console.log('Watching extension/src...');
} else {
  await esbuild.build(buildOptions);
  console.log('Built extension/dist cleanly.');
}
