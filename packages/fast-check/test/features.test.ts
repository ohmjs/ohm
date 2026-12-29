import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {referenceSpans} from '../index.ts';
import type {Target} from '../src/analysis.ts';
import {isMinor} from '../src/coverage.ts';
import {grammarArbitraryWith} from '../src/generator.ts';
import {arith} from './fixtures/arith.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf-8');
const json = ohm.grammar(read('../../lang-json/json.ohm'));
const es5 = ohm.grammars(read('../../../examples/ecmascript/src/es5.ohm')).ES5;

function coverageOf(g: any, opts: object, numRuns: number) {
  const coverage = new Map<Target, number>();
  fc.sample(grammarArbitraryWith(g, {...opts, coverage}), {numRuns, seed: 1});
  return coverage;
}

/** The alternatives that weren't covered (by default, except minor ones). */
function uncovered(coverage: Map<Target, number>, {includeAll = false} = {}) {
  return [...coverage]
    .filter(([t, n]) => n === 0 && (includeAll || !isMinor(t)))
    .map(([t]) => t);
}

test('coverage: targeted generation covers more alternatives', () => {
  const covered = (cov: Map<Target, number>) =>
    [...cov].filter(([t, n]) => n > 0 && !isMinor(t)).length;
  const random = covered(coverageOf(es5, {}, 300));
  const targeted = covered(coverageOf(es5, {targeted: true}, 300));
  assert.ok(targeted > random * 1.3, `${targeted} vs ${random}`);
  assert.deepEqual(uncovered(coverageOf(json, {targeted: true}, 300)), []);
});

test('coverage: every alternative, except dead ones', () => {
  const g = ohm.grammar(`
    G {
      Start = A | B | C
      A = "a"
      B = "bb" | "b"  // (In the other order, "bb" would be dead.)
      C = "c" Start
    }
  `);
  const cov = coverageOf(g, {targeted: true}, 200);
  assert.equal(cov.size, 5);
  assert.deepEqual(uncovered(cov), []);

  // PEG ordered choice: `"a"` always wins, so `"ab"` can never match here.
  const dead = ohm.grammar('G { Start = ("a" | "ab") "!" }');
  assert.deepEqual(
    uncovered(coverageOf(dead, {targeted: true}, 100)).map(t => t.alternative),
    ['"ab"']
  );

  // Alternatives of built-in rules are minor, and left out by default.
  const withBuiltIns = uncovered(coverageOf(arith, {}, 10), {includeAll: true});
  assert.ok(withBuiltIns.some(t => t.builtIn));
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
