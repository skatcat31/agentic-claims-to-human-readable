/**
 * Test-side HTTP helpers: bring a server up on a free port, call it, and
 * read the reply in whichever shape the step cares about.
 */

import * as http from 'http';

export interface Reply {
  status: number;
  /** Parsed JSON body, or `{}` when the reply is not JSON (HTML pages). */
  body: Record<string, unknown>;
  /** Raw reply text. */
  text: string;
  /** The `Allow` header the router sets on a 405. */
  allow: string;
}

export const JSON_HEADERS = { 'Content-Type': 'application/json' };
export const TEXT_HEADERS = { 'Content-Type': 'text/plain' };

/** Listen on a free loopback port and return the base URL to call it on. */
export async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('expected a TCP server');
  return 'http://127.0.0.1:' + address.port;
}

/**
 * Start a mock server, hand its base URL to `body`, and shut it down after —
 * a leaked listener keeps the event loop alive and the suite never exits.
 */
export async function withServer(server: http.Server, body: (base: string) => Promise<void>): Promise<void> {
  try {
    await body(await listen(server));
  } finally {
    server.close();
    // SSE clients can hold a keep-alive socket open; don't wait for it.
    server.closeAllConnections?.();
  }
}

/** One request; the reply comes back as status + JSON + text + Allow. */
export async function call(
  base: string,
  path: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string }
): Promise<Reply> {
  const res = await fetch(base + path, init);
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* not JSON — the step checks `text` instead */
  }
  return { status: res.status, body, text, allow: res.headers.get('allow') ?? '' };
}

/** `reply.body.claims` / `reply.body.hits` without re-checking Array.isArray everywhere. */
export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The `/v1/chat/completions` URL of a listening mock AI server. */
export function aiEndpoint(baseUrl: string): string {
  return baseUrl + '/v1/chat/completions';
}
