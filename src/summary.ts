/**
 * Plain-English claim summary.
 *
 * Takes labeled segments (the RAG output of src/rag.ts) and explains, in
 * human English, what the claim is charging: who submitted it to whom,
 * which patients, which services (CPT/HCPCS + plain-English names), and
 * the billed amounts.
 *
 * Every element read out of the parsed claim is declared once, in the `F`
 * table, keyed by its X12 code - no call site carries a bare position. The
 * table also keeps `usedElements` honest: the reader records a code as it
 * reads it (see `ClaimView`), instead of relying on a separate `used.add()`
 * remembering to exist next to each read.
 *
 * HIPAA notes:
 *  - Full mode applies *minimum necessary* (45 CFR 164.502(b)): only the
 *    elements needed to explain the billing are surfaced (see
 *    usedElements). Patient addresses (N3/N4) are never included.
 *  - De-identified mode applies Safe-Harbor-style redaction
 *    (164.514(b)(2)): names, party IDs, claim numbers, dates, age/sex
 *    detail and free-text remarks are removed, so the resulting text is
 *    no longer PHI and can be shared (e.g. in a ticket or email).
 *    Amounts and service codes are retained so the billing stays
 *    explainable.
 *  - Access control for the endpoint is enforced by the wrapping API
 *    (see README, "HIPAA considerations"); this module only shapes data.
 */

import { ParsedSegment } from './parse837';

export interface SummaryOptions {
  /** When true, apply Safe-Harbor-style de-identification. */
  deidentify?: boolean;
}

export interface SummaryLine {
  /** CPT/HCPCS code (SV102). */
  code: string;
  /** Plain-English name of the service, when known. */
  description: string;
  units: number;
  unitAmount: number | null;
}

export interface SummaryClaim {
  /** CLM01 claim number (redacted in de-identified mode). */
  claimNumber: string;
  /** CLM04 claim type code. */
  claimType: string;
  /** Patient name (N1*PI N102) or '[name redacted]'. */
  patient: string;
  /** e.g. "male, 56 years old" ('' in de-identified mode). */
  patientDetail: string;
  /** CLM05 total charge amount. */
  billed: number;
  lines: SummaryLine[];
}

export interface ClaimSummary {
  /** The plain-English explanation. */
  text: string;
  /** ST03 implementation standard identifier (e.g. 005010X222). */
  standard: string | null;
  /** BHT02 claim type code. */
  claimType: string | null;
  claimTypeText: string;
  /** BHT04, YYYY-MM-DD (null in de-identified mode). */
  preparedDate: string | null;
  totalBilled: number;
  claimCount: number;
  claims: SummaryClaim[];
  /** Categories redacted in de-identified mode (empty otherwise). */
  redactions: string[];
  /** Claim elements the summary used (minimum-necessary audit trail). */
  usedElements: string[];
}

const CLAIM_TYPES: Record<string, string> = {
  '00': 'institutional (facility)',
  '1': 'individual or professional',
  '70': 'professional (office)',
  '71': 'inpatient',
  '72': 'outpatient',
  '77': 'institutional inpatient',
  '78': 'institutional outpatient',
  '80': 'institutional',
  '83': 'professional (office)',
};

const CPT: Record<string, string> = {
  '99211': 'office visit, established patient (lowest level)',
  '99212': 'office visit, established patient (low level)',
  '99213': 'office visit, established patient',
  '99214': 'office visit, established patient (higher complexity)',
  '99215': 'office visit, established patient (highest complexity)',
  '99203': 'new-patient office visit',
  '99204': 'new-patient office visit (higher complexity)',
  '99205': 'new-patient office visit (highest complexity)',
  '99396': 'preventive visit, established patient',
  '90832': 'psychotherapy, 30 minutes',
};

const SEX: Record<string, string> = { M: 'male', F: 'female' };

/** N101 codes of the parties the summary names (matched case-insensitively). */
const PARTY = {
  payer: '40',
  provider: '41',
  patient: 'PI',
} as const;

/** One X12 element this module reads. */
interface Field {
  /** 837 segment id, e.g. 'CLM'. */
  readonly seg: string;
  /**
   * 0-based index into `ParsedSegment.elements`, i.e. the X12 position minus
   * one: SV102 is index 1. Element names and meanings live in knowledge837.ts.
   */
  readonly index: number;
  /** X12 element code; must agree with `index` (asserted in smoke step 7). */
  readonly code: string;
}

