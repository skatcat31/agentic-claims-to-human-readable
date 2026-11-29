/**
 * RAG server for EDI 837 claims.
 *
 *  - Ingests claims (parse -> embed -> store in the vector DB)
 *  - Retrieves claim content + 837 KB definitions from the vector DB
 *  - Generates (augmented) self-contained static HTML with React baked in
 *
 * This file only boots the server. To read or change the API:
 *
 *   src/routes/    the route table — one line per endpoint (routes/index.ts)
 *   src/http/      the router (dispatch, 404/405/500, access log) and the
 *                  reply helpers handlers use
 *   src/services/  the claim + search operations, free of any HTTP concern
 *   src/web/       the index page
 *
 * The table printed under the banner at startup is the router's own route
 * list; test/smoke.ts asserts it against openapi.json.
 */

import * as http from 'http';
import * as fs from 'fs';
import { Router } from './http/router';
import { createRouter } from './routes';
import { store, seedKnowledgeBase } from './store';
import { aiConfigFromEnv } from './aidefinitions';
import { ensureVendor } from './vendor';
import { DATA_FILE, OUTPUT_DIR, VENDOR_DIR } from './paths';

const PORT = parseInt(process.env.PORT ?? '8370', 10);
const HOST = process.env.HOST ?? '0.0.0.0';

/** Startup banner: the route table, where the state lives, AI-fill status. */
function logStartup(r: Router, port: number, seeded: number): void {
  console.log('EDI 837 RAG server listening on http://localhost:' + port);
  console.table(r.list());
  console.log(
    '  vector DB: ' +
      DATA_FILE +
      ' (' +
      store.count() +
      ' records' +
      (seeded ? ', seeded ' + seeded + ' KB chunks' : '') +
      ')'
  );
  console.log('  exports:   ' + OUTPUT_DIR);
  const aiCfg = aiConfigFromEnv();
  console.log(
    '  AI KB fill: ' +
      (aiCfg
        ? 'enabled (' + aiCfg.model + ' @ ' + aiCfg.endpoint + ')'
        : 'disabled (set AI_ENDPOINT to auto-fill missing 837 field definitions)')
  );
}

export async function boot(): Promise<void> {
  await ensureVendor(VENDOR_DIR);
  await store.load();
  const seeded = seedKnowledgeBase();
  if (seeded) store.save();
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const router = createRouter();
  const server = http.createServer(router.asHandler());

  server.listen(PORT, HOST, () => {
    const bound = server.address();
    logStartup(router, bound && typeof bound === 'object' ? bound.port : PORT, seeded);
  });
}
