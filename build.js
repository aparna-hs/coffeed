import { cpSync, copyFileSync } from 'node:fs';
import { build } from 'esbuild';

cpSync('public', 'dist', {recursive:true, filter: path => !path.endsWith('station.png')});
const assets = {
  'dm.woff2': '@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2',
  'fraunces.woff2': '@fontsource-variable/fraunces/files/fraunces-latin-full-normal.woff2',
  'italic.woff2': '@fontsource-variable/fraunces/files/fraunces-latin-full-italic.woff2',
};
for (const [file,source] of Object.entries(assets)) copyFileSync('node_modules/'+source, 'dist/'+file);
await build({entryPoints:['public/app.js'], bundle:true, format:'esm', minify:true,
  outfile:'dist/app.js'});
