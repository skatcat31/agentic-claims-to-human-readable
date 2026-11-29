/**
 * The self-contained export: one HTML file with React, the claim view's
 * stylesheet and application script, and the labeled claim baked in.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import { buildHtml } from '../../src/generate';
import { ensureVendor } from '../../src/vendor';
import { VENDOR_DIR } from '../../src/paths';
import { Step, builtFile, loadLabeled } from '../helpers/fixture';

interface PayloadElement {
  key: string;
  value: string;
  display: string;
  name: string;
  description: string;
}

interface PayloadSegment {
  index: number;
  id: string;
  name: string | null;
  elements: PayloadElement[];
}

interface Payload {
  claimId: string;
  generatedAt: string;
  segmentCount: number;
  elementCount: number;
  rag: { labeledElements: number; totalElements: number; kbHits: number };
  segments: PayloadSegment[];
}

/** The claim-view sources the build has to ship alongside the JS. */
const SHIPPED_ASSETS = ['claim-view.css', 'claim-view.js', 'index.html'];

/** The last inline script in the page: the claim view application. */
function inlinedAppScript(html: string): string {
  return (html.split('<script>').pop() ?? '').split('</script>')[0];
}

export const step: Step = {
  id: '5',
  async run(state) {
    await ensureVendor(VENDOR_DIR);
    const { segments, stats } = loadLabeled(state.store, 'TEST');
    const html = buildHtml({ claimId: 'TEST', generatedAt: new Date().toISOString(), segments, stats });

    assert.ok(html.includes('window.__CLAIM__ = {'), 'claim payload must be inlined');
    assert.ok(html.includes('max-width: 1200px'), 'page must be capped at 1200px');
    assert.ok(html.includes('el-hl') && html.includes('data-key'), 'hover highlight wiring must be present');
    assert.ok(html.includes('BHT02 Claim Type Code'), 'RAG labels must be in the payload');
    assert.ok(html.includes('createRoot'), 'React bundle must be baked in');
    // Exactly three closing script tags: react, react-dom, and the app payload.
    // (Opening `<script>` strings inside a bundle are legal and don't end the inline script.)
    assert.strictEqual(html.split('</script>').length - 1, 3, 'expected exactly 3 inline scripts');

    // The stylesheet and application script are separate source files, so the
    // build has to ship them and the inlined program has to parse — a typo in
    // an asset would otherwise only surface in a browser.
    for (const asset of SHIPPED_ASSETS) {
      assert.ok(fs.existsSync(builtFile('src', 'web', 'assets', asset)), 'build must copy src/web/assets/' + asset + ' into dist/');
    }
    const app = inlinedAppScript(html);
    assert.doesNotThrow(() => new Function(app), 'the inlined claim view must be valid JavaScript');

    const payloadLine = html.match(/^window\.__CLAIM__ = (.+);$/m);
    assert.ok(payloadLine, 'payload line not found');
    const payload = JSON.parse(payloadLine[1]) as Payload;
    assert.strictEqual(payload.segmentCount, 33);
    const keys = new Set<string>();
    for (const segment of payload.segments) {
      for (const element of segment.elements) {
        assert.ok(!keys.has(element.key), 'duplicate element key ' + element.key);
        keys.add(element.key);
      }
    }

    return (
      'static HTML (' +
      Math.round(html.length / 1024) +
      ' KB self-contained, ' +
      payload.elementCount +
      ' fields, all keys unique, ' +
      SHIPPED_ASSETS.length +
      ' assets shipped)'
    );
  },
};
