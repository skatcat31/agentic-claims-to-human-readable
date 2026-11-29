/**
 * A ~120-line route table and dispatcher. No dependencies.
 *
 * Routes are declared one per line, with a summary that doubles as the
 * startup banner and as the API list checked against openapi.json:
 *
 *     r.get('/api/claims/:claimId{[A-Za-z0-9-]+}', 'Claim metadata', handler)
 *
 * Path params are written `:name` (matches one path segment, `[^/]+`) or
 * `:name{regex}` to pin a shape (the claim id is `[A-Za-z0-9-]+`, an export
 * file name `[\w.-]+`). Because a param can never cross a `/`, the order
 * routes are registered in no longer matters.
 *
 * `handle()` centralizes what every handler used to repeat: dispatch, 404 /
 * 405 replies, error-to-status mapping, and the one-line access log.
 */

import * as http from 'http';
import { HttpError, errorMessage, sendJson } from './respond';

/** Everything a handler is given about the request in flight. */
export interface Ctx {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  /** Named path params captured by the route pattern. */
  params: Record<string, string>;
  /** Query string of the request URL. */
  query: URLSearchParams;
  url: URL;
  method: string;
  path: string;
}

export type Handler = (ctx: Ctx) => void | Promise<void>;

/** One row of the route table (also what `list()` reports). */
export interface RouteInfo {
  method: string;
  path: string;
  summary: string;
}

interface Route extends RouteInfo {
  handler: Handler;
  regex: RegExp;
  keys: string[];
}

/** Escape a literal chunk of a route pattern for use inside a RegExp. */
function escapeLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `:claimId` or `:claimId{[A-Za-z0-9-]+}` */
const PARAM = /^:([A-Za-z0-9_]+)(?:\{([^{}]+)\})?/;

function compile(pattern: string): { regex: RegExp; keys: string[] } {
  const keys: string[] = [];
  let source = '';
  let rest = pattern;
  while (rest.length) {
    const m = PARAM.exec(rest);
    if (m) {
      keys.push(m[1]);
      source += '(' + (m[2] ?? '[^/]+') + ')';
      rest = rest.slice(m[0].length);
    } else {
      const next = rest.indexOf(':', 1);
      const cut = next < 1 ? rest.length : next;
      source += escapeLiteral(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
  }
  return { regex: new RegExp('^' + source + '$'), keys };
}

function decodeSegment(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

/** `/api/claims/:claimId{[A-Za-z0-9-]+}` -> `/api/claims/{claimId}` (OpenAPI form). */
export function toOpenApiPath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)(?:\{[^{}]+\})?/g, '{$1}');
}

/**
 * Read a required path param. Throws instead of returning undefined, so a
 * param name that does not match the route pattern is a loud error rather
 * than an `undefined` quietly reaching the vector DB.
 */
export function param(ctx: Ctx, name: string): string {
  const v = ctx.params[name];
  if (v === undefined) throw new Error('Route param "' + name + '" is not defined for ' + ctx.path);
  return v;
}

export class Router {
  private readonly routes: Route[] = [];

  /** Register a route. `path` may contain `:param` segments. */
  add(method: string, path: string, summary: string, handler: Handler): this {
    const { regex, keys } = compile(path);
    this.routes.push({ method: method.toUpperCase(), path, summary, handler, regex, keys });
    return this;
  }

  get(path: string, summary: string, handler: Handler): this {
    return this.add('GET', path, summary, handler);
  }

  post(path: string, summary: string, handler: Handler): this {
    return this.add('POST', path, summary, handler);
  }

  /**
   * The route table, in registration order. Printed at startup and
   * asserted against openapi.json by test/smoke.ts so the spec, the README
   * table and the code cannot drift apart silently.
   */
  list(): RouteInfo[] {
    return this.routes.map(({ method, path, summary }) => ({ method, path, summary }));
  }

  /** Dispatch one request. Unknown path -> 404; known path, wrong method -> 405. */
  async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const t0 = Date.now();
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    let status = 404;

    try {
      const allow: string[] = [];
      for (const r of this.routes) {
        const m = r.regex.exec(path);
        if (!m) continue;
        // HEAD is served by the GET route (Node sends headers only, no body).
        const wanted = method === 'HEAD' ? 'GET' : method;
        if (r.method !== wanted) {
          if (!allow.includes(r.method)) allow.push(r.method);
          continue;
        }
        const params: Record<string, string> = {};
        r.keys.forEach((k, i) => (params[k] = decodeSegment(m[i + 1])));
        await r.handler({ req, res, params, query: url.searchParams, url, method, path });
        status = res.statusCode;
        return;
      }

      if (allow.length) {
        status = 405;
        sendJson(
          res,
          status,
          { error: 'Method ' + method + ' not allowed; use ' + allow.join(', ') },
          { Allow: allow.join(', ') }
        );
        return;
      }

      sendJson(res, status, { error: 'Not found: ' + method + ' ' + path });
    } catch (err) {
      status = err instanceof HttpError ? err.status : 500;
      if (!res.headersSent) sendJson(res, status, { error: errorMessage(err) });
      else {
        status = res.statusCode;
        res.end();
      }
    } finally {
      console.log(method, req.url, '->', status, Date.now() - t0 + 'ms');
    }
  }

  /** The `http.createServer()` callback: never lets a handler rejection leak. */
  asHandler(): (req: http.IncomingMessage, res: http.ServerResponse) => void {
    return (req, res) => {
      this.handle(req, res).catch((err: unknown) => {
        if (!res.headersSent) sendJson(res, 500, { error: errorMessage(err) });
        else res.end();
      });
    };
  }
}

