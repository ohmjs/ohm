import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {referenceSpans} from '../index.ts';
import {grammarArbitraryWith} from '../src/generator.ts';
import {arith} from './fixtures/arith.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf-8');
const json = ohm.grammar(read('../../lang-json/json.ohm'));
const es5 = ohm.grammars(read('../../../examples/ecmascript/src/es5.ohm')).ES5;

test('every alternative has a fair chance of coming up', () => {
  const labels = (opts: object) => {
    const inputs = fc.sample(grammarArbitraryWith(es5, opts), {numRuns: 300, seed: 1});
    const spansOf = referenceSpans(es5);
    return new Set(inputs.flatMap(s => spansOf(s)!.map(([label]) => label)));
  };
  const [random, inContext] = [labels({}), labels({inContext: true})];
  assert.ok(inContext.size > random.size * 1.3, `${inContext.size} vs ${random.size}`);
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

test('spans: lookaheads anywhere in a rule body', () => {
  const spans = (source: string, input: string) =>
    referenceSpans(ohm.grammar(source) as any)(input);
  const item = 'Item = "a"';

  // In one alternative of a choice (and the other one has the same arity).
  const alt = `G { Start = &Item Item "x" | Item Item "y"  ${item} }`;
  assert.deepEqual(spans(alt, 'a x'), [
    ['Start', 0, 3],
    ['Item', 0, 1],
  ]);
  assert.deepEqual(spans(alt, 'a a y'), [
    ['Start', 0, 5],
    ['Item', 0, 1],
    ['Item', 2, 3],
  ]);
  // In a repetition.
  assert.deepEqual(spans(`G { Start = (&Item Item ",")*  ${item} }`, 'a, a,'), [
    ['Start', 0, 5],
    ['Item', 0, 1],
    ['Item', 3, 4],
  ]);
  // After what's consumed: here, the second `Item` belongs to the next iteration.
  assert.deepEqual(spans(`G { Start = (Item &(Item | "."))* "."  ${item} }`, 'a a .'), [
    ['Start', 0, 5],
    ['Item', 0, 1],
    ['Item', 2, 3],
  ]);
  // As an argument to a parameterized rule.
  assert.deepEqual(
    spans(`G { Start = Both<&Item, Item> "x"  Both<a, b> = a b  ${item} }`, 'a x'),
    [
      ['Start', 0, 3],
      ['Item', 0, 1],
    ]
  );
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
