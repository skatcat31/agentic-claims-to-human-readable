/**
 * AI KB fill.
 *
 * When a claim contains a segment the built-in KB does not define, the
 * OpenAI-compatible endpoint is asked for a definition, the answer is
 * validated, and it is stored as a normal `kb` record. Every way that can go
 * wrong has to be *reported* rather than silently swallowed, so each scenario
 * below reproduces one real misbehaviour (all of them found against a live
 * vLLM endpoint) and asserts on what the caller is told.
 *
 * Scenarios share one KB store and run in order — that is what lets "a second
 * run does nothing" prove idempotency — and one mock endpoint that records
 * every request body, so the prompts themselves can be inspected.
 */

import * as assert from 'assert';
import { VectorStore } from '../../src/vectorstore';
import { ParsedClaim, parse837 } from '../../src/parse837';
import { parseKbChunk } from '../../src/knowledge837';
import { labelClaim, retrieveSegmentSpec, segmentSpecQuery } from '../../src/rag';
import { AIConfig, THINK_END, ensureKbCoverage, extractKbChunk, findKbGaps } from '../../src/aidefinitions';
import { quiet, scratchStore, seedKb, SmokeState, Step } from '../helpers/fixture';
import { aiEndpoint, withServer } from '../helpers/http';
import {
  loopingAiServer,
  notAChatCompletionServer,
  reasoningOnlyAiServer,
  silentAiServer,
  streamingAiServer,
} from '../helpers/ai-mocks';

/** A segment the built-in KB does not define, so only the AI can supply it. */
const TRN_CHUNK =
  'SEG TRN Transmission Information\n' +
  'EL 01 TRN01 Transmission Kind Code :: Kind of transmission (1 = normal, 2 = test).\n' +
  'EL 02 TRN02 Transmission Number :: Unique transmission control number.\n' +
  'EL 03 TRN03 Transmission Date :: Date of transmission (YYYYMMDD).\n' +
  'EL 04 TRN04 Transmission Time :: Time of transmission (HHMM).\n' +
  'EL 05 TRN05 Transmission Kind Qualifier :: 1 = normal, 2 = test, X = unspecified.';

/** A chatty, repeating model: only the client's content cap can stop it. */
const LOOP_DELTA = 'N1, N2, N3, N4, N5, N6, N7, N8, N9, N1, N2, N3, N4, N5, N6, N7, N8, N9, ';

interface AiFillCase {
  /** so a scenario can open its own scratch store */
  state: SmokeState;
  /** the sample claim with the unknown TRN segment spliced in */
  claim: ParsedClaim;
  /** every request body the mock endpoint received, oldest first */
  calls: string[];
  /** config pointing at the streaming mock endpoint */
  config: AIConfig;
  /** the KB store shared by the scenarios, in order */
  store: VectorStore;
}

/** The sample claim with one unknown TRN segment spliced in after ST. */
function claimWithUnknownSegment(raw: string): ParsedClaim {
  const withTrn = raw.replace('ST*837*0001*005010X222~', 'ST*837*0001*005010X222~\nTRN*1*T123*20251119*1045*X~');
  const parsed = parse837(withTrn);
  assert.ok(parsed.segments.some((s) => s.id === 'TRN'), 'claim must contain the unknown TRN segment');
  return parsed;
}

/** A KB store holding the built-in definitions, ready for one scenario. */
async function freshKbStore(c: AiFillCase, name: string, skipSegId?: string): Promise<VectorStore> {
  const store = scratchStore(c.state, name);
  await store.load();
  seedKb(store, skipSegId ? c.state.chunks.filter((chunk) => chunk.segId !== skipSegId) : c.state.chunks);
  return store;
}

/** The `messages` of a recorded chat-completions request body. */
function requestMessages(callBody: string): { content: string }[] {
  return (JSON.parse(callBody) as { messages: { content: string }[] }).messages;
}

/* --- scenarios ---------------------------------------------------------- */

