/**
 * The RAG (retrieval-augmented) layer.
 *
 * RETRIEVAL:
 *   1. Claim content is retrieved from the vector database by claimId
 *      (each ingested segment is a vector record).
 *   2. For every distinct segment ID in the claim, the segment-definition
 *      KB chunk is retrieved via a similarity search against the vector
 *      DB knowledge base.
 *
 * AUGMENTATION:
 *   Retrieved definitions augment the raw elements with human-readable
 *   field names + descriptions, which the generator then bakes into the
 *   static HTML.
 */

import { VectorStore } from './vectorstore';
import { parseKbChunk, ParsedSpec } from './knowledge837';
import { ParsedClaim } from './parse837';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/**
 * How many element codes the segment-spec query synthesizes (`<id>01` …
 * `<id>12`). Long enough to cover every segment the KB documents, short
 * enough that the codes stay the strongest signal in the query.
 */
const SPEC_QUERY_CODES = 12;

/** How many KB candidates to consider before declaring a segment undefined. */
const SPEC_SEARCH_LIMIT = 5;

export interface LabelStats {
  labeledElements: number;
  totalElements: number;
  kbHits: number;
}

export interface SpecHit {
  spec: ParsedSpec;
  score: number;
}

/**
 * The query that finds one segment's KB chunk.
 *
 * It mirrors the chunk structure — the `SEG <id>` header plus the expected
 * element codes (`<id>01`, `<id>02`, ...) — so the correct chunk shares a
 * strong, distinctive signal while other chunks share little beyond the
 * generic `seg` token. Exported because test/smoke.ts asserts against this
 * exact string rather than re-implementing it.
 */
export function segmentSpecQuery(segId: string): string {
  const codes: string[] = [];
  for (let i = 1; i <= SPEC_QUERY_CODES; i++) codes.push(segId + pad2(i));
  return 'SEG ' + segId + ' ' + segId + ' ' + codes.join(' ');
}

/**
 * Retrieve the field-definition spec for one segment ID from the vector
 * DB knowledge base: top-k similarity search first, then the KB record
 * keyed to that segment id (see the note below for why both).
 */
export function retrieveSegmentSpec(store: VectorStore, segId: string): SpecHit | null {
  const hits = store.search(segmentSpecQuery(segId), { limit: SPEC_SEARCH_LIMIT, type: 'kb' });
  for (const hit of hits) {
    const spec = parseKbChunk(hit.text);
    if (spec && spec.segId.toUpperCase() === segId.toUpperCase()) return { spec, score: hit.score };
  }
  // An AI-filled chunk is typically far longer than a hand-written one (all
  // the standard positions plus a sentence of definition each), and cosine is
  // L2-normalized, so a short chunk can outrank the segment's own chunk on a
  // query that is mostly element codes. The KB record for this exact segment
  // is keyed deterministically, so recover it instead of dropping every label
  // in the segment. This cannot substitute a different segment: the stored
  // chunk must still name this one.
  const exact = store.get('kb', 'kb', segId, 0);
  if (exact) {
    const spec = parseKbChunk(exact.text);
    if (spec && spec.segId.toUpperCase() === segId.toUpperCase()) return { spec, score: 1 };
  }
  // A similar-but-different segment (e.g. N8 vs N9) must never stand in for
  // this one: "not in the KB" beats "wrong definition" (a gap is something
  // the AI KB fill can then correct, a mislabel is not).
  return null;
}

/**
 * Label every element of a parsed claim using RAG-retrieved definitions.
 * Mutates `parsed.segments` (adds `name`/`description` to elements and
 * `name` to segments) and returns retrieval stats.
 */
export function labelClaim(store: VectorStore, parsed: ParsedClaim): LabelStats {
  const specs = new Map<string, SpecHit | null>();
  for (const seg of parsed.segments) {
    if (!specs.has(seg.id)) specs.set(seg.id, retrieveSegmentSpec(store, seg.id));
  }

  let labeled = 0;
  for (const seg of parsed.segments) {
    const hit = specs.get(seg.id) ?? null;
    if (hit) seg.name = hit.spec.name;
    for (const el of seg.elements) {
      const spec = hit ? hit.spec.elements[el.index + 1] : undefined;
      if (spec) {
        el.name = spec.code + ' ' + spec.name;
        el.description = spec.desc;
        labeled++;
      } else {
        el.name = seg.id + pad2(el.index + 1) + ' Element ' + (el.index + 1);
        el.description = 'No definition retrieved from the knowledge base.';
      }
    }
  }

  return {
    labeledElements: labeled,
    totalElements: parsed.segments.reduce((n, s) => n + s.elements.length, 0),
    kbHits: [...specs.values()].filter((v) => v !== null).length,
  };
}
