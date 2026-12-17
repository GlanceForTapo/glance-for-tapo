'use strict';

// Compile the dashboard for the Worker.
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');
const base = path.resolve(__dirname, '..');
const licenses = new Set(
  ['react', 'react-dom', 'scheduler', 'motion', 'framer-motion', 'motion-dom', 'motion-utils', 'tslib'].map(
    (pkg) => {
      const dir = path.join(base, 'node_modules', pkg);
      const license = fs.readdirSync(dir).find((name) => /^LICENSE(\.md|\.txt)?$/.test(name));
      return fs.readFileSync(path.join(dir, license), 'utf8').trim();
    }
  )
);
const { outputFiles } = buildSync({
  absWorkingDir: base,
  entryPoints: ['ui/app.js'],
  bundle: true,
  jsx: 'automatic',
  target: 'es2020',
  minify: true,
  footer: { js: '/*\n' + [...licenses].join('\n\n') + '\n*/' },
  write: false,
});
const target = path.join(base, 'web', 'app.js');
const bundle = outputFiles[0].text;
// Publish each build atomically for concurrent builds.
if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== bundle) {
  const temp = path.join(base, 'web', `.app-${process.pid}.tmp`);
  try {
    fs.writeFileSync(temp, bundle);
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
