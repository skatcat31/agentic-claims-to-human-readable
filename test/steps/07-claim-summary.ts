/**
 * The plain-English summary, in both modes: full names, amounts and service
 * codes; de-identified output that keeps the billing explainable while
 * dropping every PHI category the Safe-Harbor list covers.
 */

import * as assert from 'assert';
import { buildClaimSummary } from '../../src/summary';
import { loadLabeled, Step } from '../helpers/fixture';

export const step: Step = {
  id: '7',
  async run(state) {
    const { segments } = loadLabeled(state.store, 'TEST');

    const full = buildClaimSummary(segments, { deidentify: false });
    assert.ok(full.text.includes('JOHN DOE') && full.text.includes('JANE DOE'), 'full summary must name the patients');
    assert.ok(full.text.includes('$450.00') && full.text.includes('$300.00'), 'full summary must state the billed amounts');
    assert.ok(full.text.includes('99213') && full.text.includes('99214'), 'full summary must include the service codes');
    assert.strictEqual(full.standard, '005010X222', 'standard must come from ST03');
    assert.ok(full.text.includes('(standard 005010X222)'), 'standard must be surfaced in the text');
    assert.strictEqual(full.totalBilled, 750, 'total billed must be 450 + 300');
    assert.ok(
      !full.usedElements.some((e) => e.startsWith('N3') || e.startsWith('N4')),
      'summary must never use addresses (minimum necessary)'
    );

    const deid = buildClaimSummary(segments, { deidentify: true });
    assert.ok(!deid.text.includes('DOE') && !deid.text.includes('SMITH'), 'de-identified summary must not contain names');
    assert.ok(
      !deid.text.includes('2025-11-19') && !deid.text.includes('1234567890'),
      'de-identified summary must not contain dates or claim numbers'
    );
    assert.ok(deid.text.includes('$450.00') && deid.text.includes('99213'), 'de-identified summary keeps amounts and service codes');
    assert.ok(deid.redactions.length >= 3, 'de-identified summary must report its redactions');

    return 'claim summary (plain English + de-identified variant)';
  },
};
