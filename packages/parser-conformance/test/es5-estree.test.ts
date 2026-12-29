import assert from 'node:assert/strict';
import test from 'node:test';

import {checkAcorn, extraInputs, isKnownDifference} from '../examples/es5-vs-acorn.ts';
import {es5, toESTree} from '../examples/es5-estree.ts';
import type {Corpus} from '../index.ts';
import {conformanceExamples} from '../src/conformance.ts';

const parse = (input: string): any => {
  const match = es5.match(input);
  return match.succeeded() ? toESTree(match) : null;
};

const corpusOf = (inputs: string[]): Corpus => ({
  comparison: 'ast',
  offsetUnit: 'utf16',
  entries: inputs.map(input => ({input, expected: parse(input)})),
});

test('ESTree reference: positions', () => {
  const texts = (input: string) => {
    const ans: string[] = [];
    JSON.stringify(parse(input), (_, v) => {
      if (v?.type) ans.push(`${v.type} ${input.slice(v.start, v.end)}`);
      return v;
    });
    return ans.slice(1); // Without the Program.
  };
  // An automatically inserted semicolon isn't part of the statement, or what contains it.
  assert.deepEqual(texts('if (a) (b) //;\n c ;'), [
    'IfStatement if (a) (b)',
    'Identifier a',
    'ExpressionStatement (b)',
    'Identifier b',
    'ExpressionStatement c ;',
    'Identifier c',
  ]);
});

test('ESTree reference: values', () => {
  const values = (input: string) => parse(`[${input}]`).body[0].expression.elements;
  assert.deepEqual(
    values('010, 0x1F, .5e1, 1e999, "\\x41\\u0042\\103\\n\\q\\\r\n", /[/]/g').map(
      (e: any) => e.value
    ),
    [8, 31, 5, null, 'ABC\nq', null]
  );
  assert.deepEqual(values(','), [null]);
  assert.deepEqual(values('/[/]/g')[0].regex, {pattern: '[/]', flags: 'g'});
});

test('ESTree reference: agrees with acorn', () => {
  checkAcorn(corpusOf(extraInputs));
  // A sample, to save time. For all of them, run `examples/es5-vs-acorn.ts`.
  const sample = conformanceExamples(es5).filter((_, i) => i % 20 === 0);
  checkAcorn(corpusOf(sample));
});

test('ESTree reference: the extra inputs are all valid', () => {
  for (const s of extraInputs) {
    assert.notEqual(parse(s), null, s);
    assert.ok(!isKnownDifference(s), s);
  }
});

test('known differences between acorn and the grammar', () => {
  for (const s of ['a() = 1', 'break', 'return', '/a/x', 'for (var a = 1 in b);', 'a\n/)/']) {
    assert.notEqual(parse(s), null, s);
    assert.ok(isKnownDifference(s), s);
  }
  // This took exponential time.
  assert.ok(!isKnownDifference(`)\n${'//'.repeat(1000)}${'/*a*/ '.repeat(1000)}`));
  assert.ok(isKnownDifference('3in a'));
  // Acorn's error is about the keyword, not the letter that it doesn't allow.
  assert.ok(isKnownDifference('a * default\u{1D491}'));
  assert.ok(!isKnownDifference('a * default + \u00e9'));
  for (const s of ['08', '"\\8"', 'a = 09.5']) {
    assert.equal(parse(s), null, s);
    assert.ok(isKnownDifference(s), s);
  }
  for (const s of ['a = 1', 'a b', 'var if']) assert.ok(!isKnownDifference(s), s);
});
