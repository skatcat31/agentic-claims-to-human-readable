/**
 * Ingest, persistence, RAG labeling: claim segments go in as `seg` records,
 * survive a save/reload, and come back labeled — the same path
 * `GET /api/claims/:id/summary` and `/export` take through `loadLabeledClaim`.
 */

import * as assert from 'assert';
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

    return 'ingest + persistence + label (' + stats.labeledElements + '/' + stats.totalElements + ' labeled)';
  },
};
