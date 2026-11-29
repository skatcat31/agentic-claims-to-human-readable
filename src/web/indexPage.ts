/**
 * The server's one HTML page: the index at `GET /` (claim list + paste to
 * ingest). The markup, styles and click handlers are real files — the
 * template is `src/web/assets/index.html`, loaded by src/web/assets.ts —
 * so this module only builds the claim table and drops it into the
 * template. The exported claim view lives in src/generate.ts.
 */

import { ClaimListItem } from '../services/claims';
import { indexTemplate } from './assets';

/** One table row per ingested claim, or the "nothing here yet" row. */
function claimRows(claims: ClaimListItem[]): string {
  const rows = claims
    .map(
      (c) =>
        '<tr>' +
        '<td class="mono">' + c.claimId + '</td>' +
        '<td>' + c.segmentCount + '</td>' +
        '<td>' + c.elementCount + '</td>' +
        '<td>' + c.createdAt + '</td>' +
        '<td>' +
        '<a href="/files/' + c.fileName + '">open HTML</a> &middot; ' +
        '<a href="#" data-export="' + c.claimId + '">re-export</a>' +
        '</td></tr>'
    )
    .join('\n');
  return rows || '<tr><td colspan="5">No claims ingested yet.</td></tr>';
}

export function indexHtml(claims: ClaimListItem[]): string {
  return indexTemplate().replace('<!--ROWS-->', () => claimRows(claims));
}
