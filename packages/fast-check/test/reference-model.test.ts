// Demonstrates using an Ohm grammar as an executable specification: a
// hand-written parser is checked against the grammar (the reference model),
// on both valid inputs and near misses.

import assert from 'node:assert/strict';
import test from 'node:test';

import fc from 'fast-check';

import {grammarArbitrary, nearMissArbitrary} from '../index.ts';
import {arith, fastParse, referenceParse} from './fixtures/arith.ts';
import type {Bugs} from './fixtures/arith.ts';

// Valid inputs, plus near misses (mostly invalid).
const inputs = fc.oneof(grammarArbitrary(arith as any), nearMissArbitrary(arith as any));

// The parsers agree if they both reject the input, or both produce the same AST.
const agree = (bugs: Bugs) => (input: string) =>
  fastParse(input, bugs) === referenceParse(input);

function findCounterexample(bugs: Bugs, seed = 1): string | undefined {
  const out = fc.check(fc.property(inputs, agree(bugs)), {seed, numRuns: 1000});
  return out.failed ? out.counterexample![0] : undefined;
}

test('the correct parser agrees with the grammar', () => {
  fc.assert(fc.property(inputs, agree({})), {seed: 1, numRuns: 2000});
});

test('bug: right-associative subtraction', () => {
  const cx = findCounterexample({rightAssocMinus: true})!;
  assert.equal(cx, '0-0+0');
  assert.equal(referenceParse(cx), '(+ (- 0 0) 0)');
  assert.equal(fastParse(cx, {rightAssocMinus: true}), '(- 0 (+ 0 0))');
});

test('bug: rejecting leading zeros', () => {
  assert.equal(findCounterexample({noLeadingZeros: true}), '00');
});

test('bug: not checking for end of input', () => {
  // Only found via near misses.
  const cx = findCounterexample({ignoreTrailingInput: true})!;
  assert.equal(referenceParse(cx), null);
  assert.ok(cx.length <= 4, JSON.stringify(cx));
});
