import { cpSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

cpSync('public', 'dist', {recursive:true, filter: path => !path.endsWith('station.png')});
writeFileSync('dist/coffee-enrichment.txt',readFileSync('public/coffee-enrichment.txt','utf8') +
  '\n' + readFileSync('skills/coffee-enrichment/SKILL.md','utf8'));
const assets = {
  'dm.woff2': '@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2',
  'fraunces.woff2': '@fontsource-variable/fraunces/files/fraunces-latin-full-normal.woff2',
  'italic.woff2': '@fontsource-variable/fraunces/files/fraunces-latin-full-italic.woff2',
};
for (const [file,source] of Object.entries(assets)) copyFileSync('node_modules/'+source, 'dist/'+file);
await build({entryPoints:['public/app.js'], bundle:true, format:'esm', minify:true,
  outfile:'dist/app.js'});
