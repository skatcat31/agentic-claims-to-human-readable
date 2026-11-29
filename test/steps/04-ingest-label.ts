/**
 * Ingest, persistence, RAG labeling: claim segments go in as `seg` records,
 * survive a save/reload, and come back labeled — the same path
 * `GET /api/claims/:id/summary` and `/export` take through `loadLabeledClaim`.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { VectorStore } from '../../src/vectorstore';
import { parse837 } from '../../src/parse837';
import { loadLabeled, Step } from '../helpers/fixture';

export const step: Step = {
  id: '4',
  async run(state) {
    for (const seg of parse837(state.raw).segments) {
      state.store.add({ claimId: 'TEST', type: 'seg', segId: seg.id, segIndex: seg.index, text: seg.raw });
    }
    state.store.save();

    // The routes read what is on disk, so read the file back rather than the
    // in-memory copy — that is what "persisted" has to mean here.
    const reloaded = new VectorStore(path.join(state.tmpDir, 'vectorstore.json'));
    await reloaded.load();
    assert.strictEqual(reloaded.byClaim('TEST', 'seg').length, 33, 'claim segments should survive a round-trip');

    const { segments, stats } = loadLabeled(reloaded, 'TEST');
    assert.ok(stats.labeledElements > 100, 'expected most elements labeled, got ' + stats.labeledElements);
    const bht = segments.find((s) => s.id === 'BHT');
    assert.ok(bht, 'the claim should contain a BHT segment');
    assert.strictEqual(bht.elements[1].name, 'BHT02 Claim Type Code', 'BHT02 should be labeled via RAG');

    // A truncated (hard kill) or hand-edited data file has to be named, not
    // half-loaded: starting with a silently empty DB looks exactly like a wipe
    // to whoever is trying to work out where their claims went.
    const corruptFile = path.join(state.tmpDir, 'corrupt.json');
    fs.writeFileSync(corruptFile, JSON.stringify({ dim: 512, records: 'not-an-array' }), 'utf8');
    await assert.rejects(
      () => new VectorStore(corruptFile).load(),
      /corrupt vector DB: .*corrupt\.json has no records array/,
      'a data file whose records field is not an array must be rejected by name'
    );
    // A file with no records key at all stays what it always was: empty.
    const blankFile = path.join(state.tmpDir, 'blank.json');
    fs.writeFileSync(blankFile, JSON.stringify({ dim: 512 }), 'utf8');
    const blank = new VectorStore(blankFile);
    await blank.load();
    assert.strictEqual(blank.count(), 0, 'a data file with no records key loads as an empty DB');

    return 'ingest + persistence + label (' + stats.labeledElements + '/' + stats.totalElements + ' labeled, corrupt DB rejected)';
  },
};
