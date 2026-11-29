/**
 * The server's one HTML page: the index at `GET /` (claim list + paste to
 * ingest). Kept out of the route module so the route table stays readable;
 * the exported claim view lives in src/generate.ts.
 */

import { ClaimListItem } from '../services/claims';

export function indexHtml(claims: ClaimListItem[]): string {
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
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>EDI 837 RAG Server</title>',
    '<style>',
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f2f4f8;color:#1d2433;margin:0}',
    '.wrap{max-width:1200px;margin:0 auto;padding:32px 16px}',
    'h1{font-size:22px;margin:0 0 4px}',
    'p.sub{color:#5c6780;margin:0 0 24px;font-size:14px}',
    'table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #d9e0ea}',
    'th,td{text-align:left;padding:10px 12px;border-bottom:1px solid #e6ebf3;font-size:13.5px}',
    'th{background:#f8fafc;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#66718a}',
    '.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px}',
    'a{color:#2563eb;text-decoration:none}',
    'label{display:block;font-size:13px;font-weight:600;margin:24px 0 6px;color:#313b4d}',
    'textarea{width:100%;height:140px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px;border:1px solid #d9e0ea;border-radius:8px;padding:10px;box-sizing:border-box}',
    'button{margin-top:10px;background:#2563eb;color:#fff;border:0;border-radius:8px;padding:9px 18px;font-size:14px;cursor:pointer}',
    '#ingest-out{margin-top:10px;font-size:13px;color:#313b4d}',
    '</style></head><body>',
    '<div class="wrap">',
    '<h1>EDI 837 RAG Server</h1>',
    '<p class="sub">Ingest EDI 837 claims into the vector database and export self-contained HTML claim views.</p>',
    '<table><thead><tr><th>Claim ID</th><th>Segments</th><th>Fields</th><th>Created</th><th></th></tr></thead>',
    '<tbody>' + (rows || '<tr><td colspan="5">No claims ingested yet.</td></tr>') + '</tbody></table>',
    '<label for="claim">Paste an EDI 837 claim</label>',
    '<textarea id="claim" placeholder="*ISA*..."></textarea>',
    '<button id="ingest-btn">Ingest claim</button>',
    '<div id="ingest-out"></div>',
    '<script>',
    'document.getElementById("ingest-btn").addEventListener("click", async function () {',
    '  var text = document.getElementById("claim").value;',
    '  var out = document.getElementById("ingest-out");',
    '  if (!text.trim()) { out.textContent = "Paste a claim first."; return; }',
    '  out.textContent = "Ingesting\\u2026";',
    '  var r = await fetch("/api/claims", { method: "POST", headers: { "Content-Type": "text/plain" }, body: text });',
    '  var j = await r.json();',
    '  out.textContent = r.ok ? "Ingested " + j.claimId + " (" + j.meta.segmentCount + " segments). Reloading\\u2026" : "Error: " + j.error;',
    '  if (r.ok) setTimeout(function () { location.reload(); }, 900);',
    '});',
    'document.querySelectorAll("[data-export]").forEach(function (a) {',
    '  a.addEventListener("click", async function (e) {',
    '    e.preventDefault();',
    '    await fetch("/api/claims/" + a.getAttribute("data-export") + "/export", { method: "POST" });',
    '    location.href = "/files/" + encodeURIComponent("claim-" + a.getAttribute("data-export") + ".html");',
    '  });',
    '});',
    '</script>',
    '</div></body></html>',
  ].join('\n');
}
