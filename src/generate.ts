/**
 * Static HTML generator.
 *
 * Bakes everything a claim view needs into one self-contained HTML file
 * that opens with no network access: the React 18 UMD bundles, the claim
 * view's stylesheet and application script (real files under
 * `src/web/assets/`, loaded through `src/web/assets.ts`), and the labeled
 * claim as a JSON payload.
 */

import * as fs from 'fs';
import * as path from 'path';
import { ParsedSegment } from './parse837';
import { LabelStats } from './rag';
import { VENDOR_DIR } from './paths';
import { claimViewCss, claimViewJs } from './web/assets';

const REACT_FILE = path.join(VENDOR_DIR, 'react.production.min.js');
const REACT_DOM_FILE = path.join(VENDOR_DIR, 'react-dom.production.min.js');

export interface BuildHtmlOptions {
  claimId: string;
  generatedAt: string;
  segments: ParsedSegment[];
  stats: LabelStats;
}

/**
 * Third-party bundles are inlined inside a `<script>` element, so a literal
 * `</script>` anywhere in one of them would end the element early and break
 * the page. Escaping the `<` keeps it as data.
 */
function safeJs(src: string): string {
  return src.replace(/<\/script/gi, '<\\/script');
}

export function buildHtml({ claimId, generatedAt, segments, stats }: BuildHtmlOptions): string {
  const react = safeJs(fs.readFileSync(REACT_FILE, 'utf8'));
  const reactDom = safeJs(fs.readFileSync(REACT_DOM_FILE, 'utf8'));

  const payload = {
    claimId,
    generatedAt,
    segmentCount: segments.length,
    elementCount: segments.reduce((n, s) => n + s.elements.length, 0),
    rag: stats,
    segments: segments.map((s) => ({
      index: s.index,
      id: s.id,
      name: s.name ?? null,
      elements: s.elements.map((e) => ({
        key: e.key,
        value: e.value,
        display: e.display,
        name: e.name ?? '',
        description: e.description ?? '',
      })),
    })),
  };

  // Escape characters that would break out of the inline <script> or JSON.
  const payloadJson = JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>EDI 837 Claim ' + claimId + '</title>',
    '<style>' + claimViewCss() + '</style>',
    '</head>',
    '<body>',
    '<div id="root"></div>',
    '<noscript><p style="padding:24px;font-family:sans-serif">This claim viewer requires JavaScript (the claim is rendered by React baked into this file).</p></noscript>',
    '<script>' + react + '</script>',
    '<script>' + reactDom + '</script>',
    '<script>',
    'window.__CLAIM__ = ' + payloadJson + ';',
    claimViewJs(),
    '</script>',
    '</body>',
    '</html>',
  ].join('\n');
}

export { REACT_FILE, REACT_DOM_FILE };