async function fillsTheGap(c: AiFillCase): Promise<void> {
  const gaps = findKbGaps(c.store, c.claim.segments);
  assert.strictEqual(gaps.length, 1, 'exactly one KB gap expected (TRN), got ' + JSON.stringify(gaps.map((g) => g.segId)));
  assert.strictEqual(gaps[0].segId, 'TRN');
  assert.deepStrictEqual(gaps[0].missing, [1, 2, 3, 4, 5]);

  const result = await ensureKbCoverage(c.store, c.claim.segments, c.config, quiet);
  assert.strictEqual(result.disabled, false);
  assert.strictEqual(result.filled.length, 1, 'TRN must be filled from the AI endpoint');
  assert.strictEqual(result.failed.length, 0);
  assert.strictEqual(c.calls.length, 1, 'exactly one AI call');

  const spec = retrieveSegmentSpec(c.store, 'TRN');
  assert.ok(spec, 'TRN spec now retrievable from the KB');
  assert.strictEqual(spec.spec.segId, 'TRN');
  assert.ok(spec.spec.elements[5], 'TRN05 defined');
}

async function labelsFromTheFilledDefinition(c: AiFillCase): Promise<void> {
  labelClaim(c.store, c.claim);
  const trn = c.claim.segments.find((s) => s.id === 'TRN');
  assert.ok(trn, 'the claim should contain the TRN segment');
  assert.ok(
    (trn.elements[0].name ?? '').startsWith('TRN01'),
    'TRN01 labeled from the AI definition: ' + trn.elements[0].name
  );
  assert.ok(!/Element 1$/.test(trn.elements[0].name ?? ''), 'no fallback label left on TRN01');
}

async function promptCarriesNoPhi(c: AiFillCase): Promise<void> {
  const prompt = requestMessages(c.calls[0])[0].content;
  assert.ok(prompt.includes('TRN') && prompt.includes('TRN05'), 'prompt asks for the TRN positions');
  assert.ok(prompt.includes('005010X222'), 'prompt carries the standard version (ST03)');
  assert.ok(!/DOE|JOHN|1234567890|450\.00/.test(prompt), 'prompt must not contain claim values (no PHI)');
}

async function takesTheAnswerNotTheEchoedTemplate(c: AiFillCase): Promise<void> {
  // A reasoning model echoes the requested format while thinking, closes the
  // trace with its answer-separator tag, and only then answers. Extraction has
  // to take the final answer, not the template it echoed on the way there.
  const reasoningTrace =
    'Let me recall the requested format:\n' +
    'SEG TRN <Segment Name>\n' +
    'EL 01 TRN01 <Element Name> :: <one-sentence definition>\n' +
    'That is the template. Composing the answer now:\n' +
    THINK_END +
    '\n```text\n' +
    TRN_CHUNK +
    '\n```';

  const chunk = extractKbChunk(reasoningTrace);
  assert.ok(chunk, 'chunk must be found in a reasoning-trace response');
  assert.ok(
    chunk.startsWith('SEG TRN Transmission Information'),
    'extraction must take the final answer, not the echoed template'
  );
  const spec = parseKbChunk(chunk);
  assert.ok(spec, 'traced chunk must parse');
  assert.strictEqual(Object.keys(spec.elements).length, 5, 'all five TRN positions parsed from the final answer');
}

async function definitionSurvivesReload(c: AiFillCase): Promise<void> {
  c.store.save();
  const reloaded = new VectorStore(c.store.file);
  await reloaded.load();
  assert.ok(retrieveSegmentSpec(reloaded, 'TRN'), 'AI-filled KB chunk survives a reload');
}

async function secondRunIsIdle(c: AiFillCase): Promise<void> {
  const result = await ensureKbCoverage(c.store, c.claim.segments, c.config, quiet);
  assert.strictEqual(result.filled.length, 0, 'no re-fetch when the KB already has the definition');
  assert.strictEqual(c.calls.length, 1, 'still exactly one AI call');
}

