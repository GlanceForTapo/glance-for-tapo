import { readFileSync } from 'node:fs';
import {resolve} from 'node:path';
import {compactPage} from './compact.mjs';
import { build } from 'esbuild';
import '../../scripts/build-ui.cjs';

// Only publish these assets. The same HTML and scripts run in development and production.
const scripts = ['app', 'signin', 'fleet', 'footage', 'sw', 'icons', 'ptz', 'controls', 'talk'];
const images = ['icon.svg', 'optic.webp', 'glance-192.png', 'glance-512.png', 'maskable-512.png', 'touch-180.png'];
export async function hostedAssets(resource) {
  const result = {};
  const add = (name, value, type) => {
    const asset = resource(name, value);
    if (type) asset.type = type;
    result['/app/' + name] = asset;
  };
  add('', readFileSync('../web/index.html', 'utf8'));
  add('app.webmanifest', readFileSync('../web/app.webmanifest', 'utf8'), 'application/manifest+json');
  for (const name of [...images, 'geist.woff2', 'geist-mono.woff2'])
    add(name, readFileSync('../web/' + name));
  for (const name of ['style.css', 'footage.css', ...scripts.map(id => id + '.js')])
    add(name, readFileSync('../web/' + name, 'utf8'));
  for (const name of ['connections.js', 'install.js', 'hosted.css', 'compact.css', 'install.css'])
    add(name, readFileSync('hosted/' + name, 'utf8'));
  const bundle = await build({
    entryPoints: ['hosted/player.mjs'],
    bundle: true,
    format: 'iife',
    target: 'es2020',
    minify: true,
    write: false,
    legalComments: 'inline',
  });
  add('player.js', bundle.outputFiles[0].text);
  add('compact/', compactPage());
  for (const [name, entry] of [['private','standard'],['compact','compact-entry']]) {
    const client = await build({
      entryPoints: ['hosted/' + entry + '.mjs'], bundle:true, platform:'browser',
      format:'iife', target:'es2020', minify:true, write:false, metafile:true, external:['fs','path','perf_hooks'],
      inject:[resolve('hosted/browser-crypto.mjs')],
      alias: {
        crypto: resolve('hosted/browser-crypto.mjs'),
        'node:crypto': resolve('hosted/browser-crypto.mjs'),
        'node:buffer': resolve('hosted/browser-crypto.mjs'), 'node:events':'events',
      },
      plugins:[{name:'browser-signing',setup(b) {
        b.onResolve({filter:/^\.\/signing\.cjs$/},()=>({path:resolve('hosted/browser-signing.mjs')}));
      }}],
      legalComments:'inline',
    });
    if (Object.keys(client.metafile.inputs).some(file => /server\/signing\.cjs|commerce\.mjs|hosted\/service\.mjs/.test(file)))
      throw Error('Private Worker code in viewer');
    add(name + '.js',client.outputFiles[0].text);
  }
  return result;
}
