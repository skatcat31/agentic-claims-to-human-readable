/**
 * Mock OpenAI-compatible chat endpoints.
 *
 * Each one answers the way a real deployment misbehaves, so the KB-fill step
 * can assert on the failure a user would actually see rather than on an
 * invented one.
 */

import * as http from 'http';

/** One SSE `data:` line carrying a single streaming delta. */
function deltaLine(delta: Record<string, unknown>): string {
  return 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n';
}

const DONE = 'data: [DONE]\n\n';

/** Streams `content` in two deltas, recording each request body it receives. */
export function streamingAiServer(content: string, calls: string[]): http.Server {
  return http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      calls.push(body);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(deltaLine({ role: 'assistant' }));
      res.write(deltaLine({ content: content.slice(0, 40) }));
      res.write(deltaLine({ content: content.slice(40) }));
      res.write(DONE);
      res.end();
    });
  });
}

/** Streams only `delta.reasoning` — a chain of thought and then silence. */
export function reasoningOnlyAiServer(reasoning: string): http.Server {
  return http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(deltaLine({ reasoning }));
    res.write(DONE);
    res.end();
  });
}

/** Streams `text` forever (until the client's own content cap gives up). */
export function loopingAiServer(text: string, deltas: number, everyMs = 5): http.Server {
  return http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    let sent = 0;
    const timer = setInterval(() => {
      res.write(deltaLine({ content: text }));
      if (++sent >= deltas) {
        res.write(DONE);
        res.end();
        clearInterval(timer);
      }
    }, everyMs);
  });
}

/** Answers headers only, then keeps "thinking" until the client times out. */
export function silentAiServer(reasoning: string, everyMs = 50): http.Server {
  return http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const timer = setInterval(() => {
      if (res.destroyed) {
        clearInterval(timer);
        return;
      }
      try {
        res.write(deltaLine({ reasoning_content: reasoning }));
      } catch {
        clearInterval(timer);
      }
    }, everyMs);
  });
}

/**
 * 200 + JSON that is not a chat completion: a proxy answering OK with its own
 * error envelope. `choices` is present but not an array, and the reason lives
 * under a key the client never asked for — nothing here is a shape the client
 * may assume, so it has to be reported rather than crashed on.
 */
export function notAChatCompletionServer(): http.Server {
  return http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        error: { type: 'proxy_failure', message: 'upstream rejected the request' },
        choices: 'unavailable',
      })
    );
  });
}

