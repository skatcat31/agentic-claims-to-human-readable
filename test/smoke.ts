/**
 * End-to-end smoke test: parser, KB round-trip, RAG retrieval accuracy,
 * vector-DB persistence, RAG labeling, the generated HTML, the AI KB fill,
 * the route table against openapi.json, every HTTP route and its error
 * replies, and the claims README.md makes (source anchors, KB size, zero
 * runtime dependencies).
 *
 * Run with: npm run build && node dist/test/smoke.js
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { builtinModules } from 'module';
import { VectorStore } from '../src/vectorstore';
import { parse837 } from '../src/parse837';
import { kbChunks, parseKbChunk } from '../src/knowledge837';
import { retrieveSegmentSpec, labelClaim } from '../src/rag';
import { buildClaimSummary } from '../src/summary';
import { findKbGaps, ensureKbCoverage, extractKbChunk } from '../src/aidefinitions';
import { buildHtml } from '../src/generate';
import { ensureVendor } from '../src/vendor';
import { SAMPLES_DIR, VENDOR_DIR, OPENAPI_FILE, ROOT } from '../src/paths';
import { createRouter, toOpenApiPath } from '../src/routes';
import { loadLabeledClaim } from '../src/services/claims';
import { seedKnowledgeBase } from '../src/store';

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

async function main(): Promise<void> {
  const raw = fs.readFileSync(path.join(SAMPLES_DIR, 'sample-837.txt'), 'utf8');

  // 1. Parser
  const parsed = parse837(raw);
  assert.strictEqual(parsed.segmentCount, 33, 'expected 33 segments, got ' + parsed.segmentCount);
  assert.strictEqual(parsed.segments[0].id, 'ISA');
  assert.strictEqual(parsed.segments[0].elements.length, 15, 'ISA should have 15 elements');
  assert.strictEqual(parsed.segments[3].id, 'BHT');
  assert.strictEqual(parsed.segments[3].elements[1].display, '1', 'BHT02 = claim type 1');
  console.log('ok 1 - parser (' + parsed.segmentCount + ' segments, ISA padded to 15 elements)');

  // 2. KB round-trip
  const chunks = kbChunks();
  assert.ok(chunks.length >= 30, 'expected a substantial KB, got ' + chunks.length);
  for (const c of chunks) {
    const spec = parseKbChunk(c.text);
    assert.ok(spec && spec.segId === c.segId, 'KB round-trip failed for ' + c.segId);
    assert.strictEqual(Object.keys(spec!.elements).length, c.text.split('\n').length - 1);
  }
  console.log('ok 2 - KB round-trip (' + chunks.length + ' chunk specs)');

  // 3. RAG retrieval accuracy
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '837-'));
  const store = new VectorStore(path.join(tmp, 'vectorstore.json'));
  for (const c of chunks) {
    store.add({ claimId: 'kb', type: 'kb', segId: c.segId, segIndex: 0, text: c.text });
  }
  let ok = 0;
  for (const c of chunks) {
    const hit = retrieveSegmentSpec(store, c.segId);
    if (hit && hit.spec.segId === c.segId) ok++;
  }
  assert.ok(ok >= chunks.length - 2, 'RAG retrieval accuracy too low: ' + ok + '/' + chunks.length);
  console.log('ok 3 - RAG retrieval ' + ok + '/' + chunks.length + ' segment specs retrieved');

  // 4. Ingest + persistence + reload + RAG labeling
  parsed.segments.forEach((seg) => {
    store.add({ claimId: 'TEST', type: 'seg', segId: seg.id, segIndex: seg.index, text: seg.raw });
  });
  store.save();

  const reloaded = new VectorStore(path.join(tmp, 'vectorstore.json'));
  await reloaded.load();
  const segs = reloaded.byClaim('TEST', 'seg');
  assert.strictEqual(segs.length, 33, 'claim segments should survive a round-trip');

  // the same loader the GET /api/claims/:claimId/summary and /export routes run
  const labeled = loadLabeledClaim(reloaded, 'TEST');
  assert.ok(labeled, 'claim should load and label from the vector DB');
  const { segments, stats } = labeled;
  assert.ok(stats.labeledElements > 100, 'expected most elements labeled, got ' + stats.labeledElements);
  const bht = segments.find((s) => s.id === 'BHT');
  assert.ok(bht && bht.elements[1].name === 'BHT02 Claim Type Code', 'BHT02 should be labeled via RAG');
  console.log('ok 4 - ingest + persistence + label (' + stats.labeledElements + '/' + stats.totalElements + ' labeled)');

  // 5. Static HTML generation
  await ensureVendor(VENDOR_DIR);
  const html = buildHtml({ claimId: 'TEST', generatedAt: new Date().toISOString(), segments, stats });
  assert.ok(html.includes('window.__CLAIM__ = {'), 'claim payload must be inlined');
  assert.ok(html.includes('max-width: 1200px'), 'page must be capped at 1200px');
  assert.ok(html.includes('el-hl') && html.includes('data-key'), 'hover highlight wiring must be present');
  assert.ok(html.includes('BHT02 Claim Type Code'), 'RAG labels must be in the payload');
  assert.ok(html.includes('createRoot'), 'React bundle must be baked in');
  // Exactly three closing script tags: react, react-dom, and the app payload.
  // (Opening `<script>` strings inside a bundle are legal and don't end the inline script.)
  assert.strictEqual(html.split('</script>').length - 1, 3, 'expected exactly 3 inline scripts');

  const m = html.match(/^window\.__CLAIM__ = (.+);$/m);
  assert.ok(m, 'payload line not found');
  const payload = JSON.parse(m![1]) as Payload;
  assert.strictEqual(payload.segmentCount, 33);
  const keys = new Set<string>();
  for (const s of payload.segments) {
    for (const e of s.elements) {
      assert.ok(!keys.has(e.key), 'duplicate element key ' + e.key);
      keys.add(e.key);
    }
  }
  console.log(
    'ok 5 - static HTML (' +
      Math.round(html.length / 1024) +
      ' KB self-contained, ' +
      payload.elementCount +
      ' fields, all keys unique)'
  );

  // 6. Raw-claim reconstruction (what GET /api/claims/:id/raw returns)
  const rawRebuilt = segs.map((r) => r.text).join('~') + '~';
  const reparsed = parse837(rawRebuilt);
  assert.strictEqual(reparsed.segmentCount, 33, 'reconstructed raw must re-parse to 33 segments');
  assert.deepStrictEqual(
    reparsed.segments.map((s) => s.id),
    segments.map((s) => s.id),
    'segment order must survive the raw round-trip'
  );
  console.log(
    'ok 6 - raw reconstruction (' +
      reparsed.segmentCount +
      ' segments, ' +
      rawRebuilt.length +
      ' chars)'
  );

  // 7. Claim summary (plain English, full + de-identified)
  const full = buildClaimSummary(segments, { deidentify: false });
  assert.ok(full.text.includes('JOHN DOE') && full.text.includes('JANE DOE'), 'full summary must name the patients');
  assert.ok(full.text.includes('$450.00') && full.text.includes('$300.00'), 'full summary must state the billed amounts');
  assert.ok(full.text.includes('99213') && full.text.includes('99214'), 'full summary must include the service codes');
  assert.strictEqual(full.standard, '005010X222', 'standard must come from ST03');
  assert.ok(full.text.includes('(standard 005010X222)'), 'standard must be surfaced in the text');
  assert.strictEqual(full.totalBilled, 750, 'total billed must be 450 + 300');
  assert.ok(!full.usedElements.some((e) => e.startsWith('N3') || e.startsWith('N4')), 'summary must never use addresses');
  const deid = buildClaimSummary(segments, { deidentify: true });
  assert.ok(!deid.text.includes('DOE') && !deid.text.includes('SMITH'), 'de-identified summary must not contain names');
  assert.ok(!deid.text.includes('2025-11-19') && !deid.text.includes('1234567890'), 'de-identified summary must not contain dates or claim numbers');
  assert.ok(deid.text.includes('$450.00') && deid.text.includes('99213'), 'de-identified summary must keep amounts and service codes');
  assert.ok(deid.redactions.length >= 3, 'de-identified summary must report its redactions');
  console.log('ok 7 - claim summary (plain English + de-identified variant)');

  // 8. OpenAPI spec (source file + build copy in dist/)
  const spec = JSON.parse(fs.readFileSync(OPENAPI_FILE, 'utf8'));
  assert.strictEqual(spec.openapi, '3.0.3', 'expected OpenAPI 3.0.3');
  for (const p of ['/', '/api/claims', '/api/claims/{claimId}', '/api/claims/{claimId}/raw', '/api/claims/{claimId}/summary', '/api/claims/{claimId}/export', '/files/{name}', '/api/search', '/healthz', '/openapi.json']) {
    assert.ok(spec.paths && spec.paths[p], 'spec is missing path ' + p);
  }
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'openapi.json')), 'build must copy openapi.json into dist/');
  console.log('ok 8 - OpenAPI spec (' + Object.keys(spec.paths).length + ' paths, dist copy present)');

  // 9. AI KB fill (gap detection + mock OpenAI-compatible endpoint)
  const TRN_CHUNK =
    'SEG TRN Transmission Information\n' +
    'EL 01 TRN01 Transmission Kind Code :: Kind of transmission (1 = normal, 2 = test).\n' +
    'EL 02 TRN02 Transmission Number :: Unique transmission control number.\n' +
    'EL 03 TRN03 Transmission Date :: Date of transmission (YYYYMMDD).\n' +
    'EL 04 TRN04 Transmission Time :: Time of transmission (HHMM).\n' +
    'EL 05 TRN05 Transmission Kind Qualifier :: 1 = normal, 2 = test, X = unspecified.';
  const aiCalls: string[] = [];
  const aiServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      aiCalls.push(body);
      const aiContent = 'Here you go:\n```\n' + TRN_CHUNK + '\n```';
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { role: 'assistant' } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: aiContent.slice(0, 40) } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: aiContent.slice(40) } }] }) + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise<void>((resolve) => aiServer.listen(0, '127.0.0.1', () => resolve()));
  const aiPort = (aiServer.address() as { port: number }).port;
  const aiCfg = { endpoint: 'http://127.0.0.1:' + aiPort + '/v1/chat/completions', model: 'mock-model', timeoutMs: 5000 };
  const quiet = (): void => {};

  // a claim containing a segment the KB does not know (TRN)
  const trnText = raw.replace('ST*837*0001*005010X222~', 'ST*837*0001*005010X222~\nTRN*1*T123*20251119*1045*X~');
  const parsedTrn = parse837(trnText);
  assert.ok(parsedTrn.segments.some((s) => s.id === 'TRN'), 'claim must contain the unknown TRN segment');

  const fillStoreFile = path.join(os.tmpdir(), 'smoke-kb-fill-' + Date.now() + '.json');
  const fillStore = new VectorStore(fillStoreFile);
  await fillStore.load();
  for (const c of kbChunks())
    fillStore.add({ claimId: 'kb', type: 'kb', segId: c.segId, segIndex: 0, text: c.text, meta: { name: c.name } });

  const gaps = findKbGaps(fillStore, parsedTrn.segments);
  assert.strictEqual(gaps.length, 1, 'exactly one KB gap expected (TRN), got ' + JSON.stringify(gaps.map((g) => g.segId)));
  assert.strictEqual(gaps[0].segId, 'TRN');
  assert.deepStrictEqual(gaps[0].missing, [1, 2, 3, 4, 5]);

  const r1 = await ensureKbCoverage(fillStore, parsedTrn.segments, aiCfg, quiet);
  assert.strictEqual(r1.disabled, false);
  assert.strictEqual(r1.filled.length, 1, 'TRN must be filled from the AI endpoint');
  assert.strictEqual(r1.failed.length, 0);
  assert.strictEqual(aiCalls.length, 1, 'exactly one AI call');
  const promptBody = (JSON.parse(aiCalls[0]) as { messages: { content: string }[] }).messages[0].content;
  assert.ok(promptBody.includes('TRN') && promptBody.includes('TRN05'), 'prompt asks for the TRN positions');
  assert.ok(promptBody.includes('005010X222'), 'prompt carries the standard version (ST03)');
  assert.ok(!/DOE|JOHN|1234567890|450\.00/.test(promptBody), 'prompt must not contain claim values (no PHI)');

  // extractKbChunk must survive a reasoning-model response: a chain of
  // thought that echoes the format, then the closing answer-separator tag,
  // then the real chunk (wrapped in a code fence)
  const THINK_END = String.fromCharCode(92) + 'r/ending';
  const reasoningTrace =
    'Let me recall the requested format:\n' +
    'SEG TRN <Segment Name>\n' +
    'EL 01 TRN01 <Element Name> :: <one-sentence definition>\n' +
    'That is the template. Composing the answer now:\n' +
    THINK_END + '\n' +
    '```text\n' +
    TRN_CHUNK +
    '\n```';
  const traced = extractKbChunk(reasoningTrace);
  assert.ok(traced !== null, 'chunk must be found in a reasoning-trace response');
  assert.ok(traced.startsWith('SEG TRN Transmission Information'), 'extraction must take the final answer, not the echoed template');
  const tracedSpec = parseKbChunk(traced);
  assert.ok(tracedSpec, 'traced chunk must parse');
  assert.strictEqual(Object.keys(tracedSpec.elements).length, 5, 'all five TRN positions parsed from the final answer');

  const trnSpec = retrieveSegmentSpec(fillStore, 'TRN');
  assert.ok(trnSpec && trnSpec.spec.segId === 'TRN', 'TRN spec now retrievable from the KB');
  assert.ok(trnSpec!.spec.elements[5], 'TRN05 defined');

  labelClaim(fillStore, parsedTrn);
  const trnSeg = parsedTrn.segments.find((s) => s.id === 'TRN')!;
  assert.ok((trnSeg.elements[0].name ?? '').startsWith('TRN01'), 'TRN01 labeled from the AI definition: ' + trnSeg.elements[0].name);
  assert.ok(!/Element 1$/.test(trnSeg.elements[0].name ?? ''), 'no fallback label left on TRN01');

  // persisted round-trip
  fillStore.save();
  const refillStore = new VectorStore(fillStoreFile);
  await refillStore.load();
  assert.ok(retrieveSegmentSpec(refillStore, 'TRN'), 'AI-filled KB chunk survives a reload');

  // idempotent: second run finds no gaps, no extra AI call
  const r2 = await ensureKbCoverage(fillStore, parsedTrn.segments, aiCfg, quiet);
  assert.strictEqual(r2.filled.length, 0, 'no re-fetch when the KB already has the definition');
  assert.strictEqual(aiCalls.length, 1, 'still exactly one AI call');

  // disabled (no endpoint): reports the gap, changes nothing, does not throw
  const gapStore2File = path.join(os.tmpdir(), 'smoke-kb-fill2-' + Date.now() + '.json');
  const gapStore2 = new VectorStore(gapStore2File);
  await gapStore2.load();
  for (const c of kbChunks())
    gapStore2.add({ claimId: 'kb', type: 'kb', segId: c.segId, segIndex: 0, text: c.text, meta: { name: c.name } });
  const r3 = await ensureKbCoverage(gapStore2, parsedTrn.segments, null, quiet);
  assert.strictEqual(r3.disabled, true);
  assert.strictEqual(r3.filled.length, 0);
  assert.ok(!retrieveSegmentSpec(gapStore2, 'TRN'), 'disabled fill must not add KB records');

  // failing endpoint: graceful failure, KB untouched
  const r4 = await ensureKbCoverage(gapStore2, parsedTrn.segments, { endpoint: 'http://127.0.0.1:9/v1/chat/completions', model: 'x', timeoutMs: 1500 }, quiet);
  assert.strictEqual(r4.disabled, false);
  assert.strictEqual(r4.failed.length, 1, 'failure must be reported');
  assert.strictEqual(r4.failed[0].segId, 'TRN');
  assert.ok(!retrieveSegmentSpec(gapStore2, 'TRN'), 'failed fill must not add KB records');

  // disableThinking must add the vLLM/Qwen3 chat_template_kwargs body field
  const r5 = await ensureKbCoverage(gapStore2, parsedTrn.segments, { ...aiCfg, disableThinking: true }, quiet);
  assert.strictEqual(r5.filled.length, 1, 'fill succeeds with disableThinking');
  const body2 = JSON.parse(aiCalls[aiCalls.length - 1]) as { chat_template_kwargs?: { enable_thinking?: boolean } };
  assert.strictEqual(body2.chat_template_kwargs?.enable_thinking, false, 'disableThinking sends chat_template_kwargs.enable_thinking=false');

  // a degenerate looping response (far beyond the content cap) must fail fast, not hang
  const loopServer = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    let i = 0;
    const t = setInterval(() => {
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'N1, N2, N3, N4, N5, N6, N7, N8, N9, N1, N2, N3, N4, N5, N6, N7, N8, N9, ' } }] }) + '\n\n');
      if (++i >= 700) {
        res.write('data: [DONE]\n\n');
        res.end();
        clearInterval(t);
      }
    }, 5);
  });
  await new Promise<void>((resolve) => loopServer.listen(0, '127.0.0.1', () => resolve()));
  const loopPort = (loopServer.address() as { port: number }).port;
  const gapStore3File = path.join(os.tmpdir(), 'smoke-kb-fill3-' + Date.now() + '.json');
  const gapStore3 = new VectorStore(gapStore3File);
  await gapStore3.load();
  for (const c of kbChunks())
    gapStore3.add({ claimId: 'kb', type: 'kb', segId: c.segId, segIndex: 0, text: c.text, meta: { name: c.name } });
  const r6 = await ensureKbCoverage(gapStore3, parsedTrn.segments, { endpoint: 'http://127.0.0.1:' + loopPort + '/v1/chat/completions', model: 'loop', timeoutMs: 30000 }, quiet);
  assert.strictEqual(r6.failed.length, 1, 'looping response must be reported as a failure');
  assert.strictEqual(r6.filled.length, 0);
  assert.ok(!retrieveSegmentSpec(gapStore3, 'TRN'), 'looping response must not add KB records');
  loopServer.close();

  // upsert replaces in place (the merge path for a known segment missing positions)
  const before = fillStore.count();
  fillStore.upsert({
    claimId: 'kb',
    type: 'kb',
    segId: 'TRN',
    segIndex: 0,
    text: TRN_CHUNK + '\nEL 06 TRN06 Extra :: Later addition.',
    meta: { name: 'Transmission Information', source: 'ai' },
  });
  assert.strictEqual(fillStore.count(), before, 'upsert replaces, does not add');
  assert.ok(fillStore.get('kb', 'kb', 'TRN', 0)!.text.includes('TRN06'), 'upserted text is in place');

  // Regression (found against a live endpoint): the model returned SV1 with
  // every code written "SV1.01" and a sentence of definition per position, so
  // none of the SV1nn tokens the query leans on were in the chunk text and
  // the long chunk was outranked by short ones — the segment kept its
  // "Element N" labels even though the definition was stored. The keyed KB
  // record must still be found, and score 1 proves the fallback served it.
  const longChunkLines: string[] = [];
  for (let i = 1; i <= 12; i++)
    longChunkLines.push(
      'EL ' +
        String(i).padStart(2, '0') +
        ' SV1.' +
        String(i).padStart(2, '0') +
        ' Product Service ID ' +
        i +
        ' :: ' +
        'Additional coding guidance for this element. '.repeat(6)
    );
  const longChunk = 'SEG SV1 Professional Service\n' + longChunkLines.join('\n');
  const longFile = path.join(os.tmpdir(), 'smoke-longchunk-' + Date.now() + '.json');
  const longStore = new VectorStore(longFile);
  await longStore.load();
  for (const c of kbChunks())
    if (c.segId !== 'SV1')
      longStore.add({ claimId: 'kb', type: 'kb', segId: c.segId, segIndex: 0, text: c.text, meta: { name: c.name } });
  longStore.upsert({
    claimId: 'kb',
    type: 'kb',
    segId: 'SV1',
    segIndex: 0,
    text: longChunk,
    meta: { name: 'Professional Service', source: 'ai' },
  });
  const sv1Query = 'SEG SV1 SV1 ' + Array.from({ length: 12 }, (_, i) => 'SV1' + String(i + 1).padStart(2, '0')).join(' ');
  const surfaced = longStore.search(sv1Query, { limit: 5, type: 'kb' }).some((h) => h.segId === 'SV1');
  assert.ok(!surfaced, 'test precondition: this chunk must be invisible to the top-5 search');
  const viaKey = retrieveSegmentSpec(longStore, 'SV1');
  assert.ok(viaKey && viaKey.spec.segId === 'SV1', 'the keyed KB record must still be retrieved');
  assert.strictEqual(viaKey!.score, 1, 'score 1 proves the keyed fallback served it, not the search');
  assert.ok(viaKey!.spec.elements[1] && viaKey!.spec.elements[2], 'positions parsed from the stored chunk');
  const longParsed = parse837(trnText);
  labelClaim(longStore, longParsed);
  const sv1Seg = longParsed.segments.find((s) => s.id === 'SV1')!;
  assert.ok(
    sv1Seg.elements.every((e) => !/Element \d+$/.test(e.name ?? '')),
    'SV1 must be labeled from the stored chunk, got ' + sv1Seg.elements.map((e) => e.name).join(' | ')
  );
  assert.ok(!retrieveSegmentSpec(longStore, 'ZZZ'), 'an unknown segment still resolves to nothing');

  // A reasoning-only stream (vLLM + a thinking checkpoint puts the chain of
  // thought in delta.reasoning, never in delta.content) must fail in a way
  // that names the knob which fixes it.
  const thinkServer = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { reasoning: 'Let me think about X12. '.repeat(40) } }] }) + '\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  await new Promise<void>((resolve) => thinkServer.listen(0, '127.0.0.1', () => resolve()));
  const thinkFile = path.join(os.tmpdir(), 'smoke-kb-fill4-' + Date.now() + '.json');
  const thinkStore = new VectorStore(thinkFile);
  await thinkStore.load();
  for (const c of kbChunks())
    thinkStore.add({ claimId: 'kb', type: 'kb', segId: c.segId, segIndex: 0, text: c.text, meta: { name: c.name } });
  const r7 = await ensureKbCoverage(
    thinkStore,
    parsedTrn.segments,
    { endpoint: 'http://127.0.0.1:' + (thinkServer.address() as { port: number }).port + '/v1/chat/completions', model: 'think', timeoutMs: 5000 },
    quiet
  );
  assert.strictEqual(r7.filled.length, 0, 'a reasoning-only response fills nothing');
  assert.strictEqual(r7.failed.length, 1, 'a reasoning-only response is reported as a failure');
  assert.ok(/AI_ENABLE_THINKING=0/.test(r7.failed[0].error), 'the failure names the knob: ' + r7.failed[0].error);
  assert.ok(!retrieveSegmentSpec(thinkStore, 'TRN'), 'a reasoning-only response must not add KB records');
  thinkServer.close();

  // A thinking model that is still thinking when the clock runs out aborts
  // mid-stream rather than ending the stream empty: the failure must report
  // the timeout and the knob, not a bare "This operation was aborted".
  const slowServer = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const t = setInterval(() => {
      if (res.destroyed) {
        clearInterval(t);
        return;
      }
      try {
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: 'Thinking about X12... ' } }] }) + '\n\n');
      } catch {
        clearInterval(t);
      }
    }, 50);
  });
  await new Promise<void>((resolve) => slowServer.listen(0, '127.0.0.1', () => resolve()));
  const slowFile = path.join(os.tmpdir(), 'smoke-kb-fill5-' + Date.now() + '.json');
  const slowStore = new VectorStore(slowFile);
  await slowStore.load();
  for (const c of kbChunks())
    slowStore.add({ claimId: 'kb', type: 'kb', segId: c.segId, segIndex: 0, text: c.text, meta: { name: c.name } });
  const r8 = await ensureKbCoverage(
    slowStore,
    parsedTrn.segments,
    { endpoint: 'http://127.0.0.1:' + (slowServer.address() as { port: number }).port + '/v1/chat/completions', model: 'slow', timeoutMs: 800 },
    quiet
  );
  assert.strictEqual(r8.filled.length, 0, 'a request that never answers fills nothing');
  assert.strictEqual(r8.failed.length, 1, 'a request that never answers is reported as a failure');
  assert.ok(/timed out after 800ms/.test(r8.failed[0].error), 'the failure reports the timeout: ' + r8.failed[0].error);
  assert.ok(/AI_ENABLE_THINKING=0/.test(r8.failed[0].error), 'and the knob that avoids it: ' + r8.failed[0].error);
  assert.ok(!retrieveSegmentSpec(slowStore, 'TRN'), 'a timed-out request must not add KB records');
  slowServer.close();

  aiServer.close();
  fs.rmSync(fillStoreFile, { force: true });
  fs.rmSync(gapStore2File, { force: true });
  fs.rmSync(gapStore3File, { force: true });
  fs.rmSync(longFile, { force: true });
  fs.rmSync(thinkFile, { force: true });
  fs.rmSync(slowFile, { force: true });
  console.log(
    'ok 9 - AI KB fill (gap detect, mock AI, validate, upsert, idempotent, fail-soft, disableThinking, ' +
      'content cap, keyed retrieval fallback, reasoning-only stream, thinking timeout)'
  );

  // 10. Route table <-> OpenAPI spec: they must describe the same API
  const routes = createRouter().list();
  const fromRouter = new Set(routes.map((r) => r.method + ' ' + toOpenApiPath(r.path)));
  const specPaths = spec.paths as Record<string, Record<string, unknown>>;
  const fromSpec = new Set(
    Object.keys(specPaths).flatMap((p) =>
      Object.keys(specPaths[p])
        .filter((k) => ['get', 'post', 'put', 'delete', 'patch'].includes(k))
        .map((k) => k.toUpperCase() + ' ' + p)
    )
  );
  const undocumented = [...fromRouter].filter((x) => !fromSpec.has(x));
  const nonexistent = [...fromSpec].filter((x) => !fromRouter.has(x));
  assert.ok(!undocumented.length, 'routes missing from openapi.json: ' + undocumented.join(', '));
  assert.ok(!nonexistent.length, 'openapi.json documents routes that do not exist: ' + nonexistent.join(', '));
  assert.ok(
    routes.every((r) => r.summary.trim().length > 0),
    'every route needs a summary'
  );
  console.log('ok 10 - route table matches openapi.json (' + fromRouter.size + ' routes, both directions)');

  // 11. HTTP layer end to end: run the real router against a scratch vector
  //     DB + output dir and exercise every route, error replies included.
  const httpTmp = fs.mkdtempSync(path.join(os.tmpdir(), '837-http-'));
  const httpOut = path.join(httpTmp, 'output');
  const httpStore = new VectorStore(path.join(httpTmp, 'vectorstore.json'));
  await httpStore.load();
  seedKnowledgeBase(httpStore);
  const api = http.createServer(createRouter({ db: httpStore, outputDir: httpOut }).asHandler());
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', () => resolve()));
  const base = 'http://127.0.0.1:' + (api.address() as { port: number }).port;

  interface Reply {
    status: number;
    body: Record<string, unknown>;
    text: string;
    allow: string;
  }
  const call = async (
    p: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string }
  ): Promise<Reply> => {
    const r = await fetch(base + p, init);
    const text = await r.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* HTML replies are checked as text instead */
    }
    return { status: r.status, body, text, allow: r.headers.get('allow') ?? '' };
  };
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const json = { 'Content-Type': 'application/json' };
  const text = { 'Content-Type': 'text/plain' };

  // app routes
  assert.strictEqual((await call('/healthz')).body.ok, true, 'healthz reports ok');
  assert.ok((await call('/')).text.includes('EDI 837 RAG Server'), 'index page renders');
  assert.strictEqual((await call('/openapi.json')).body.openapi, '3.0.3', 'spec is served');

  // replies the router owns
  assert.strictEqual((await call('/nope')).status, 404, 'unknown path -> 404');
  const wrongMethod = await call('/healthz', { method: 'PUT' });
  assert.strictEqual(wrongMethod.status, 405, 'known path, wrong method -> 405');
  assert.strictEqual(wrongMethod.allow, 'GET', '405 carries an Allow header');
  assert.strictEqual((await call('/healthz', { method: 'HEAD' })).status, 200, 'HEAD is served by the GET route');
  assert.strictEqual((await call('/api/search')).status, 400, 'search needs ?q=');
  assert.strictEqual((await call('/files/notes.txt')).status, 400, 'only .html is served');
  assert.strictEqual((await call('/files/claim-837-nope.html')).status, 404, 'unknown export -> 404');
  console.log('ok 11a - HTTP replies (app routes, 400/404/405)');

  // ingest: malformed bodies, then the real sample claim
  assert.strictEqual((await call('/api/claims', { method: 'POST', headers: json, body: '{' })).status, 400, 'invalid JSON -> 400');
  assert.strictEqual((await call('/api/claims', { method: 'POST', headers: json, body: '{}' })).status, 400, 'JSON without a claim -> 400');
  const badParse = await call('/api/claims', { method: 'POST', headers: text, body: 'not an interchange' });
  assert.strictEqual(badParse.status, 400, 'unparseable claim -> 400');
  assert.ok(String(badParse.body.error).startsWith('Parse failed: '), 'parse failure is reported');

  const ingested = await call('/api/claims', { method: 'POST', headers: text, body: raw });
  assert.strictEqual(ingested.status, 201, 'ingest -> 201');
  const claimId = String(ingested.body.claimId);
  assert.strictEqual(ingested.body.url, '/api/claims/' + claimId, '201 advertises its location');
  assert.ok((await call('/')).text.includes(claimId), 'index lists the ingested claim');
  assert.strictEqual(list((await call('/api/claims')).body.claims).length, 1, 'list returns the claim');
  assert.strictEqual((await call('/api/claims/' + claimId)).body.claimId, claimId, 'metadata');
  assert.ok(String((await call('/api/claims/' + claimId + '/raw')).body.raw).startsWith('ISA*'), 'raw is reconstructed');
  assert.ok(String((await call('/api/claims/' + claimId + '/summary')).body.text).includes('JOHN DOE'), 'summary names the patient');
  assert.ok(
    !String((await call('/api/claims/' + claimId + '/summary?deidentify=1')).body.text).includes('JOHN DOE'),
    'deidentify=1 redacts PHI'
  );
  assert.strictEqual((await call('/api/claims/no-such-claim')).status, 404, 'unknown claim -> 404');
  assert.strictEqual((await call('/api/claims/no-such-claim/raw')).status, 404, 'unknown claim raw -> 404');
  assert.strictEqual((await call('/api/claims/' + claimId + '/summary', { method: 'DELETE' })).status, 405, 'summary is GET only');

  // export (both verbs), serve, then lazy regeneration
  const exported = await call('/api/claims/' + claimId + '/export', { method: 'POST' });
  assert.strictEqual(exported.status, 200, 'export -> 200');
  assert.strictEqual(exported.body.url, '/files/claim-' + claimId + '.html', 'export advertises its URL');
  assert.strictEqual((await call('/api/claims/' + claimId + '/export')).status, 200, 'export accepts GET too');
  const page = await call('/files/claim-' + claimId + '.html');
  assert.strictEqual(page.status, 200, 'exported page is served');
  assert.ok(page.text.includes('createRoot'), 'exported page is self-contained');
  fs.rmSync(path.join(httpOut, 'claim-' + claimId + '.html'));
  assert.strictEqual((await call('/files/claim-' + claimId + '.html')).status, 200, 'a deleted export is regenerated');
  assert.ok(fs.existsSync(path.join(httpOut, 'claim-' + claimId + '.html')), 'lazy generation rewrote the file');

  // search over the vector DB
  const searched = await call('/api/search?q=patient%20name&scope=kb&k=3');
  assert.strictEqual(searched.status, 200, 'search -> 200');
  assert.ok(list(searched.body.hits).length > 0, 'KB search returns hits');
  assert.strictEqual(searched.body.scope, 'kb', 'the effective scope is echoed');
  assert.strictEqual((await call('/api/search?q=claim&scope=bogus')).body.scope, 'kb', 'unknown scope falls back to kb');
  assert.ok(list((await call('/api/search?q=claim&scope=all&k=999')).body.hits).length <= 25, '?k= is capped at 25');

  api.close();
  fs.rmSync(httpTmp, { recursive: true, force: true });
  console.log('ok 11b - claim routes (ingest, list, metadata, raw, summary, export, lazy files, search)');

  // 12. README source anchors: every `file:line` the README cites must still
  //     point at the code it claims. Docs that rot silently are worse than no
  //     docs — when code moves, update the README row and this list together.
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  // markdown wraps prose, so claim matching ignores line breaks and indentation
  const readmeFlat = readme.replace(/\s+/g, ' ');
  const anchors: Array<[string, number, string]> = [
    ['src/http/router.ts', 142, "'HEAD'"],
    ['src/http/router.ts', 154, 'allow'],
    ['src/http/router.ts', 165, 'Not found: '],
    ['src/http/router.ts', 167, 'HttpError'],
    ['src/http/respond.ts', 58, '20 * 1024 * 1024'],
    ['src/http/respond.ts', 65, 'Body too large'],
    ['src/routes/search.ts', 13, 'Missing ?q='],
    ['src/routes/files.ts', 17, 'path.basename'],
    ['src/routes/files.ts', 18, 'Only .html files'],
    ['src/services/search.ts', 31, 'normalizeScope'],
    ['src/services/search.ts', 36, 'parseLimit'],
  ];
  for (const [file, line, token] of anchors) {
    const cited = '`' + file + ':' + line + '`';
    assert.ok(readme.includes(cited), 'README no longer cites ' + file + ':' + line);
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
    assert.ok((src[line - 1] || '').includes(token),
      file + ':' + line + ' no longer contains "' + token + '" — fix the README row and this anchor together');
  }
  const expected = new Set(anchors.map(([f, l]) => f + ':' + l));
  for (const m of readme.matchAll(/`([A-Za-z0-9_./-]+\.(?:ts|json)):(\d+)`/g))
    assert.ok(expected.has(m[1] + ':' + m[2]),
      'README cites ' + m[1] + ':' + m[2] + ' but smoke step 12 has no expectation for it');
  console.log('ok 12 - README source anchors (' + anchors.length + ' file:line citations verified)');

  // 13. Claims the README makes about the project itself, not just its routes:
  //     "zero runtime npm dependencies", the Node requirement, and the size of
  //     the built-in knowledge base. A README that quietly outlives the code is
  //     the failure mode this step exists to catch.
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const runtimeDeps = Object.keys(pkg.dependencies || {});
  assert.strictEqual(runtimeDeps.length, 0,
    'README claims zero runtime npm dependencies; package.json declares: ' + runtimeDeps.join(', '));
  for (const dep of Object.keys(pkg.devDependencies || {}))
    assert.ok(['typescript', '@types/node'].includes(dep),
      'unexpected devDependency "' + dep + '" — README says the compiler is the only one');
  const engines = String((pkg.engines || {}).node || '');
  const nodeVersion = /(\d+)/.exec(engines);
  assert.ok(nodeVersion, 'package.json should declare engines.node (README states the requirement)');
  assert.ok(readmeFlat.includes('(>= ' + nodeVersion[1] + ')'),
    'README Node requirement does not match engines.node "' + engines + '"');

  // every non-relative import anywhere in the project must be a Node builtin
  const sources: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith('.ts')) sources.push(p);
    }
  };
  walk(path.join(ROOT, 'src'));
  sources.push(path.join(ROOT, 'server.ts'), path.join(ROOT, 'cli.ts'), __filename);
  const imported = new Set<string>();
  for (const file of sources) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/^\s*import\s[^'"]*?from\s*['"]([^'"]+)['"]/gm)) imported.add(m[1]);
    for (const m of text.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) imported.add(m[1]);
    for (const m of text.matchAll(/^\s*from\s*['"]([^'"]+)['"]/gm)) imported.add(m[1]);
    for (const m of text.matchAll(/\brequire\(\s*['"]([^'"]+)['"]/g)) imported.add(m[1]);
  }
  for (const spec of imported) {
    if (spec.startsWith('.')) continue;
    assert.ok(builtinModules.includes(spec.replace(/^node:/, '')),
      'README claims zero runtime npm dependencies, but a source file imports "' + spec + '"');
  }

  const segCount = kbChunks().length;
  let elemCount = 0;
  for (const chunk of kbChunks()) {
    const parsed = parseKbChunk(chunk.text);
    assert.ok(parsed, 'KB chunk ' + chunk.segId + ' does not round-trip through parseKbChunk()');
    elemCount += Object.keys(parsed.elements).length;
  }
  assert.ok(segCount > 0 && elemCount > 0, 'knowledge base is empty');
  for (const claim of [
    segCount + ' segment specs',            // How it works, Production readiness
    segCount + ' common 837 segments',      // EDI 837 format notes
    '(' + segCount + ' segments)',           // Project layout file tree
    elemCount + ' element definitions',     // How it works
    'Zero runtime npm dependencies',        // intro
  ])
    assert.ok(readmeFlat.includes(claim),
      'README no longer states "' + claim + '" (KB has ' + segCount + ' segments / ' + elemCount +
      ' elements) — update the README, or this step if the KB changed on purpose');
  console.log('ok 13 - project claims (0 runtime deps, ' + imported.size + ' imports all Node builtins,' +
    ' KB ' + segCount + ' segments / ' + elemCount + ' elements)');

  console.log('\nAll smoke tests passed.');
}

main().catch((err: unknown) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
