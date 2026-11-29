/**
 * The knowledge base is text out and structure back in: every chunk written
 * by `kbChunks()` must parse through `parseKbChunk()` with all of its
 * element definitions intact.
 */

import * as assert from 'assert';
import { parseKbChunk } from '../../src/knowledge837';
import { Step } from '../helpers/fixture';

export const step: Step = {
  id: '2',
  async run(state) {
    for (const chunk of state.chunks) {
      const spec = parseKbChunk(chunk.text);
      assert.ok(spec, 'KB round-trip failed for ' + chunk.segId);
      assert.strictEqual(spec.segId, chunk.segId);
      const definedElements = chunk.text.split('\n').length - 1; // the header line is not an element
      assert.strictEqual(Object.keys(spec.elements).length, definedElements);
    }
    assert.ok(state.chunks.length >= 30, 'expected a substantial KB, got ' + state.chunks.length);

    return 'KB round-trip (' + state.chunks.length + ' chunk specs)';
  },
};
