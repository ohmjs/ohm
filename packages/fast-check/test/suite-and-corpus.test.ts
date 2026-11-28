import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {boundarySuite, corpusMutationArbitrary, coveringSuite} from '../index.ts';
import {arith, fastParse, referenceParse} from './fixtures/arith.ts';
import type {Bugs} from './fixtures/arith.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf-8');
const json = ohm.grammar(read('../../lang-json/json.ohm'));

test('coveringSuite: small, valid, deterministic, and covers everything', () => {
  for (const g of [arith, json] as any[]) {
    const {examples, uncovered} = coveringSuite(g);
    assert.deepEqual(uncovered, []);
    assert.ok(examples.every(s => g.match(s).succeeded()));
    assert.deepEqual(coveringSuite(g).examples, examples);
  }
  const {examples} = coveringSuite(arith as any);
  assert.ok(examples.length <= 10, `${examples.length} examples`);
  assert.ok(
    examples.every(s => s.length <= 20),
    JSON.stringify(examples)
  );
});

test('coveringSuite: reports dead alternatives', () => {
  const g = ohm.grammar('G { Start = ("a" | "ab") "!" }');
  const {examples, uncovered} = coveringSuite(g as any);
  assert.deepEqual(examples, ['a !']);
  assert.deepEqual(
    uncovered.map(t => t.alternative),
    ['"ab"']
  );
});

const corpus = [
  'let total = price * (1 + taxRate) - discount / 2 in total * quantity + shipping',
  'let a = 1 in let b = a * 2 in (a + b) / 3 - -4',
  '((x)) * y + 12.5 - z / w',
];

test('corpusMutationArbitrary: valid mutations of the corpus', () => {
  const samples = fc.sample(corpusMutationArbitrary(arith as any, corpus), {
    numRuns: 100,
    seed: 1,
  });
  assert.ok(samples.every(s => arith.match(s).succeeded()));
  assert.ok(samples.filter(s => !corpus.includes(s)).length > 50);
});

test('corpusMutationArbitrary: finds bugs, and shrinks them using the grammar', () => {
  const agree = (bugs: Bugs) => (s: string) =>
    JSON.stringify(fastParse(s, bugs)) === JSON.stringify(referenceParse(s));
  for (const bugs of [{rightAssocMinus: true}, {negBindsLoosely: true}]) {
    const out = fc.check(
      fc.property(corpusMutationArbitrary(arith as any, corpus), agree(bugs)),
      {
        seed: 1,
        numRuns: 1000,
      }
    );
    assert.ok(out.failed, JSON.stringify(bugs));
    // The corpus inputs are 25-80 characters long.
    assert.ok(out.counterexample![0].length <= 10, JSON.stringify(out.counterexample![0]));
  }
});

test('boundarySuite: catches boundary bugs that valid inputs miss', () => {
  const inputs = [...coveringSuite(arith as any).examples, ...boundarySuite(arith as any)];
  const caught = (bugs: Bugs) =>
    inputs.some(s => JSON.stringify(fastParse(s, bugs)) !== JSON.stringify(referenceParse(s)));
  assert.ok(caught({noLeadingZeros: true}));
  assert.ok(caught({ignoreTrailingInput: true}));
  assert.ok(caught({keywordPrefix: true}));
  // ...but not structural bugs, which need combinations of operators.
  assert.ok(!caught({rightAssocMinus: true}));
  // The correct parser agrees on all of them.
  assert.ok(
    inputs.every(s => JSON.stringify(fastParse(s)) === JSON.stringify(referenceParse(s)))
  );
});

test('boundarySuite: zero repetitions, violated lookaheads, and line breaks', () => {
  const g = ohm.grammar(`
    G {
      Start = Item*
      Item = number | name
      number = digit+ ("e" digit+)?
      name = ~"if" letter+
    }
  `);
  const inputs = boundarySuite(g as any);
  assert.ok(
    inputs.some(s => /^\d+e$/.test(s)),
    'an exponent with no digits'
  );
  assert.ok(inputs.includes('if'), 'the excluded word');
  assert.ok(
    inputs.some(s => s.includes('\n')),
    'a line break'
  );
});
