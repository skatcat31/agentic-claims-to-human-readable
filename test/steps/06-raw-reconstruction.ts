/**
 * Raw reconstruction: `GET /api/claims/:id/raw` rebuilds the interchange from
 * the stored `seg` records, and that text must parse back to the same claim.
 */

import * as assert from 'assert';
import { parse837 } from '../../src/parse837';
import { Step } from '../helpers/fixture';

export const step: Step = {
  id: '6',
  async run(state) {
    const stored = state.store.byClaim('TEST', 'seg');
    const rebuilt = stored.map((record) => record.text).join('~') + '~';

    const reparsed = parse837(rebuilt);
    assert.strictEqual(reparsed.segmentCount, 33, 'reconstructed raw must re-parse to 33 segments');
    assert.deepStrictEqual(
      reparsed.segments.map((s) => s.id),
      stored.map((record) => record.segId),
      'segment order must survive the raw round-trip'
    );

    return 'raw reconstruction (' + reparsed.segmentCount + ' segments, ' + rebuilt.length + ' chars)';
  },
};
