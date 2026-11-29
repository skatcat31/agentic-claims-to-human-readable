/**
 * THE ROUTE TABLE.
 *
 * Every endpoint the server exposes is registered by one of the four calls
 * below, and each `register*Routes` file declares exactly one `r.get()` /
 * `r.post()` line per endpoint — read them top to bottom and you have the
 * whole API, with a summary next to each route:
 *
 *   app.ts      GET /            GET /healthz        GET /openapi.json
 *   claims.ts   POST /api/claims GET /api/claims     GET /api/claims/:claimId
 *               GET .../raw      GET .../summary     GET|POST .../export
 *   files.ts    GET /files/:name
 *   search.ts   GET /api/search
 *
 * `router.list()` prints this table at startup, and test/smoke.ts asserts
 * it against openapi.json, so the code, the banner and the spec cannot
 * drift apart unnoticed.
 */

import { Router } from '../http/router';
import { AppDeps, defaultDeps } from './deps';
import { registerAppRoutes } from './app';
import { registerClaimRoutes } from './claims';
import { registerFileRoutes } from './files';
import { registerSearchRoutes } from './search';

export { toOpenApiPath } from '../http/router';

export function registerRoutes(r: Router, d: AppDeps): Router {
  registerAppRoutes(r, d);
  registerClaimRoutes(r, d);
  registerFileRoutes(r, d);
  registerSearchRoutes(r, d);
  return r;
}

/** A router with every route registered (against a temp store in tests). */
export function createRouter(deps: Partial<AppDeps> = {}): Router {
  return registerRoutes(new Router(), { ...defaultDeps(), ...deps });
}