async function noEndpointReportsTheGapAndWritesNothing(c: AiFillCase): Promise<void> {
  const store = await freshKbStore(c, 'kb-fill-no-endpoint');
  const result = await ensureKbCoverage(store, c.claim.segments, null, quiet);
  assert.strictEqual(result.disabled, true);
  assert.strictEqual(result.filled.length, 0);
  assert.ok(!retrieveSegmentSpec(store, 'TRN'), 'disabled fill must not add KB records');
}

async function failingEndpointFailsSoft(c: AiFillCase): Promise<void> {
  const store = await freshKbStore(c, 'kb-fill-failing');
  const unreachable: AIConfig = { endpoint: 'http://127.0.0.1:9/v1/chat/completions', model: 'x', timeoutMs: 1500 };
  const result = await ensureKbCoverage(store, c.claim.segments, unreachable, quiet);
  assert.strictEqual(result.disabled, false);
  assert.strictEqual(result.failed.length, 1, 'failure must be reported');
  assert.strictEqual(result.failed[0].segId, 'TRN');
  assert.ok(!retrieveSegmentSpec(store, 'TRN'), 'failed fill must not add KB records');
}

async function disableThinkingAsksTheEndpointToSkipTheTrace(c: AiFillCase): Promise<void> {
  const store = await freshKbStore(c, 'kb-fill-thinking');
  const result = await ensureKbCoverage(store, c.claim.segments, { ...c.config, disableThinking: true }, quiet);
  assert.strictEqual(result.filled.length, 1, 'fill succeeds with disableThinking');
  const lastCall = JSON.parse(c.calls[c.calls.length - 1]) as { chat_template_kwargs?: { enable_thinking?: boolean } };
  assert.strictEqual(
    lastCall.chat_template_kwargs?.enable_thinking,
    false,
    'disableThinking sends chat_template_kwargs.enable_thinking=false'
  );
}

async function upsertReplacesInPlace(c: AiFillCase): Promise<void> {
  // The merge path for a known segment that is missing positions: the record
  // must be replaced, never duplicated.
  const before = c.store.count();
  c.store.upsert({
    claimId: 'kb',
    type: 'kb',
    segId: 'TRN',
    segIndex: 0,
    text: TRN_CHUNK + '\nEL 06 TRN06 Extra :: Later addition.',
    meta: { name: 'Transmission Information', source: 'ai' },
  });
  assert.strictEqual(c.store.count(), before, 'upsert replaces, does not add');
  const stored = c.store.get('kb', 'kb', 'TRN', 0);
  assert.ok(stored, 'the TRN record should exist');
  assert.ok(stored.text.includes('TRN06'), 'upserted text is in place');
}

async function runawayStreamIsStopped(c: AiFillCase): Promise<void> {
  // A degenerate model repeating itself forever must hit the content cap and
  // fail, not hang the request.
  const store = await freshKbStore(c, 'kb-fill-loop');
  await withServer(loopingAiServer(LOOP_DELTA, 700), async (base) => {
    const result = await ensureKbCoverage(
      store,
      c.claim.segments,
      { endpoint: aiEndpoint(base), model: 'loop', timeoutMs: 30000 },
      quiet
    );
    assert.strictEqual(result.failed.length, 1, 'looping response must be reported as a failure');
    assert.strictEqual(result.filled.length, 0);
    assert.ok(!retrieveSegmentSpec(store, 'TRN'), 'looping response must not add KB records');
  });
}

