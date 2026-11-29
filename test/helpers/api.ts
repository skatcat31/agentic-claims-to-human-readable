/**
 * Bring up the real server — the router the CLI and `npm start` serve — over a
 * scratch vector DB and output directory, so HTTP steps exercise production
 * wiring without touching `data/` or `output/`.
 */

import * as http from 'http';
import * as path from 'path';
import { createRouter } from '../../src/routes';
import { seedKnowledgeBase } from '../../src/store';
import { scratchStore, SmokeState } from './fixture';
import { listen } from './http';

export interface RunningApi {
  /** base URL to call, e.g. `http://127.0.0.1:41234` */
  base: string;
  /** where this instance writes exported claim pages */
  outDir: string;
  close(): void;
}

export async function startApi(state: SmokeState, name = 'api'): Promise<RunningApi> {
  const db = scratchStore(state, name + '.json');
  await db.load();
  seedKnowledgeBase(db);

  const outDir = path.join(state.tmpDir, name + '-output');
  const server = http.createServer(createRouter({ db, outputDir: outDir }).asHandler());
  const base = await listen(server);
  return {
    base,
    outDir,
    close: () => {
      server.close();
      server.closeAllConnections?.(); // fetch keep-alive sockets would hold the run open
    },
  };
}
