/**
 * A small file-backed vector database.
 *
 * Records:
 *   { id, claimId, type, segId, segIndex, text, meta, vector }
 *
 * `type` is one of:
 *   'kb'   – knowledge-base chunk (837 segment/element definitions)
 *   'seg'  – one segment of an ingested claim (text = raw segment)
 *   'meta' – claim metadata summary (text = JSON-able summary marker)
 *
 * Persistence is a single JSON file with sparse vectors, suitable for
 * demo scale. Swap in Qdrant/Chroma/pgvector for production scale.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { embedSparse, cosine, DIM, SparseVec } from './embedding';

export type RecordType = 'kb' | 'seg' | 'meta';

/**
 * A stored record.
 *
 * `meta` is plain JSON that the store never interprets, so its shape is a
 * contract between whoever wrote the record and whoever reads it back - for
 * 'meta' records that contract is ClaimMeta (see src/services/claims.ts).
 * Read it through get()/listMeta() with a type argument rather than casting
 * `record.meta` at each call site: the shape is asserted in one place, and
 * readers see a real type.
 */
export interface VectorRecord<M extends object = object> {
  id: string;
  claimId: string;
  type: RecordType;
  segId: string;
  segIndex: number;
  text: string;
  meta: M;
  vector: SparseVec;
}

export interface AddOptions<M extends object = object> {
  id?: string;
  claimId: string;
  type: RecordType;
  segId: string;
  segIndex?: number;
  text: string;
  meta?: M;
}

export interface SearchOptions {
  limit?: number;
  claimId?: string;
  type?: RecordType;
  segId?: string;
}

export type ScoredRecord = VectorRecord & { score: number };

/**
 * One property of a parsed JSON value, or undefined when the value is not an
 * object. Exists so reading a file off disk goes through `unknown` and a check
 * instead of an assertion about a shape nobody verified.
 */
function jsonProp(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

export class VectorStore {
  readonly file: string;
  readonly dim: number;
  records: VectorRecord[];
  private byKey: Map<string, VectorRecord>;

  constructor(file: string, dim: number = DIM) {
    this.file = file;
    this.dim = dim;
    this.records = [];
    this.byKey = new Map(); // `${claimId}:${type}:${segId}:${segIndex}` -> record
  }

  async load(): Promise<void> {
    if (fs.existsSync(this.file)) {
      const records = jsonProp(JSON.parse(fs.readFileSync(this.file, 'utf8')), 'records');
      // This file is ours, but it is also hand-editable and it can truncate on
      // a hard kill. An absent `records` is an empty DB (a store that was never
      // saved); anything that is not an array is named, not half-loaded.
      if (records === undefined) this.records = [];
      else if (Array.isArray(records)) this.records = records as VectorRecord[];
      else throw new Error('corrupt vector DB: ' + this.file + ' has no records array');
    }
    this._index();
  }

  private _index(): void {
    this.byKey = new Map();
    for (const r of this.records) this.byKey.set(this._keyOf(r), r);
  }

  private _keyOf(r: VectorRecord): string {
    return r.claimId + ':' + r.type + ':' + r.segId + ':' + r.segIndex;
  }

  /** Insert a record (idempotent on the logical key). */
  add<M extends object = object>(opts: AddOptions<M>): VectorRecord {
    const record: VectorRecord = {
      id: opts.id ?? crypto.randomBytes(8).toString('hex'),
      claimId: opts.claimId,
      type: opts.type,
      segId: opts.segId,
      segIndex: opts.segIndex ?? -1,
      text: opts.text,
      meta: opts.meta ?? {},
      vector: embedSparse(opts.text, this.dim),
    };
    const k = this._keyOf(record);
    const existing = this.byKey.get(k);
    if (existing) return existing;
    this.byKey.set(k, record);
    this.records.push(record);
    return record;
  }

  /**
   * Insert or replace a record on the logical key
   * (`claimId:type:segId:segIndex`). Used by the AI KB fill (see
   * src/aidefinitions.ts) to refresh an existing definition instead of
   * adding a duplicate.
   */
  upsert<M extends object = object>(opts: AddOptions<M>): VectorRecord {
    const key = opts.claimId + ':' + opts.type + ':' + opts.segId + ':' + (opts.segIndex ?? -1);
    const existing = this.byKey.get(key);
    if (existing) {
      existing.text = opts.text;
      existing.meta = opts.meta ?? {};
      existing.vector = embedSparse(opts.text, this.dim);
      return existing;
    }
    return this.add(opts);
  }

  /** Similarity search with optional filters, sorted by score desc. */
  search(queryText: string, opts: SearchOptions = {}): ScoredRecord[] {
    const q = embedSparse(queryText, this.dim);
    const hits: ScoredRecord[] = [];
    for (const r of this.records) {
      if (opts.claimId !== undefined && r.claimId !== opts.claimId) continue;
      if (opts.type !== undefined && r.type !== opts.type) continue;
      if (opts.segId !== undefined && r.segId !== opts.segId) continue;
      hits.push({ ...r, score: cosine(q, r.vector) });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, opts.limit ?? 5);
  }

  /** All records for a claim of a given type, ordered by segIndex. */
  byClaim(claimId: string, type?: RecordType): VectorRecord[] {
    return this.records
      .filter((r) => r.claimId === claimId && (type === undefined || r.type === type))
      .sort((a, b) => a.segIndex - b.segIndex || (a.id < b.id ? -1 : 1));
  }

  /**
   * The record stored under the logical key. `M` is the shape `meta` was
   * written with - the store keeps metadata opaque, so this is where that
   * opacity ends (see VectorRecord), which is also why callers ask for the type
   * here instead of casting the payload themselves.
   */
  get<M extends object = object>(
    claimId: string,
    type: RecordType,
    segId: string,
    segIndex: number
  ): VectorRecord<M> | undefined {
    return this.byKey.get(claimId + ':' + type + ':' + segId + ':' + segIndex) as
      | VectorRecord<M>
      | undefined;
  }

  hasKb(): boolean {
    return this.records.some((r) => r.type === 'kb');
  }

  /** Every claim's metadata record (what `GET /api/claims` lists). */
  listMeta<M extends object = object>(): VectorRecord<M>[] {
    return this.records.filter((r) => r.type === 'meta') as VectorRecord<M>[];
  }

  count(): number {
    return this.records.length;
  }

  save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ dim: this.dim, records: this.records }, null, 0));
    fs.renameSync(tmp, this.file);
  }
}