async function longChunkStaysRetrievable(c: AiFillCase): Promise<void> {
  // Regression found against a live endpoint: the model wrote every code as
  // "SV1.01" with a sentence of definition per position, so the `SV1nn` tokens
  // the query leans on were absent and the long chunk was outranked by short
  // ones — the segment kept its "Element N" labels even though the definition
  // was stored. The keyed KB record must still be found, and a score of 1
  // proves the keyed fallback served it rather than the similarity search.
  const guidance = 'Additional coding guidance for this element. '.repeat(6);
  const longChunk =
    'SEG SV1 Professional Service\n' +
    Array.from({ length: 12 }, (_, i) => {
      const position = String(i + 1).padStart(2, '0');
      return 'EL ' + position + ' SV1.' + position + ' Product Service ID ' + (i + 1) + ' :: ' + guidance;
    }).join('\n');

  const store = await freshKbStore(c, 'kb-fill-long-chunk', 'SV1');
  store.upsert({
    claimId: 'kb',
    type: 'kb',
    segId: 'SV1',
    segIndex: 0,
    text: longChunk,
    meta: { name: 'Professional Service', source: 'ai' },
  });

  const surfaced = store.search(segmentSpecQuery('SV1'), { limit: 5, type: 'kb' }).some((h) => h.segId === 'SV1');
  assert.ok(!surfaced, 'test precondition: this chunk must be invisible to the top-5 search');

  const hit = retrieveSegmentSpec(store, 'SV1');
  assert.ok(hit, 'the keyed KB record must still be retrieved');
  assert.strictEqual(hit.spec.segId, 'SV1');
  assert.strictEqual(hit.score, 1, 'score 1 proves the keyed fallback served it, not the search');
  assert.ok(hit.spec.elements[1] && hit.spec.elements[2], 'positions parsed from the stored chunk');

  const claim = parse837(c.claim.raw);
  labelClaim(store, claim);
  const sv1 = claim.segments.find((s) => s.id === 'SV1');
  assert.ok(sv1, 'the claim should contain an SV1 segment');
  assert.ok(
    sv1.elements.every((e) => !/Element \d+$/.test(e.name ?? '')),
    'SV1 must be labeled from the stored chunk, got ' + sv1.elements.map((e) => e.name).join(' | ')
  );
  assert.ok(!retrieveSegmentSpec(store, 'ZZZ'), 'an unknown segment still resolves to nothing');
}

async function reasoningOnlyStreamIsNamed(c: AiFillCase): Promise<void> {
  // vLLM with a thinking checkpoint puts the chain of thought in
  // delta.reasoning and never fills delta.content, which looks exactly like an
  // empty answer. The failure has to name the knob that fixes it.
  const store = await freshKbStore(c, 'kb-fill-reasoning-only');
  await withServer(reasoningOnlyAiServer('Let me think about X12. '.repeat(40)), async (base) => {
    const result = await ensureKbCoverage(
      store,
      c.claim.segments,
      { endpoint: aiEndpoint(base), model: 'think', timeoutMs: 5000 },
      quiet
    );
    assert.strictEqual(result.filled.length, 0, 'a reasoning-only response fills nothing');
    assert.strictEqual(result.failed.length, 1, 'a reasoning-only response is reported as a failure');
    assert.ok(/AI_ENABLE_THINKING=0/.test(result.failed[0].error), 'the failure names the knob: ' + result.failed[0].error);
    assert.ok(!retrieveSegmentSpec(store, 'TRN'), 'a reasoning-only response must not add KB records');
  });
}

async function thinkingTimeoutIsNamed(c: AiFillCase): Promise<void> {
  // A model still thinking when the clock runs out aborts mid-stream rather
  // than ending it empty: the report must say it timed out and name the knob,
  // not just "This operation was aborted".
  const store = await freshKbStore(c, 'kb-fill-timeout');
  await withServer(silentAiServer('Thinking about X12... '), async (base) => {
    const result = await ensureKbCoverage(
      store,
      c.claim.segments,
      { endpoint: aiEndpoint(base), model: 'slow', timeoutMs: 800 },
      quiet
    );
    assert.strictEqual(result.filled.length, 0, 'a request that never answers fills nothing');
    assert.strictEqual(result.failed.length, 1, 'a request that never answers is reported as a failure');
    assert.ok(/timed out after 800ms/.test(result.failed[0].error), 'the failure reports the timeout: ' + result.failed[0].error);
    assert.ok(/AI_ENABLE_THINKING=0/.test(result.failed[0].error), 'and the knob that avoids it: ' + result.failed[0].error);
    assert.ok(!retrieveSegmentSpec(store, 'TRN'), 'a timed-out request must not add KB records');
  });
}