/**
 * Every element the summary reads, keyed by its X12 code.
 *
 * Key, `code` and `index` have to agree, and smoke step 7 asserts
 * `code === seg + zero-padded(index + 1)` for every row - so a row cannot be
 * retyped into something that quietly reads the wrong element.
 */
const F = {
  // Interchange envelope, read once per batch (the segments before the first CLM).
  ST03: { seg: 'ST', index: 2, code: 'ST03' }, //   implementation standard, e.g. 005010X222
  BHT02: { seg: 'BHT', index: 1, code: 'BHT02' }, // claim type code
  BHT04: { seg: 'BHT', index: 3, code: 'BHT04' }, // date prepared, YYYYMMDD
  NT03: { seg: 'NT', index: 2, code: 'NT03' }, //   free-text remark
  // Parties: N101 locates the party, the rest is what gets shown.
  N101: { seg: 'N1', index: 0, code: 'N101' }, //   entity identifier code
  N102: { seg: 'N1', index: 1, code: 'N102' }, //   party name
  N104: { seg: 'N1', index: 3, code: 'N104' }, //   ID qualifier
  N105: { seg: 'N1', index: 4, code: 'N105' }, //   party ID
  // Claim header: one CLM per claim loop.
  CLM01: { seg: 'CLM', index: 0, code: 'CLM01' }, // claim number
  CLM04: { seg: 'CLM', index: 3, code: 'CLM04' }, // claim type code
  CLM05: { seg: 'CLM', index: 4, code: 'CLM05' }, // total charge amount
  CLM07: { seg: 'CLM', index: 6, code: 'CLM07' }, // patient status; age fallback
  // Subscriber detail, when the loop carries it.
  SBR03: { seg: 'SBR', index: 2, code: 'SBR03' }, // sex code
  SBR06: { seg: 'SBR', index: 5, code: 'SBR06' }, // age
  // Service line.
  SV102: { seg: 'SV1', index: 1, code: 'SV102' }, // CPT / HCPCS procedure code
  ALX02: { seg: 'ALX', index: 1, code: 'ALX02' }, // units
  ALX04: { seg: 'ALX', index: 3, code: 'ALX04' }, // unit amount
  L02: { seg: 'L', index: 1, code: 'L02' }, //       line amount: the price when ALX is absent
} satisfies Record<string, Field>;

/** The rows of `F`, so the smoke test can assert the table's own invariants. */
export const READ_FIELDS: readonly Field[] = Object.values(F);

function displayAt(seg: ParsedSegment, i: number): string {
  const e = seg.elements[i];
  return e ? e.display : '';
}

function money(n: number): string {
  return '$' + n.toFixed(2);
}

/** 20251119 -> 2025-11-19 (also accepts YYMMDD, assuming 20xx). */
function fmtDate(v: string): string | null {
  if (!/^\d{6,8}$/.test(v)) return null;
  const d = v.length === 6 ? '20' + v : v;
  return d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8);
}

/** 'DOE, JOHN' -> 'JOHN DOE' (display normalization; suffixed names like
 * 'SMITH, JANE MD' are left untouched). */
function prettyName(v: string): string {
  const m = v.match(/^(\w+),\s*(\w+)$/);
  return m ? m[2] + ' ' + m[1] : v;
}

/**
 * Reads fields out of one scope of segments: the batch (everything before the
 * first CLM), one claim's loop, or a single party segment.
 *
 * `read` records the element code whenever it returns a value, so the
 * minimum-necessary `usedElements` list is produced by the reads themselves
 * rather than by a `used.add()` that has to remember to exist next to each one
 * - the old hand-pairing had already drifted (a payer name was quoted in the
 * text without its element ever being listed, and L02 priced a line that was
 * never listed).
 *
 * `peek` reads without recording. It exists for the de-identified mode's
 * redaction decisions: the summary has to look at the remarks to know it is
 * hiding remarks, but it did not disclose them, so they stay off the list.
 */
class ClaimView {
  constructor(
    private readonly segments: ParsedSegment[],
    private readonly used: Set<string>
  ) {}

