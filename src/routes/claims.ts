/**
 * The claim API: ingest, list, metadata, raw text, summary, export.
 *
 * One line per route; each handler reads as "call the service, send the
 * reply". Anything that can fail throws an HttpError and the router turns
 * it into the matching status, so no handler repeats the 4xx ceremony.
 */

import * as http from 'http';
import { Router, Ctx, param } from '../http/router';
import { HttpError, notFoundClaim, readBody, sendJson, errorMessage } from '../http/respond';
import {
  exportClaim,
  getMeta,
  getRawClaim,
  ingestClaim,
  listClaims,
  loadLabeledClaim,
} from '../services/claims';
import { buildClaimSummary } from '../summary';
import { isOn } from '../flags';
import { AppDeps } from './deps';

/** Claim ids are minted by `newClaimId()`; nothing else is accepted. */
const ID = '/api/claims/:claimId{[A-Za-z0-9-]+}';

/**
 * The ingest body is either a JSON object carrying the claim under
 * `claim` / `raw` / `text`, or the raw 837 interchange as plain text.
 */
async function readClaimText(req: http.IncomingMessage): Promise<string> {
  const body = await readBody(req);
  const ct = (req.headers['content-type'] ?? '').toString().toLowerCase();
  if (!ct.includes('application/json')) return body;

  let j: { claim?: unknown; raw?: unknown; text?: unknown };
  try {
    j = JSON.parse(body) as typeof j;
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
  const claimText = j.claim ?? j.raw ?? j.text;
  if (typeof claimText !== 'string' || !claimText.trim()) {
    throw new HttpError(400, 'JSON body must include a "claim" string');
  }
  return claimText;
}

/** Reply body of the export route (shared by its GET and POST forms). */
function exportResponse(d: AppDeps, claimId: string): Record<string, unknown> {
  const result = exportClaim(d.db, claimId, d.outputDir);
  if (!result) throw notFoundClaim(claimId);
  return {
    claimId: result.claimId,
    fileName: result.fileName,
    filePath: result.filePath,
    url: '/files/' + result.fileName,
    rag: result.stats,
  };
}

export function registerClaimRoutes(r: Router, d: AppDeps): void {
  r.post('/api/claims', 'Ingest a claim (raw 837 text or JSON {claim})', async (c: Ctx) => {
    const claimText = await readClaimText(c.req);
    let result;
    try {
      result = await ingestClaim(d.db, claimText);
    } catch (err) {
      throw new HttpError(400, 'Parse failed: ' + errorMessage(err));
    }
    sendJson(c.res, 201, { ...result, url: '/api/claims/' + result.claimId });
  });

  r.get('/api/claims', 'List ingested claims', (c) => sendJson(c.res, 200, { claims: listClaims(d.db) }));

  r.get(ID, 'Claim metadata', (c) => {
    const claimId = param(c, 'claimId');
    const meta = getMeta(d.db, claimId);
    if (!meta) throw notFoundClaim(claimId);
    sendJson(c.res, 200, meta);
  });

  r.get(ID + '/raw', 'Reconstructed raw 837 text (from the vector DB)', (c) => {
    const claimId = param(c, 'claimId');
    const claim = getRawClaim(d.db, claimId);
    if (!claim) throw notFoundClaim(claimId);
    sendJson(c.res, 200, { claimId, raw: claim.raw, segmentCount: claim.segmentCount });
  });

  r.get(ID + '/summary', 'Plain-English claim summary (?deidentify=1 redacts PHI)', (c) => {
    const claimId = param(c, 'claimId');
    const claim = loadLabeledClaim(d.db, claimId);
    if (!claim) throw notFoundClaim(claimId);
    const deidentify = isOn(c.query.get('deidentify'));
    sendJson(c.res, 200, { claimId, ...buildClaimSummary(claim.segments, { deidentify }) });
  });

  const exportSummary = 'Generate the static HTML (JSON reply)';
  r.get(ID + '/export', exportSummary, (c) => sendJson(c.res, 200, exportResponse(d, param(c, 'claimId'))));
  r.post(ID + '/export', exportSummary, (c) => sendJson(c.res, 200, exportResponse(d, param(c, 'claimId'))));
}