async function responseThatIsNotACompletionIsNamed(c: AiFillCase): Promise<void> {
  // A proxy in front of the model can answer 200 + application/json with its
  // own error envelope: `choices` present but not an array, no message, no
  // content anywhere. The client reads that as an answer that never came - it
  // must not read it as a property of a shape it assumed was there.
  const store = await freshKbStore(c, 'kb-fill-not-a-completion');
  await withServer(notAChatCompletionServer(), async (base) => {
    const result = await ensureKbCoverage(
      store,
      c.claim.segments,
      { endpoint: aiEndpoint(base), model: 'proxy', timeoutMs: 5000 },
      quiet
    );
    assert.strictEqual(result.filled.length, 0, 'a response that is not a chat completion fills nothing');
    assert.strictEqual(result.failed.length, 1, 'and it is reported as a failure, not a crash');
    assert.ok(/no message content/.test(result.failed[0].error), 'naming what was missing: ' + result.failed[0].error);
    assert.ok(!retrieveSegmentSpec(store, 'TRN'), 'a non-completion response must not add KB records');
  });
}

/** What a well-behaved model wraps its answer in. */
function fencedAnswer(chunk: string): string {
  return 'Here you go:\n```\n' + chunk + '\n```';
}

/**
 * The scenarios, in order. They share one KB store, and that order is part of
 * what they prove: a fill, then a no-op re-run, then the failure modes. Their
 * titles are printed as this step's summary, so the line the suite reports is
 * generated by what it actually exercises.
 */
const SCENARIOS: { title: string; run: (c: AiFillCase) => Promise<void> }[] = [
  { title: 'gap detect', run: fillsTheGap },
  { title: 'AI labels', run: labelsFromTheFilledDefinition },
  { title: 'no PHI in prompt', run: promptCarriesNoPhi },
  { title: 'reasoning trace', run: takesTheAnswerNotTheEchoedTemplate },
  { title: 'persist', run: definitionSurvivesReload },
  { title: 'idempotent', run: secondRunIsIdle },
  { title: 'no endpoint', run: noEndpointReportsTheGapAndWritesNothing },
  { title: 'fail-soft', run: failingEndpointFailsSoft },
  { title: 'not a completion', run: responseThatIsNotACompletionIsNamed },
  { title: 'disableThinking', run: disableThinkingAsksTheEndpointToSkipTheTrace },
  { title: 'upsert', run: upsertReplacesInPlace },
  { title: 'content cap', run: runawayStreamIsStopped },
  { title: 'keyed retrieval fallback', run: longChunkStaysRetrievable },
  { title: 'reasoning-only stream', run: reasoningOnlyStreamIsNamed },
  { title: 'thinking timeout', run: thinkingTimeoutIsNamed },
];

export const step: Step = {
  id: '9',
  async run(state) {
    const calls: string[] = [];
    const store = scratchStore(state, 'kb-fill');
    await store.load();
    seedKb(store, state.chunks);

    await withServer(streamingAiServer(fencedAnswer(TRN_CHUNK), calls), async (base) => {
      const c: AiFillCase = {
        state,
        claim: claimWithUnknownSegment(state.raw),
        calls,
        config: { endpoint: aiEndpoint(base), model: 'mock-model', timeoutMs: 5000 },
        store,
      };
      for (const scenario of SCENARIOS) await scenario.run(c);
    });

    return 'AI KB fill (' + SCENARIOS.length + ' scenarios: ' + SCENARIOS.map((s) => s.title).join(', ') + ')';
  },
};
