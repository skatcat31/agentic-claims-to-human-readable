/**
 * The plain-English summary, in both modes: full names, amounts and service
 * codes; de-identified output that keeps the billing explainable while
 * dropping every PHI category the Safe-Harbor list covers. Plus the
 * minimum-necessary element list the summary has to report - what it read, and
 * nothing it did not.
 */

import * as assert from 'assert';
import { buildClaimSummary, READ_FIELDS } from '../../src/summary';
import { loadLabeled, Step } from '../helpers/fixture';

/** N101 of a segment ('' when it has none) - how a test picks a party out. */
function qualifierOf(seg: { elements: { display: string }[] }): string {
  const e = seg.elements[0];
  return e ? e.display : '';
}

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

    // The summary reads elements through the table in src/summary.ts, which is
    // the only place a position is written down. A row whose code disagrees
    // with its index would mislabel the audit trail while still returning
    // plausible text, so pin the invariant rather than trust the comments.
    for (const f of READ_FIELDS) {
      assert.strictEqual(
        f.code,
        f.seg + String(f.index + 1).padStart(2, '0'),
        'field table row ' + f.code + ' must match its segment and index'
      );
    }

    // The minimum-necessary record itself, exactly. It is now produced by the
    // reads rather than hand-paired with them, which is what kept it honest in
    // the two cases asserted below.
    assert.deepStrictEqual(
      full.usedElements,
      ['ALX02', 'ALX04', 'BHT02', 'BHT04', 'CLM01', 'CLM04', 'CLM05', 'CLM07',
        'N101', 'N102', 'N104', 'N105', 'NT03', 'SBR03', 'SBR06', 'ST03', 'SV102'],
      'full summary must list exactly the elements it reads'
    );
    assert.deepStrictEqual(
      deid.usedElements,
      full.usedElements.filter((e) => e !== 'NT03'),
      'de-identified summary must not list the remarks it dropped'
    );

    // A line without ALX prices itself from L02 (line amount). The sample
    // always carries ALX, so nothing else reaches that fallback - and nothing
    // else proved the price it used was on the list.
    const noAlx = buildClaimSummary(segments.filter((s) => s.id !== 'ALX'), { deidentify: false });
    assert.ok(noAlx.usedElements.includes('L02'), 'the L02 line-amount fallback must be listed as used');

    // Full mode quotes the payer by name, so that name belongs on the list even
    // when no other party supplies N102. Strip the other parties so the payer is
    // the only one who can put it there.
    const payerOnly = buildClaimSummary(
      segments.filter((s) => s.id !== 'N1' || qualifierOf(s) === '40'),
      { deidentify: false }
    );
    assert.ok(payerOnly.text.includes('ACME HEALTH PLAN'), 'the payer is named in full mode');
    assert.ok(payerOnly.usedElements.includes('N102'), 'a quoted payer name must be listed as used');

    return 'claim summary (plain English + de-identified variant, element audit trail pinned)';
  },
};
