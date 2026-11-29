/**
 * What the route modules need from the outside world.
 *
 * `createRouter()` injects these, so a test can register the same routes
 * against a temp vector DB and a scratch output directory.
 */

import { VectorStore } from '../vectorstore';
import { store } from '../store';
import { OUTPUT_DIR } from '../paths';

export interface AppDeps {
  /** The vector database the routes read from and write to. */
  db: VectorStore;
  /** Where exported HTML is written (and served from). */
  outputDir: string;
}

export function defaultDeps(): AppDeps {
  return { db: store, outputDir: OUTPUT_DIR };
}
