/**
 * Serving exported claim HTML. Files are generated lazily: asking for
 * `/files/claim-<id>.html` that does not exist yet exports it on the fly.
 */

import * as fs from 'fs';
import * as path from 'path';
import { Router, param } from '../http/router';
import { HttpError, sendHtml } from '../http/respond';
import { exportClaim } from '../services/claims';
import { AppDeps } from './deps';

export function registerFileRoutes(r: Router, d: AppDeps): void {
  r.get('/files/:name{[\\w.-]+}', 'Serve an exported claim HTML (lazy-generated)', (c) => {
    // basename() + the .html allow-list are what keep this from serving
    // anything outside the export directory.
    const name = path.basename(param(c, 'name'));
    if (!/\.html$/.test(name)) throw new HttpError(400, 'Only .html files can be served');

    const filePath = path.join(d.outputDir, name);
    if (!fs.existsSync(filePath)) {
      const claimId = name.replace(/^claim-/, '').replace(/\.html$/, '');
      const exported = exportClaim(d.db, claimId, d.outputDir);
      if (!exported || exported.fileName !== name) {
        throw new HttpError(404, 'File not found: ' + name);
      }
    }
    sendHtml(c.res, 200, fs.readFileSync(filePath, 'utf8'));
  });
}
