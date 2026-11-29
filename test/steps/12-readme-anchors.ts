/**
 * README source anchors: every `file:line` the README cites must still point
 * at the code it claims. Docs that rot silently are worse than no docs — when
 * code moves, update the README row and this list together.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { ROOT } from '../../src/paths';
import { Step } from '../helpers/fixture';

/** `[file, line, token that must be on that line]` — mirrors README citations. */
const ANCHORS: Array<[string, number, string]> = [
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

export const step: Step = {
  id: '12',
  async run() {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    // markdown wraps prose, so claim matching ignores line breaks and indentation
    const readmeFlat = readme.replace(/\s+/g, ' ');

    for (const [file, line, token] of ANCHORS) {
      const cited = '`' + file + ':' + line + '`';
      assert.ok(readme.includes(cited), 'README no longer cites ' + file + ':' + line);
      const source = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
      assert.ok(
        (source[line - 1] || '').includes(token),
        file + ':' + line + ' no longer contains "' + token + '" — fix the README row and this anchor together'
      );
    }

    // and every citation the README makes must have an expectation above
    const expected = new Set(ANCHORS.map(([file, line]) => file + ':' + line));
    for (const citation of readme.matchAll(/`([A-Za-z0-9_./-]+\.(?:ts|json)):(\d+)`/g)) {
      assert.ok(
        expected.has(citation[1] + ':' + citation[2]),
        'README cites ' + citation[1] + ':' + citation[2] + ' but step 12 has no expectation for it'
      );
    }

    return 'README source anchors (' + ANCHORS.length + ' file:line citations verified)';
  },
};
