/**
 * Claim operations behind the HTTP API.
 *
 * Deliberately free of any `http` import: every operation is a plain
 * function over a `VectorStore`, so the smoke test (and any future unit
 * test) can drive the exact code a route runs.
 */

import * as fs from 'fs';
import * as path from 'path';
import { VectorStore } from '../vectorstore';
import { parse837, ParsedSegment } from '../parse837';
import { labelClaim, LabelStats } from '../rag';
import { aiConfigFromEnv, ensureKbCoverage, KbFillResult } from '../aidefinitions';
import { buildHtml } from '../generate';
import { OUTPUT_DIR } from '../paths';
import { newClaimId } from '../store';

/**
 * Metadata stored for every ingested claim, as one 'meta' record keyed
 * `claimId:meta:META:0`. The writer and the readers all use the two
 * constants below, because a 'meta' record is only findable if they agree.
 */
export interface ClaimMeta {
  claimId: string;
  createdAt: string;
  segmentCount: number;
  elementCount: number;
  bytes: number;
  fileName: string;
}

const META_SEG_ID = 'META';
const META_SEG_INDEX = 0;

/** Result of generating the static HTML for a claim. */
export interface ExportResult {
  claimId: string;
  fileName: string;
  filePath: string;
  stats: LabelStats;
}

export interface IngestResult {
  claimId: string;
  meta: ClaimMeta;
  /** Knowledge-base fill result (AI-fetched definitions for missing fields). */
  kb: KbFillResult;
}

/** One row of `GET /api/claims` (and of the index page table). */
export interface ClaimListItem {
  claimId: string;
  segmentCount: number;
  elementCount: number;
  createdAt: string;
  fileName: string;
}

/** Throws when the raw text is not a parseable 837 interchange. */
export async function ingestClaim(db: VectorStore, rawText: string): Promise<IngestResult> {
  const parsed = parse837(rawText);
  const claimId = newClaimId();

  for (const seg of parsed.segments) {
    db.add({
      claimId,
      type: 'seg',
      segId: seg.id,
      segIndex: seg.index,
      text: seg.raw,
      meta: { rawElementCount: seg.rawElementCount },
    });
  }

  const meta: ClaimMeta = {
    claimId,
    createdAt: new Date().toISOString(),
    segmentCount: parsed.segmentCount,
    elementCount: parsed.segments.reduce((n, s) => n + s.rawElementCount, 0),
    bytes: Buffer.byteLength(rawText, 'utf8'),
    fileName: 'claim-' + claimId + '.html',
  };
  db.add({
    claimId,
    type: 'meta',
    segId: META_SEG_ID,
    segIndex: META_SEG_INDEX,
    text: 'claim metadata ' + claimId,
    meta,
  });

  // Future-proofing: fill KB gaps (unknown segments / element positions)
  // from the AI endpoint when configured. Never blocks ingestion.
  const kb = await ensureKbCoverage(db, parsed.segments, aiConfigFromEnv());

  db.save();
  return { claimId, meta, kb };
}

/**
 * Load a claim's segments from the vector DB and label them via RAG.
 * Returns null when the claim is unknown.
 */
export function loadLabeledClaim(
  db: VectorStore,
  claimId: string
): { segments: ParsedSegment[]; stats: LabelStats } | null {
  const segs = db.byClaim(claimId, 'seg');
  if (!segs.length) return null;

  const segments: ParsedSegment[] = segs.map((r) => {
    const values = r.text.split('*').map((v) => v.trim()).slice(1); // drop the segment ID token
    return {
      index: r.segIndex,
      id: r.segId,
      raw: r.text,
      rawElementCount: values.length,
      elements: values.map((value, i) => ({
        index: i,
        key: r.segIndex + '-' + i,
        value,
        display: value,
      })),
    };
  });

  const stats = labelClaim(db, { segments, segmentCount: segments.length, raw: '' });
  return { segments, stats };
}

/**
 * RAG export: retrieve the claim's segments from the vector DB, retrieve
 * KB definitions for every segment, then generate the static HTML file.
 * Returns null when the claim is unknown.
 */
export function exportClaim(
  db: VectorStore,
  claimId: string,
  outputDir: string = OUTPUT_DIR
): ExportResult | null {
  const claim = loadLabeledClaim(db, claimId);
  if (!claim) return null;
  const { segments, stats } = claim;

  const html = buildHtml({
    claimId,
    generatedAt: new Date().toISOString(),
    segments,
    stats,
  });

  const fileName = getMeta(db, claimId)?.fileName || 'claim-' + claimId + '.html';
  fs.mkdirSync(outputDir, { recursive: true });
  const filePath = path.join(outputDir, fileName);
  fs.writeFileSync(filePath, html, 'utf8');
  return { claimId, fileName, filePath, stats };
}

/**
 * The ClaimMeta `ingestClaim` wrote, or null for an unknown claim. The store
 * keeps metadata as opaque JSON, so this is the one place that states what a
 * 'meta' record holds (see VectorRecord) - readers get a type, not a cast.
 */
export function getMeta(db: VectorStore, claimId: string): ClaimMeta | null {
  const rec = db.get<ClaimMeta>(claimId, 'meta', META_SEG_ID, META_SEG_INDEX);
  return rec ? rec.meta : null;
}

/** Every ingested claim, newest metadata as stored by `ingestClaim`. */
export function listClaims(db: VectorStore): ClaimListItem[] {
  return db.listMeta<ClaimMeta>().map((r) => {
    const meta = r.meta;
    return {
      claimId: meta.claimId,
      segmentCount: meta.segmentCount,
      elementCount: meta.elementCount,
      createdAt: meta.createdAt,
      fileName: meta.fileName,
    };
  });
}

/**
 * Reconstruct the raw 837 interchange text from the stored segments.
 *
 * Segments live in the vector DB as individual `seg` records (text = raw
 * segment text); joining them with `~` restores a parseable interchange.
 * The text is normalized by the parser: line breaks became spaces and the
 * ISA end-of-interchange control marker (`:~` / `>~`) is not preserved
 * byte-for-byte.
 */
export function getRawClaim(db: VectorStore, claimId: string): { raw: string; segmentCount: number } | null {
  const segs = db.byClaim(claimId, 'seg');
  if (!segs.length) return null;
  return { raw: segs.map((r) => r.text).join('~') + '~', segmentCount: segs.length };
}
