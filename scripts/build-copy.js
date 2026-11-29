/**
 * Build step: copy the non-TypeScript files a runnable `dist/` needs.
 *
 * `tsc` only emits .js, so the OpenAPI document and the browser assets
 * (src/web/assets/*) are copied here. Keeping this in one obvious place is
 * what lets `node dist/server.js` run without the source tree present.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const COPIES = [
  ['openapi.json', 'dist/openapi.json'],
  ['src/web/assets/index.html', 'dist/src/web/assets/index.html'],
  ['src/web/assets/claim-view.css', 'dist/src/web/assets/claim-view.css'],
  ['src/web/assets/claim-view.js', 'dist/src/web/assets/claim-view.js'],
];

for (const [from, to] of COPIES) {
  const target = path.join(ROOT, to);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(ROOT, from), target);
}
console.log('copied ' + COPIES.length + ' non-TypeScript files into dist/');
