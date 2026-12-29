// Demonstrates using an Ohm grammar as an executable specification: a
// hand-written parser is checked against the grammar (the reference model).

import assert from 'node:assert/strict';
import test from 'node:test';

import fc from 'fast-check';

import {assertConformance, conformanceProperty, referenceSpans} from '../index.ts';
import {conformanceExamples} from '../src/conformance.ts';
import {arith, fastParse, OBSERVED} from './fixtures/arith.ts';
import type {Bugs} from './fixtures/arith.ts';

// Random inputs only.
function check(bugs: Bugs, opts: {observe?: string[]; seed?: number} = {}) {
  const prop = conformanceProperty(arith as any, s => fastParse(s, bugs), {
    observe: opts.observe ?? OBSERVED,
  });
  return fc.check(prop, {seed: opts.seed ?? 1, numRuns: 1000});
}
const counterexample = (bugs: Bugs, opts = {}) => {
  const out = check(bugs, opts);
  return out.failed ? out.counterexample![0] : undefined;
};

test('the correct parser conforms to the grammar', () => {
  assertConformance(arith as any, fastParse, {observe: OBSERVED, numRuns: 1000});
  assertConformance(arith as any, fastParse);
});

test('assertConformance runs all of the examples, then random inputs', () => {
  const seen: string[] = [];
  const parse = (s: string) => (seen.push(s), fastParse(s));
  assertConformance(arith as any, parse, {numRuns: 10, examples: [['1 + 1']]});
  const examples = conformanceExamples(arith as any);
  assert.ok(examples.length > 10);
  assert.deepEqual(seen.slice(0, examples.length + 1), ['1 + 1', ...examples]);
  assert.equal(seen.length, examples.length + 11);
  // Including the boundary bugs.
  assert.throws(
    () =>
      assertConformance(arith as any, s => fastParse(s, {keywordPrefix: true}), {numRuns: 0}),
    /Parser (accepts|rejects) an input that the grammar (accepts|rejects)/
  );
});

test('spans', () => {
  assert.deepEqual(referenceSpans(arith as any)('let x = 1 in -(x - 2) * y'), [
    ['PriExp_let', 0, 25],
    ['MulExp_times', 13, 25],
    ['PriExp_neg', 13, 21],
    ['PriExp_paren', 14, 21],
    ['AddExp_minus', 15, 20],
  ]);
});

test('bug: right-associative subtraction', () => {
  assert.match(counterexample({rightAssocMinus: true})!, /^\w+-\w+[-+]\w+$/);
});

test('bug: rejecting leading zeros', () => {
  assert.equal(counterexample({noLeadingZeros: true}), '00');
});

test('bug: not checking for end of input', () => {
  const cx = counterexample({ignoreTrailingInput: true})!;
  assert.equal(referenceSpans(arith as any)(cx), null);
  assert.ok(cx.length <= 3, JSON.stringify(cx));
});

test('bug: identifiers that start with a keyword (needs boundary bias)', () => {
  assert.match(counterexample({keywordPrefix: true})!, /^(let|in)\w+$/);
});

test('bug: wrong precedence for negation (needs spans)', () => {
  // The buggy parser accepts exactly the same inputs as the grammar...
  const bugs = {negBindsLoosely: true};
  assert.equal(check(bugs, {observe: []}).failed, false);
  // ...but builds the wrong tree.
  assert.match(counterexample(bugs, {seed: 2})!, /^-\w+[*/]\w+$/);
});

test('the examples catch most of the bugs, but not wrong precedence', () => {
  const caught = (bugs: Bugs) =>
    conformanceExamples(arith as any).some(s => {
      const expected = referenceSpans(arith as any)(s);
      const actual = fastParse(s, bugs);
      return JSON.stringify(actual?.sort()) !== JSON.stringify(expected?.sort());
    });
  assert.ok(caught({noLeadingZeros: true}));
  assert.ok(caught({ignoreTrailingInput: true}));
  assert.ok(caught({keywordPrefix: true}));
  assert.ok(caught({rightAssocMinus: true})); // By repeating the recursion.
  assert.ok(!caught({negBindsLoosely: true}));
});

test('error messages', () => {
  const message = (bugs: Bugs, opts = {}) =>
    String((check(bugs, opts).errorInstance as Error)?.message);
  assert.equal(
    message({noLeadingZeros: true}),
    'Parser rejects an input that the grammar accepts: "00"'
  );
  assert.match(
    message({ignoreTrailingInput: true}),
    /^Parser accepts an input that the grammar rejects: /
  );
  const out = fc.check(
    conformanceProperty(arith as any, s => fastParse(s, {rightAssocMinus: true}), {
      observe: ['AddExp_minus'],
    }),
    {examples: [['a-b-c']], numRuns: 1}
  );
  assert.equal(
    (out.errorInstance as Error)?.message,
    [
      'Parser disagrees with the grammar on "a-b-c"',
      '  missing  AddExp_minus  0-3  "a-b"',
      '  extra    AddExp_minus  2-5  "b-c"',
    ].join('\n')
  );
});

test('the parser contract', () => {
  assert.throws(
    () => conformanceProperty(arith as any, fastParse, {observe: ['AddExp_times']}),
    /Can't observe 'AddExp_times': grammar Arith has no such rule/
  );
  assert.throws(
    () => conformanceProperty(arith as any, fastParse, {observe: ['number']}),
    /it's a lexical rule/
  );
  const run = (parse: (s: string) => unknown, observe: string[] = []) =>
    (
      fc.check(conformanceProperty(arith as any, parse, {observe}), {
        examples: [['1+2']],
        numRuns: 1,
      }).errorInstance as Error | null
    )?.message;
  // Without `observe`, any value other than null means "accepted".
  assert.equal(
    run(() => ({type: 'MyAST'})),
    undefined
  );
  assert.match(run(() => undefined)!, /Return null to reject an input/);
  assert.match(run(() => true, OBSERVED)!, /must return an array of spans/);
  assert.match(
    run(() => {
      throw new TypeError('oops');
    })!,
    /^Parser threw on "1\+2" \(the grammar accepts it\): TypeError: oops/
  );
});
