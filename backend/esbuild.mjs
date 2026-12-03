import { build } from 'esbuild';
import { readdirSync } from 'fs';
import { join } from 'path';

const srcDir = new URL('./src', import.meta.url).pathname;

const entryPoints = readdirSync(srcDir)
  .filter(f => f.endsWith('.ts') && !f.startsWith('_'))
  .map(f => join(srcDir, f));

await build({
  entryPoints,
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outdir: 'dist',
  external: [],
  sourcemap: false,
  minify: false,
});

console.log('Backend build complete →', entryPoints.map(e => e.split('/').pop()).join(', '));
