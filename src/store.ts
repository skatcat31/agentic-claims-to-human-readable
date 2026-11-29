/**
 * The server's state: the file-backed vector database, plus the two
 * state-related helpers that belong with it.
 *
 * Everything else takes a `VectorStore` as a parameter (see
 * `src/services/*` and `createRouter()`), so tests can hand them a store
 * pointed at a temp file instead of this singleton.
 */

import * as crypto from 'crypto';
import { VectorStore } from './vectorstore';
import { kbChunks } from './knowledge837';
import { DATA_FILE } from './paths';

/** The process-wide store, backed by `data/vectorstore.json`. */
export const store = new VectorStore(DATA_FILE);

/** Fresh, URL-safe claim id. */
export function newClaimId(): string {
  return '837-' + Date.now().toString(36) + '-' + crypto.randomBytes(2).toString('hex');
}

/**
 * Load the built-in 837 field-definition KB into the store on first run.
 * Returns the number of chunks added (0 when the KB is already seeded).
 */
export function seedKnowledgeBase(db: VectorStore = store): number {
  if (db.hasKb()) return 0;
  let n = 0;
  for (const chunk of kbChunks()) {
    db.add({
      claimId: 'kb',
      type: 'kb',
      segId: chunk.segId,
      segIndex: 0,
      text: chunk.text,
      meta: { name: chunk.name },
    });
    n++;
  }
  return n;
}
