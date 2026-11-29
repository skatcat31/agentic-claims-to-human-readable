/**
 * The OpenAPI document: the file in the repo, and the copy the build ships.
 * Step 10 checks it against the route table; this one checks the document
 * itself and its packaging.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import { OPENAPI_FILE } from '../../src/paths';
import { Step, builtFile, openApiSpec } from '../helpers/fixture';

/** Every path the API promises to serve. */
const DOCUMENTED_PATHS = [
  '/',
  '/api/claims',
  '/api/claims/{claimId}',
  '/api/claims/{claimId}/raw',
  '/api/claims/{claimId}/summary',
  '/api/claims/{claimId}/export',
  '/files/{name}',
  '/api/search',
  '/healthz',
  '/openapi.json',
];

export const step: Step = {
  id: '8',
  async run() {
    assert.ok(fs.existsSync(OPENAPI_FILE), 'openapi.json should exist at the project root');
    const spec = openApiSpec();
    assert.strictEqual(spec.openapi, '3.0.3', 'expected OpenAPI 3.0.3');
    for (const documented of DOCUMENTED_PATHS) {
      assert.ok(spec.paths[documented], 'spec is missing path ' + documented);
    }
    assert.ok(fs.existsSync(builtFile('openapi.json')), 'build must copy openapi.json into dist/');

    return 'OpenAPI spec (' + Object.keys(spec.paths).length + ' paths, dist copy present)';
  },
};
