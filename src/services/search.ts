/**
 * Similarity search over the vector DB — the RAG demo behind
 * `GET /api/search`.
 */

import { VectorStore, RecordType } from '../vectorstore';

export type SearchScope = 'all' | 'kb' | 'seg' | 'meta';

/** Upper bound a caller may ask for with `?k=`. */
export const MAX_RESULTS = 25;
/** A hit's text is truncated to this many characters in the reply. */
export const TEXT_CAP = 400;

export interface SearchHit {
  score: number;
  claimId: string;
  type: string;
  segId: string;
  segIndex: number;
  text: string;
}

export interface SearchResult {
  query: string;
  scope: SearchScope;
  hits: SearchHit[];
}

/** Anything unrecognized falls back to the KB — the useful default. */
export function normalizeScope(scope: string): SearchScope {
  return scope === 'all' || scope === 'kb' || scope === 'seg' || scope === 'meta' ? scope : 'kb';
}

/** `?k=` with a sane default and a hard ceiling. */
export function parseLimit(raw: string, fallback = 5): number {
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? Math.min(n, MAX_RESULTS) : fallback;
}

export function searchClaims(db: VectorStore, q: string, scope: SearchScope, k: number): SearchResult {
  const type: RecordType | undefined = scope === 'all' ? undefined : scope;
  const hits = db.search(q, { limit: k, type });
  const out: SearchHit[] = hits.map((h) => ({
    score: Number(h.score.toFixed(4)),
    claimId: h.claimId,
    type: h.type,
    segId: h.segId,
    segIndex: h.segIndex,
    text: h.text.length > TEXT_CAP ? h.text.slice(0, TEXT_CAP) + '\u2026' : h.text,
  }));
  return { query: q, scope, hits: out };
}
