import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import * as ohm from 'ohm-js-legacy';

import {conformanceExamples} from '../src/conformance.ts';
import {boundarySuite, coveringSuite} from '../src/coveringSuite.ts';
import {arith} from './fixtures/arith.ts';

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

test('conformanceExamples: the covering suite, then the boundary suite', () => {
  const examples = conformanceExamples(arith as any);
  const {examples: covering} = coveringSuite(arith as any);
  assert.deepEqual(examples.slice(0, covering.length), covering);
  assert.deepEqual(examples.slice(covering.length), boundarySuite(arith as any));
});

test('conformanceExamples: grammars that override `spaces`', () => {
  for (const spaces of ['(~"\\n" space)*', '" "*', '"_"*', '""']) {
    const g = ohm.grammar(`G { Start = ("a" | "b") "c"+  spaces := ${spaces} }`);
    const valid = conformanceExamples(g as any).filter(s => g.match(s).succeeded());
    for (const c of ['a', 'b'])
      assert.ok(
        valid.some(s => s.startsWith(c)),
        `${spaces}: ${c}`
      );
  }
});
