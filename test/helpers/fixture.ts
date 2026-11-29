/**
 * State shared by the smoke steps, and the shape a step has to have.
 *
 * Steps run in the order the runner lists them and share one scratch vector
 * DB. Anything else a step needs — a mock AI endpoint, an HTTP reply — it
 * builds for itself, so each file can be read on its own. Paths registered
 * with `track()` are deleted when the run ends.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { OPENAPI_FILE } from '../../src/paths';
import { VectorStore } from '../../src/vectorstore';
import { KbChunk, kbChunks } from '../../src/knowledge837';
import { LabelStats } from '../../src/rag';
import { ParsedSegment } from '../../src/parse837';
import { loadLabeledClaim } from '../../src/services/claims';
import { SAMPLES_DIR } from '../../src/paths';

/** The shape of the OpenAPI document, narrowed to what the steps inspect. */
export interface OpenApiSpec {
  openapi: string;
  paths: Record<string, Record<string, unknown>>;
}

/** The OpenAPI document as it ships in the repo (step 8 checks the dist copy). */
export function openApiSpec(): OpenApiSpec {
  return JSON.parse(fs.readFileSync(OPENAPI_FILE, 'utf8')) as OpenApiSpec;
}

/**
 * A file the build must place in `dist/` by hand — `tsc` only emits .js, so
 * the OpenAPI document and the browser assets are copied by
 * scripts/build-copy.js. Steps run from `dist/test/steps`, so the build
 * directory is resolved here once instead of as `..` arithmetic per step.
 */
export function builtFile(...segments: string[]): string {
  return path.join(__dirname, '..', '..', ...segments);
}

export interface SmokeState {
  /** the 33-segment 837P sample every step starts from */
  readonly raw: string;
  /** every segment the built-in knowledge base defines */
  readonly chunks: KbChunk[];
  /** scratch directory for this run, deleted at the end */
  readonly tmpDir: string;
  /** the vector DB shared by the RAG, ingest, HTML and summary steps */
  readonly store: VectorStore;
  /** register a path for deletion when the run ends */
  track(target: string): void;
  /** delete everything registered (the runner calls this in a finally) */
  clean(): void;
}

/**
 * One step of the suite.
 *
 * `run` returns the text printed after `ok 7 - `, so the suite's stdout is
 * exactly the list of behaviors it proves.
 */
export interface Step {
  /** printed as `ok <id> - ...`; steps reported under one number use '11a' */
  readonly id: string;
  run(state: SmokeState): Promise<string>;
}

export function createState(): SmokeState {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '837-smoke-'));
  const tracked: string[] = [tmpDir];
  return {
    raw: fs.readFileSync(path.join(SAMPLES_DIR, 'sample-837.txt'), 'utf8'),
    chunks: kbChunks(),
    tmpDir,
    store: new VectorStore(path.join(tmpDir, 'vectorstore.json')),
    track: (target: string) => {
      tracked.push(target);
    },
    clean: () => {
      for (const target of tracked) fs.rmSync(target, { recursive: true, force: true });
    },
  };
}

/** A fresh vector DB living in this run's scratch directory. */
export function scratchStore(state: SmokeState, name: string): VectorStore {
  const file = path.join(state.tmpDir, name);
  state.track(file);
  return new VectorStore(file);
}

/** Put the built-in KB into a store so RAG has something to retrieve. */
export function seedKb(store: VectorStore, chunks: KbChunk[]): void {
  for (const c of chunks) {
    store.add({ claimId: 'kb', type: 'kb', segId: c.segId, segIndex: 0, text: c.text, meta: { name: c.name } });
  }
}

/** Load and label a stored claim — the same path the summary/export routes take. */
export function loadLabeled(
  store: VectorStore,
  claimId: string
): { segments: ParsedSegment[]; stats: LabelStats } {
  const labeled = loadLabeledClaim(store, claimId);
  assert.ok(labeled, 'claim ' + claimId + ' should load and label from the vector DB');
  return labeled;
}

/** The KB-fill progress callback, when a step does not care about the narration. */
export const quiet = (): void => {};
