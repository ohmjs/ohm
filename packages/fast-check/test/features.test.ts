import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {referenceSpans} from '../index.ts';
import {Coverage} from '../src/coverage.ts';
import {grammarArbitraryWith} from '../src/generator.ts';
import {arith} from './fixtures/arith.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf-8');
const json = ohm.grammar(read('../../lang-json/json.ohm'));
const es5 = ohm.grammars(read('../../../examples/ecmascript/src/es5.ohm')).ES5;

function coverageOf(g: any, opts: object, numRuns: number) {
  const coverage = new Coverage();
  fc.sample(grammarArbitraryWith(g, {...opts, coverage}), {numRuns, seed: 1});
  return coverage;
}

test('coverage: targeted generation covers more alternatives', () => {
  const random = coverageOf(es5, {}, 300).summary();
  const targeted = coverageOf(es5, {targeted: true}, 300).summary();
  assert.ok(
    targeted.covered > random.covered * 1.3,
    `${targeted.covered} vs ${random.covered}`
  );
  assert.equal(coverageOf(json, {targeted: true}, 300).summary().uncovered.length, 0);
});

test('coverage: report', () => {
  const g = ohm.grammar(`
    G {
      Start = A | B | C
      A = "a"
      B = "bb" | "b"  // (In the other order, "bb" would be dead.)
      C = "c" Start
    }
  `);
  const cov = coverageOf(g, {targeted: true}, 200);
  assert.equal(cov.format(), 'Covered 5/5 alternatives (100.0%)');
  const t = cov.targets.find(t => t.rule === 'B' && t.alternative === '"bb"')!;
  assert.ok(cov.hitCount(t) > 0);

  // Alternatives of built-in rules are excluded by default.
  const withBuiltIns = coverageOf(arith, {}, 10).summary({includeAll: true});
  assert.ok(withBuiltIns.uncovered.some(t => t.builtIn));
});

test('coverage: dead alternatives are never covered', () => {
  // PEG ordered choice: `"a"` always wins, so `"ab"` can never match here.
  const g = ohm.grammar('G { Start = ("a" | "ab") "!" }');
  const cov = coverageOf(g, {targeted: true}, 100);
  assert.deepEqual(
    cov.summary().uncovered.map(t => t.alternative),
    ['"ab"']
  );
});

test('boundary: generates identifiers that start with keywords, and glued tokens', () => {
  const samples = fc.sample(grammarArbitraryWith(arith as any, {boundary: true}), {
    numRuns: 300,
    seed: 1,
  });
  const ok = (s: string) => arith.match(s).succeeded();
  assert.ok(samples.every(ok));
  assert.ok(
    samples.some(s => /(^|[^\p{L}])(let|in)[\p{L}\d]/u.test(s.replace(/let \S+ =|in /g, '')))
  );
  assert.ok(samples.some(s => /\d[+*/-]\d/.test(s)));
});

test('spans', () => {
  const spans = referenceSpans(json as any);
  assert.deepEqual(spans('{"a": [1, true]}'), [
    ['Object_nonEmpty', 0, 16],
    ['Pair', 1, 15],
    ['Array_nonEmpty', 6, 15],
    ['True', 10, 14],
  ]);
  assert.equal(spans('{'), null);
});

test('spans: pass-throughs, lookaheads, and empty nodes', () => {
  const g = ohm.grammar(`
    G {
      Start = &(Item*) ListOf<Elem, ",">
      Item = "a"
      Elem = Item -- item
           | -- empty
    }
  `);
  // Nothing from the lookahead, so `Start` is a pass-through (as are
  // `ListOf` and `Elem_item`); and the empty element is between the commas.
  assert.deepEqual(referenceSpans(g as any)('a , ,a'), [
    ['NonemptyListOf', 0, 6],
    ['Item', 0, 1],
    ['Elem_empty', 4, 4],
    ['Item', 5, 6],
  ]);
});

test('spans: tokens that are only whitespace are not part of a span', () => {
  const g = ohm.grammar(`
    G {
      Start = Stmt*
      Stmt = word #sc
      word = letter+
      sc = " "* (";" | "\\n")
    }
  `);
  const input = 'ab\ncd ;\n';
  assert.deepEqual(referenceSpans(g as any)(input), [
    ['Start', 0, 7],
    ['Stmt', 0, 2], // Not including the line break.
    ['Stmt', 3, 7], // Including the semicolon.
  ]);
});