  /** The value of `f` in the first segment of its id, '' when blank. */
  read(f: Field): string {
    const value = this.peek(f);
    if (value) this.used.add(f.code);
    return value;
  }

  /** `read`, but null when this scope has no segment of that id - which is a
   * different fact from the element being blank. */
  readOpt(f: Field): string | null {
    if (!this.segments.some((s) => s.id === f.seg)) return null;
    const value = this.peek(f);
    if (value) this.used.add(f.code);
    return value;
  }

  /** `read` without recording it as used (see the class comment). */
  peek(f: Field): string {
    const seg = this.segments.find((s) => s.id === f.seg);
    return seg ? displayAt(seg, f.index) : '';
  }

  /** The non-blank value of `f` in every segment of its id, without recording. */
  peekAll(f: Field): string[] {
    return this.segments
      .filter((s) => s.id === f.seg)
      .map((s) => displayAt(s, f.index))
      .filter(Boolean);
  }

  /** The first segment with this id, as a view of its own. */
  segment(segId: string): ClaimView | undefined {
    const seg = this.segments.find((s) => s.id === segId);
    return seg ? new ClaimView([seg], this.used) : undefined;
  }

  /**
   * The N1 whose N101 entity identifier code is `qualifier`, as a view of its
   * own - `party(PARTY.provider)` is how the summary finds the submitter.
   * Locating the party counts as reading N101, since it did read it.
   */
  party(qualifier: string): ClaimView | undefined {
    const seg = this.segments.find(
      (s) => s.id === F.N101.seg && displayAt(s, F.N101.index).toUpperCase() === qualifier
    );
    if (!seg) return undefined;
    this.used.add(F.N101.code);
    return new ClaimView([seg], this.used);
  }
}

