/**
 * HTTP layer, part two: a claim's whole life through the API — reject bad
 * bodies, ingest the sample, list it, read it back raw, summarize it (both
 * privacy modes), export it, serve the export, regenerate it when deleted, and
 * search over the vector DB.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { startApi } from '../helpers/api';
import { JSON_HEADERS, TEXT_HEADERS, asArray, call } from '../helpers/http';
import { Step } from '../helpers/fixture';

/** Bodies the ingest route must turn down with a 400, and why. */
async function rejectsBadBodies(base: string): Promise<void> {
  assert.strictEqual((await call(base, '/api/claims', { method: 'POST', headers: JSON_HEADERS, body: '{' })).status, 400, 'invalid JSON -> 400');
  assert.strictEqual((await call(base, '/api/claims', { method: 'POST', headers: JSON_HEADERS, body: '{}' })).status, 400, 'JSON without a claim -> 400');
  const unparseable = await call(base, '/api/claims', { method: 'POST', headers: TEXT_HEADERS, body: 'not an interchange' });
  assert.strictEqual(unparseable.status, 400, 'unparseable claim -> 400');
  assert.ok(String(unparseable.body.error).startsWith('Parse failed: '), 'parse failure is reported');
}

export const step: Step = {
  id: '11b',
  async run(state) {
    const api = await startApi(state, 'claims');
    try {
      await rejectsBadBodies(api.base);

      const ingested = await call(api.base, '/api/claims', { method: 'POST', headers: TEXT_HEADERS, body: state.raw });
      assert.strictEqual(ingested.status, 201, 'ingest -> 201');
      const claimId = String(ingested.body.claimId);
      assert.strictEqual(ingested.body.url, '/api/claims/' + claimId, '201 advertises its location');
      assert.ok((await call(api.base, '/')).text.includes(claimId), 'index lists the ingested claim');
      assert.strictEqual(asArray((await call(api.base, '/api/claims')).body.claims).length, 1, 'list returns the claim');

      assert.strictEqual((await call(api.base, '/api/claims/' + claimId)).body.claimId, claimId, 'metadata');
      assert.ok(
        String((await call(api.base, '/api/claims/' + claimId + '/raw')).body.raw).startsWith('ISA*'),
        'raw is reconstructed'
      );
      assert.ok(
        String((await call(api.base, '/api/claims/' + claimId + '/summary')).body.text).includes('JOHN DOE'),
        'summary names the patient'
      );
      assert.ok(
        !String((await call(api.base, '/api/claims/' + claimId + '/summary?deidentify=1')).body.text).includes('JOHN DOE'),
        'deidentify=1 redacts PHI'
      );
      assert.strictEqual((await call(api.base, '/api/claims/no-such-claim')).status, 404, 'unknown claim -> 404');
      assert.strictEqual((await call(api.base, '/api/claims/no-such-claim/raw')).status, 404, 'unknown claim raw -> 404');
      assert.strictEqual(
        (await call(api.base, '/api/claims/' + claimId + '/summary', { method: 'DELETE' })).status,
        405,
        'summary is GET only'
      );

      const exported = await call(api.base, '/api/claims/' + claimId + '/export', { method: 'POST' });
      assert.strictEqual(exported.status, 200, 'export -> 200');
      assert.strictEqual(exported.body.url, '/files/claim-' + claimId + '.html', 'export advertises its URL');
      assert.strictEqual((await call(api.base, '/api/claims/' + claimId + '/export')).status, 200, 'export accepts GET too');

      const page = await call(api.base, '/files/claim-' + claimId + '.html');
      assert.strictEqual(page.status, 200, 'exported page is served');
      assert.ok(page.text.includes('createRoot'), 'exported page is self-contained');
      fs.rmSync(path.join(api.outDir, 'claim-' + claimId + '.html'));
      assert.strictEqual((await call(api.base, '/files/claim-' + claimId + '.html')).status, 200, 'a deleted export is regenerated');
      assert.ok(fs.existsSync(path.join(api.outDir, 'claim-' + claimId + '.html')), 'lazy generation rewrote the file');

      const searched = await call(api.base, '/api/search?q=patient%20name&scope=kb&k=3');
      assert.strictEqual(searched.status, 200, 'search -> 200');
      assert.ok(asArray(searched.body.hits).length > 0, 'KB search returns hits');
      assert.strictEqual(searched.body.scope, 'kb', 'the effective scope is echoed');
      assert.strictEqual((await call(api.base, '/api/search?q=claim&scope=bogus')).body.scope, 'kb', 'unknown scope falls back to kb');
      assert.ok(asArray((await call(api.base, '/api/search?q=claim&scope=all&k=999')).body.hits).length <= 25, '?k= is capped at 25');
    } finally {
      api.close();
    }

    return 'claim routes (ingest, list, metadata, raw, summary, export, lazy files, search)';
  },
};
