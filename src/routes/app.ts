/**
 * Routes for the server itself: the index page, the health check, and the
 * OpenAPI document.
 */

import * as fs from 'fs';
import { Router } from '../http/router';
import { sendJson, sendHtml } from '../http/respond';
import { listClaims } from '../services/claims';
import { indexHtml } from '../web/indexPage';
import { OPENAPI_FILE } from '../paths';
import { AppDeps } from './deps';

export function registerAppRoutes(r: Router, d: AppDeps): void {
  r.get('/', 'Index page: claim list + paste-to-ingest form', (c) =>
    sendHtml(c.res, 200, indexHtml(listClaims(d.db)))
  );

  r.get('/healthz', 'Health check + vector DB record count', (c) =>
    sendJson(c.res, 200, { ok: true, records: d.db.count() })
  );

  r.get('/openapi.json', 'OpenAPI 3.0 document for this API', (c) => {
    c.res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    c.res.end(fs.readFileSync(OPENAPI_FILE, 'utf8'));
  });
}