export function buildClaimSummary(
  segments: ParsedSegment[],
  opts: SummaryOptions = {}
): ClaimSummary {
  const deid = !!opts.deidentify;
  const used = new Set<string>();
  const redactions: string[] = [];

  // Group segments per claim loop: each CLM starts a new claim group, and
  // everything before the first CLM is the batch envelope.
  const clmPositions: number[] = [];
  segments.forEach((s, i) => {
    if (s.id === 'CLM') clmPositions.push(i);
  });
  const batchSegments = clmPositions.length ? segments.slice(0, clmPositions[0]) : segments;
  const groups = clmPositions.map((start, k) =>
    segments.slice(start, clmPositions[k + 1] ?? segments.length)
  );

  // Batch-level facts.
  const batch = new ClaimView(batchSegments, used);
  const standard = batch.readOpt(F.ST03);
  const claimType = batch.readOpt(F.BHT02);
  const preparedDate = fmtDate(batch.read(F.BHT04));

  const provider = batch.party(PARTY.provider);
  const providerName = provider ? prettyName(provider.read(F.N102)) : '';
  const providerId = provider
    ? [provider.read(F.N104), provider.read(F.N105)].join(' ').trim()
    : '';
  const payer = batch.party(PARTY.payer);
  const payerName = payer ? prettyName(payer.read(F.N102)) : '';

  // NT remarks can appear anywhere in the interchange, so they are read across
  // every segment rather than from the batch. Peeked rather than read: they
  // count as used only when they reach the text (see the redaction check).
  const remarks = new ClaimView(segments, used).peekAll(F.NT03);

  // Per-claim facts.
  const claims: SummaryClaim[] = groups.map((group) => {
    const claim = new ClaimView(group, used);
    const claimNumber = claim.read(F.CLM01);
    const claimTypeCode = claim.read(F.CLM04);
    const billed = parseFloat(claim.read(F.CLM05)) || 0;

    const patientParty = claim.party(PARTY.patient);
    const patient = patientParty ? prettyName(patientParty.read(F.N102)) : '';

    // SBR states sex and age; CLM07 is the fallback age. Both are read, so both
    // are listed when both carry a value: under minimum necessary it is safer
    // to report what the summary looked at than only what it printed.
    const subscriber = claim.segment('SBR');
    const sex = subscriber ? SEX[subscriber.read(F.SBR03).toUpperCase()] ?? '' : '';
    const ageFromClm = claim.read(F.CLM07);
    const age = (subscriber ? subscriber.read(F.SBR06) : '') || ageFromClm;
    const patientDetail = [sex, age ? age + ' years old' : ''].filter(Boolean).join(', ');

    const lines: SummaryLine[] = [];
    const service = claim.segment('SV1');
    const code = service ? service.read(F.SV102) : '';
    if (code) {
      let units = 1;
      let unitAmount: number | null = null;
      const allocation = claim.segment('ALX');
      const line = claim.segment('L');
      if (allocation) {
        units = parseInt(allocation.read(F.ALX02), 10) || 1;
        unitAmount = parseFloat(allocation.read(F.ALX04)) || null;
      } else if (line) {
        // No ALX on this line, so L02 (line amount) is the only price available.
        unitAmount = parseFloat(line.read(F.L02)) || null;
      }
      lines.push({ code, description: CPT[code] ?? '', units, unitAmount });
    }

    return { claimNumber, claimType: claimTypeCode, patient, patientDetail, billed, lines };
  });

  const totalBilled = claims.reduce((n, c) => n + c.billed, 0);

  // What de-identification will cover (only categories actually present).
  if (deid) {
    if (claims.some((c) => c.claimNumber)) redactions.push('claim numbers');
    if (preparedDate) redactions.push('dates');
    if (claims.some((c) => c.patient) || providerName || payerName) redactions.push('names');
    if (providerId) redactions.push('party IDs');
    if (claims.some((c) => c.patientDetail)) redactions.push('age/sex detail');
    if (remarks.length) redactions.push('remarks');
  }
  if (!deid && remarks.length) used.add(F.NT03.code);

  // Plain English.
  const claimTypeText = CLAIM_TYPES[claimType ?? ''] ?? 'health care';
  const article = /^[aeiou]/i.test(claimTypeText) ? 'an' : 'a';
  const datePart = deid
    ? preparedDate
      ? ', with the preparation date redacted'
      : ''
    : preparedDate
      ? ', prepared ' + preparedDate
      : '';
  // De-identified output names nobody, so the provider's ID simply never
  // appears - the redactions list is what tells the reader it was removed.
  const providerText = providerName
    ? deid
      ? 'a provider'
      : providerName + (providerId ? ' (' + providerId + ')' : '')
    : 'a provider';
  const payerText = payerName && !deid ? payerName : 'a payer';

  const sentences: string[] = [];
  sentences.push(
    'This is ' + article + ' ' + claimTypeText + ' EDI 837 claim' +
      (standard ? ' (standard ' + standard + ')' : '') +
      datePart +
      ', submitted by ' + providerText + ' to ' + payerText + '.'
  );
  sentences.push(
    'It contains ' + claims.length + ' claim' + (claims.length === 1 ? '' : 's') +
      ' covering ' + claims.length + ' patient' + (claims.length === 1 ? '' : 's') +
      ', with a total billed amount of ' + money(totalBilled) + '.'
  );
  for (const c of claims) {
    const num = deid ? '[claim number redacted]' : c.claimNumber;
    const who = deid ? 'a patient' : c.patient || 'a patient';
    const detailText = deid ? '' : c.patientDetail ? ' (' + c.patientDetail + ')' : '';
    const lineText = c.lines
      .map((l) => {
        const desc = l.description ? ' (' + l.description + ')' : '';
        const amt = l.unitAmount != null ? ' at ' + money(l.unitAmount) + ' per unit' : '';
        return l.units + ' unit' + (l.units === 1 ? '' : 's') + ' of CPT ' + l.code + desc + amt;
      })
      .join('; ');
    sentences.push(
      'Claim ' + num + ': ' + who + detailText + ' was billed ' + money(c.billed) +
        (lineText ? ' for ' + lineText + '.' : '.')
    );
  }
  if (!deid && remarks.length) sentences.push('Remarks: ' + remarks.join(' ') + '.');

  return {
    text: sentences.join(' '),
    standard,
    claimType,
    claimTypeText,
    preparedDate: deid ? null : preparedDate,
    totalBilled,
    claimCount: claims.length,
    claims: claims.map((c) => ({
      claimNumber: deid ? '[claim number redacted]' : c.claimNumber,
      claimType: c.claimType,
      patient: deid ? '[name redacted]' : c.patient,
      patientDetail: deid ? '' : c.patientDetail,
      billed: c.billed,
      lines: c.lines,
    })),
    redactions,
    usedElements: [...used].sort(),
  };
}
