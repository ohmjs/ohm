// Demonstrates using an Ohm grammar as an executable specification: a
// hand-written parser is checked against the grammar (the reference model),
// by comparing canonical parse trees on both valid inputs and near misses.

import assert from 'node:assert/strict';
import test from 'node:test';

import fc from 'fast-check';

import {conformanceProperty, grammarArbitrary, nearMissArbitrary} from '../index.ts';
import {arith, fastParse, referenceParse} from './fixtures/arith.ts';
import type {Bugs} from './fixtures/arith.ts';

function findCounterexample(bugs: Bugs, seed = 1): string | undefined {
  const prop = conformanceProperty(arith as any, s => fastParse(s, bugs));
  const out = fc.check(prop, {seed, numRuns: 1000});
  return out.failed ? out.counterexample![0] : undefined;
}

test('the correct parser conforms to the grammar', () => {
  fc.assert(
    conformanceProperty(arith as any, s => fastParse(s)),
    {seed: 1, numRuns: 2000}
  );
});

test('the canonical trees match', () => {
  assert.deepEqual(referenceParse('let x = 1 in -(x - 2) * y'), [
    'PriExp_let',
    ['let', 'let'],
    ['ident', 'x'],
    '=',
    ['number', '1'],
    ['in', 'in'],
    [
      'MulExp_times',
      [
        'PriExp_neg',
        '-',
        ['PriExp_paren', '(', ['AddExp_minus', ['ident', 'x'], '-', ['number', '2']], ')'],
      ],
      '*',
      ['ident', 'y'],
    ],
  ]);
  assert.deepEqual(
    fastParse('let x = 1 in -(x - 2) * y'),
    referenceParse('let x = 1 in -(x - 2) * y')
  );
});

test('bug: right-associative subtraction', () => {
  const cx = findCounterexample({rightAssocMinus: true})!;
  assert.match(cx, /^\w+-\w+[-+]\w+$/);
});

test('bug: rejecting leading zeros', () => {
  assert.equal(findCounterexample({noLeadingZeros: true}), '00');
});

test('bug: not checking for end of input', () => {
  const cx = findCounterexample({ignoreTrailingInput: true})!;
  assert.equal(referenceParse(cx), null);
  assert.ok(cx.length <= 3, JSON.stringify(cx));
});

test('bug: identifiers that start with a keyword (needs boundary bias)', () => {
  assert.match(findCounterexample({keywordPrefix: true})!, /^(let|in)\w+$/);
});

test('bug: wrong precedence for negation (needs structural comparison)', () => {
  // The buggy parser accepts exactly the same inputs as the grammar...
  const bugs = {negBindsLoosely: true};
  const inputs = fc.oneof(grammarArbitrary(arith as any), nearMissArbitrary(arith as any));
  fc.assert(
    fc.property(inputs, s => (fastParse(s, bugs) === null) === (referenceParse(s) === null)),
    {seed: 1, numRuns: 1000}
  );
  // ...but builds the wrong tree.
  const cx = findCounterexample(bugs, 2)!;
  assert.match(cx, /^-\w+[*/]\w+$/);
});
