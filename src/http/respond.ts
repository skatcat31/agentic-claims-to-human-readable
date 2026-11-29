/**
 * HTTP response helpers shared by every route handler.
 *
 * Handlers do three things only: read the request, call a function from
 * `src/services/`, and reply with one of the helpers below (or by throwing
 * an `HttpError`, which the router turns into the matching error reply).
 */

import * as http from 'http';

/**
 * An error a handler throws to produce a specific status code. The router
 * catches it and replies `{ error: message }`, so handlers never have to
 * repeat "write 4xx + return".
 */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

/** The reply used by every `GET /api/claims/:claimId...` handler. */
export function notFoundClaim(claimId: string): HttpError {
  return new HttpError(404, 'Claim not found: ' + claimId);
}

/** Message of any thrown value (kept terse so handlers stay readable). */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function sendJson(
  res: http.ServerResponse,
  code: number,
  obj: unknown,
  headers: Record<string, string> = {}
): void {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(body);
}

export function sendHtml(res: http.ServerResponse, code: number, body: string): void {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(body);
}

/**
 * Read the whole request body as UTF-8 text.
 *
 * Oversized bodies abort the connection and reject with 413, which the
 * router reports as `{"error": "Body too large"}`.
 */
export function readBody(req: http.IncomingMessage, limit = 20 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
