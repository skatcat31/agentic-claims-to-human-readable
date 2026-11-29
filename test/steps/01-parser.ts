/**
 * The parser turns the sample interchange into 33 segments and pads each to
 * its spec length, so an element's index always means its standard position.
 */

import * as assert from 'assert';
import { parse837 } from '../../src/parse837';
import { Step } from '../helpers/fixture';

export const step: Step = {
  id: '1',
  async run(state) {
    const parsed = parse837(state.raw);
    assert.strictEqual(parsed.segmentCount, 33, 'expected 33 segments, got ' + parsed.segmentCount);
    assert.strictEqual(parsed.segments[0].id, 'ISA');
    assert.strictEqual(parsed.segments[0].elements.length, 15, 'ISA should have 15 elements');
    assert.strictEqual(parsed.segments[3].id, 'BHT');
    assert.strictEqual(parsed.segments[3].elements[1].display, '1', 'BHT02 = claim type 1');

    return 'parser (' + parsed.segmentCount + ' segments, ISA padded to 15 elements)';
  },
};
