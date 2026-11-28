import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {Coverage, grammarArbitrary, referenceParser} from '../index.ts';
import {arith} from './fixtures/arith.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf-8');
const json = ohm.grammar(read('../../lang-json/json.ohm'));
const es5 = ohm.grammars(read('../../../examples/ecmascript/src/es5.ohm')).ES5;

function coverageOf(g: any, opts: object, numRuns: number) {
  const coverage = new Coverage();
  fc.sample(grammarArbitrary(g, {...opts, coverage}), {numRuns, seed: 1});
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
  const withBuiltIns = coverageOf(arith, {}, 10).summary({includeBuiltIns: true});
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
  const samples = fc.sample(grammarArbitrary(arith as any, {boundary: true}), {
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

test('canonical trees: lookaheads, and empty nodes', () => {
  const g = ohm.grammar(`
    G {
      Start = &(Item*) ListOf<Elem, ",">
      Item = "a"
      Elem = "a" -- a
           | -- empty
    }
  `);
  // Nothing from the lookahead; and the empty element is between the commas.
  assert.deepEqual(referenceParser(g as any)('a,,a'), [
    'Start',
    ['NonemptyListOf', ['Elem_a', 'a'], ',', ['Elem_empty'], ',', ['Elem_a', 'a']],
  ]);
});

test('canonical trees', () => {
  const parse = referenceParser(json as any);
  assert.deepEqual(parse('{"a": [1, true]}'), [
    'Object_nonEmpty',
    '{',
    [
      'Pair',
      ['stringLiteral', '"a"'],
      ':',
      ['Array_nonEmpty', '[', ['numberLiteral', '1'], ',', ['True', 'true'], ']'],
    ],
    '}',
  ]);
  assert.equal(parse('{'), null);

  const g = ohm.grammar(`
    G {
      Start = ListOf<Item, ","> ";"
      Item = Item ("+" | "-") digit -- op
           | "-"* digit -- neg
      Pairs = (Key ":" digit)*
      Key = letter
    }
  `);
  const p = referenceParser(g as any);
  assert.deepEqual(p('1+2-3, --4;'), [
    'Start',
    [
      'NonemptyListOf',
      [
        'Item_op',
        ['Item_op', ['Item_neg', ['digit', '1']], '+', ['digit', '2']],
        '-',
        ['digit', '3'],
      ],
      ',',
      ['Item_neg', '-', '-', ['digit', '4']],
    ],
    ';',
  ]);
  // Children are in source order, even though Ohm stores iterations column by column.
  assert.deepEqual(referenceParser(g as any, {startRule: 'Pairs'})('a:1 b:2'), [
    'Pairs',
    ['letter', 'a'],
    ':',
    ['digit', '1'],
    ['letter', 'b'],
    ':',
    ['digit', '2'],
  ]);
});
