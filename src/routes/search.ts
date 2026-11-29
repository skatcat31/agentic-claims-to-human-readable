/**
 * Similarity search over the vector DB (the RAG demo).
 */

import { Router } from '../http/router';
import { HttpError, sendJson } from '../http/respond';
import { normalizeScope, parseLimit, searchClaims } from '../services/search';
import { AppDeps } from './deps';

export function registerSearchRoutes(r: Router, d: AppDeps): void {
  r.get('/api/search', 'Similarity search over the vector DB (RAG demo): ?q=&scope=&k=', (c) => {
    const q = c.query.get('q') ?? '';
    if (!q.trim()) throw new HttpError(400, 'Missing ?q=');
    const scope = normalizeScope(c.query.get('scope') ?? 'kb');
    const k = parseLimit(c.query.get('k') ?? '5');
    sendJson(c.res, 200, searchClaims(d.db, q, scope, k));
  });
}
