/**
 * HTTP layer, part one: the app routes and the replies the router itself owns
 * (404, 405 with `Allow`, HEAD, and the 400s that guard a route's inputs).
 */

import * as assert from 'assert';
import { startApi } from '../helpers/api';
import { call } from '../helpers/http';
import { Step } from '../helpers/fixture';

export const step: Step = {
  id: '11a',
  async run(state) {
    const api = await startApi(state, 'replies');
    try {
      assert.strictEqual((await call(api.base, '/healthz')).body.ok, true, 'healthz reports ok');
      assert.ok((await call(api.base, '/')).text.includes('EDI 837 RAG Server'), 'index page renders');
      assert.strictEqual((await call(api.base, '/openapi.json')).body.openapi, '3.0.3', 'spec is served');

      assert.strictEqual((await call(api.base, '/nope')).status, 404, 'unknown path -> 404');
      const wrongMethod = await call(api.base, '/healthz', { method: 'PUT' });
      assert.strictEqual(wrongMethod.status, 405, 'known path, wrong method -> 405');
      assert.strictEqual(wrongMethod.allow, 'GET', '405 carries an Allow header');
      assert.strictEqual((await call(api.base, '/healthz', { method: 'HEAD' })).status, 200, 'HEAD is served by the GET route');
      assert.strictEqual((await call(api.base, '/api/search')).status, 400, 'search needs ?q=');
      assert.strictEqual((await call(api.base, '/files/notes.txt')).status, 400, 'only .html is served');
      assert.strictEqual((await call(api.base, '/files/claim-837-nope.html')).status, 404, 'unknown export -> 404');
    } finally {
      api.close();
    }

    return 'HTTP replies (app routes, 400/404/405)';
  },
};
