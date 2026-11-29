/**
 * The claims the README makes about the project itself, not just its routes:
 * zero runtime npm dependencies, the Node requirement, and the size of the
 * built-in knowledge base. A README that quietly outlives the code is the
 * failure mode this step exists to catch.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { builtinModules } from 'module';
import { kbChunks, parseKbChunk } from '../../src/knowledge837';
import { ROOT } from '../../src/paths';
import { Step } from '../helpers/fixture';

/** Every .ts file under `dir`. */
function typeScriptFiles(dir: string, into: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const found = path.join(dir, entry.name);
    if (entry.isDirectory()) typeScriptFiles(found, into);
    else if (entry.name.endsWith('.ts')) into.push(found);
  }
  return into;
}

/** Everything the sources import, relative paths included (the caller filters). */
function importedModules(files: string[]): Set<string> {
  const specs = new Set<string>();
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    for (const m of source.matchAll(/^\s*import\s[^'"]*?from\s*['"]([^'"]+)['"]/gm)) specs.add(m[1]);
    for (const m of source.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) specs.add(m[1]);
    for (const m of source.matchAll(/^\s*from\s*['"]([^'"]+)['"]/gm)) specs.add(m[1]);
    for (const m of source.matchAll(/\brequire\(\s*['"]([^'"]+)['"]/g)) specs.add(m[1]);
  }
  return specs;
}

/** The KB's size as the README states it: "39 segment specs", "185 element definitions", ... */
function kbSize(): { segments: number; elements: number } {
  let elements = 0;
  for (const chunk of kbChunks()) {
    const spec = parseKbChunk(chunk.text);
    assert.ok(spec, 'KB chunk ' + chunk.segId + ' does not round-trip through parseKbChunk()');
    elements += Object.keys(spec.elements).length;
  }
  return { segments: kbChunks().length, elements };
}

export const step: Step = {
  id: '13',
  async run() {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').replace(/\s+/g, ' ');
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      engines?: Record<string, string>;
    };

    assert.strictEqual(
      Object.keys(pkg.dependencies || {}).length,
      0,
      'README claims zero runtime npm dependencies; package.json declares: ' + Object.keys(pkg.dependencies || {}).join(', ')
    );
    for (const dep of Object.keys(pkg.devDependencies || {})) {
      assert.ok(
        ['typescript', '@types/node'].includes(dep),
        'unexpected devDependency "' + dep + '" — README says the compiler is the only one'
      );
    }

    const engines = String((pkg.engines || {}).node || '');
    const nodeMajor = /(\d+)/.exec(engines);
    assert.ok(nodeMajor, 'package.json should declare engines.node (README states the requirement)');
    assert.ok(readme.includes('(>= ' + nodeMajor[1] + ')'), 'README Node requirement does not match engines.node "' + engines + '"');

    // every non-relative import anywhere in the project must be a Node builtin
    const sources = [...typeScriptFiles(path.join(ROOT, 'src')), ...typeScriptFiles(path.join(ROOT, 'test'))];
    sources.push(path.join(ROOT, 'server.ts'), path.join(ROOT, 'cli.ts'), __filename);
    const imported = importedModules(sources);
    for (const spec of imported) {
      if (spec.startsWith('.')) continue;
      assert.ok(
        builtinModules.includes(spec.replace(/^node:/, '')),
        'README claims zero runtime npm dependencies, but a source file imports "' + spec + '"'
      );
    }

    const { segments, elements } = kbSize();
    assert.ok(segments > 0 && elements > 0, 'knowledge base is empty');
    for (const claim of [
      segments + ' segment specs', // How it works, Production readiness
      segments + ' common 837 segments', // EDI 837 format notes
      '(' + segments + ' segments)', // Project layout file tree
      elements + ' element definitions', // How it works
      'Zero runtime npm dependencies', // intro
    ]) {
      assert.ok(
        readme.includes(claim),
        'README no longer states "' + claim + '" (KB has ' + segments + ' segments / ' + elements +
          ' elements) — update the README, or this step if the KB changed on purpose'
      );
    }

    return (
      'project claims (0 runtime deps, ' + imported.size + ' imports all Node builtins,' +
      ' KB ' + segments + ' segments / ' + elements + ' elements)'
    );
  },
};
