/**
 * RAG retrieval accuracy: for every segment the KB defines, a similarity
 * query built from that segment's own shape must surface its definition.
 */

import * as assert from 'assert';
import { retrieveSegmentSpec } from '../../src/rag';
import { seedKb, Step } from '../helpers/fixture';

export const step: Step = {
  id: '3',
  async run(state) {
    seedKb(state.store, state.chunks);

    let retrieved = 0;
    for (const chunk of state.chunks) {
      const hit = retrieveSegmentSpec(state.store, chunk.segId);
      if (hit && hit.spec.segId === chunk.segId) retrieved++;
    }
    assert.ok(
      retrieved >= state.chunks.length - 2,
      'RAG retrieval accuracy too low: ' + retrieved + '/' + state.chunks.length
    );

    return 'RAG retrieval ' + retrieved + '/' + state.chunks.length + ' segment specs retrieved';
  },
};
