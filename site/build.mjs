import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { hostedAssets } from './hosted/build.mjs';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
mkdirSync('dist', { recursive: true });
const read = (path) => readFileSync(path, 'utf8');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const resources = {};
const mime = {
  svg: 'image/svg+xml',
  png: 'image/png',
  woff2: 'font/woff2',
  webp: 'image/webp',
  txt: 'text/plain',
  js: 'text/javascript',
  css: 'text/css',
};
function resource(path, value) {
  const binary = Buffer.isBuffer(value);
  const type = mime[path.split('.').pop()] || 'text/html';
  return {
    type: type + (binary ? '' : '; charset=utf-8'),
    body: binary ? value.toString('base64') : value,
    binary,
    etag: '"' + digest(value).slice(0, 24) + '"',
  };
}
resources['/THIRD-PARTY-NOTICES.txt'] = resource('license.txt', read('public/THIRD-PARTY-NOTICES.txt'));
resources['/Geist-LICENSE.txt'] = resource('license.txt', read('../docs/Geist-LICENSE.txt'));
Object.assign(resources, await hostedAssets(resource));
for (const asset of ['', 'app.js', 'signin.js', 'player.js', 'fleet.js']) {
  if (!resources['/app/' + asset]?.body) throw Error('Missing hosted viewer asset: ' + asset);
}
const code = `export const resources=${JSON.stringify(resources)};
export function bytes(text){const fromBase64=Reflect.get(Uint8Array,'fromBase64');
if(typeof fromBase64==='function') return fromBase64.call(Uint8Array,text);
const raw=atob(text), output=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)output[i]=raw.charCodeAt(i);return output;}
`;
writeFileSync('dist/compiled.mjs', code);
await build({
  absWorkingDir: process.cwd(),
  entryPoints: ['worker.mjs'],
  bundle: true,
  platform: 'node',
  external: ['cloudflare:*'],
  define: { __filename: JSON.stringify('/worker.js'), __dirname: JSON.stringify('/') },
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire('/worker.js');",
  },
  target: 'es2022',
  format: 'esm',
  charset: 'ascii',
  minify: true,
  legalComments: 'eof',
  outfile: 'dist/worker.mjs',
});
const worker = read('dist/worker.mjs');
const size = gzipSync(worker).length;
if (size > 10 * 1024 * 1024) throw Error('Packaged Worker exceeds the 10 MiB project bundle budget.');
console.log('Viewer built. Gzipped size in KiB', Math.round(size / 1024));
