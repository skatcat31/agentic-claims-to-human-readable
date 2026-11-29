/**
 * The browser programs this server ships.
 *
 * The index page and the exported claim view are real `.html` / `.css` /
 * `.js` files under `src/web/assets/`, so an editor can read, format and
 * lint them instead of a human hunting through escaped string literals.
 * This module is the only thing that touches them.
 *
 * Each file is read once and cached (restart the server to pick up an
 * edited asset, exactly like `openapi.json`). Looked up in the build
 * directory first so `node dist/server.js` stays self-contained, then in
 * `src/` so running from source works too.
 */

import * as fs from 'fs';
import * as path from 'path';
import { ROOT } from '../paths';

const cache = new Map<string, string>();

/** The text of one file in src/web/assets (also copied into dist by the build). */
export function webAsset(name: string): string {
  const cached = cache.get(name);
  if (cached !== undefined) return cached;

  const candidates = [
    path.join(__dirname, 'assets', name), // compiled: dist/src/web/assets/
    path.join(ROOT, 'src', 'web', 'assets', name), // from source
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error('Missing web asset "' + name + '" (looked in ' + candidates.join(', ') + ')');
  }
  const text = fs.readFileSync(found, 'utf8');
  cache.set(name, text);
  return text;
}

/** Styles for the exported claim view. */
export function claimViewCss(): string {
  return webAsset('claim-view.css');
}

/** The React application baked into every exported claim view. */
export function claimViewJs(): string {
  return webAsset('claim-view.js');
}

/** The server's index page, with `<!--ROWS-->` where the claim table belongs. */
export function indexTemplate(): string {
  return webAsset('index.html');
}
