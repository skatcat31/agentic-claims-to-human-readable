/**
 * The route table and openapi.json must describe the same API — routes that
 * exist but are undocumented, and documented routes that do not exist, are
 * both failures. The route summary is what the startup banner prints, so it
 * has to be non-empty.
 */

import * as assert from 'assert';
import { createRouter, toOpenApiPath } from '../../src/routes';
import { OpenApiSpec, Step, openApiSpec } from '../helpers/fixture';

const HTTP_METHODS = ['get', 'post', 'put', 'delete', 'patch'];

/** `GET /api/claims` for every operation the document declares. */
function documentedOperations(spec: OpenApiSpec): Set<string> {
  const operations = new Set<string>();
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of Object.keys(item)) {
      if (HTTP_METHODS.includes(method)) operations.add(method.toUpperCase() + ' ' + path);
    }
  }
  return operations;
}

export const step: Step = {
  id: '10',
  async run() {
    const routes = createRouter().list();
    const registered = new Set(routes.map((r) => r.method + ' ' + toOpenApiPath(r.path)));
    const documented = documentedOperations(openApiSpec());

    const undocumented = [...registered].filter((route) => !documented.has(route));
    const nonexistent = [...documented].filter((route) => !registered.has(route));
    assert.ok(!undocumented.length, 'routes missing from openapi.json: ' + undocumented.join(', '));
    assert.ok(!nonexistent.length, 'openapi.json documents routes that do not exist: ' + nonexistent.join(', '));
    assert.ok(routes.every((r) => r.summary.trim().length > 0), 'every route needs a summary');

    return 'route table matches openapi.json (' + registered.size + ' routes, both directions)';
  },
};
