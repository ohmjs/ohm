import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import * as ohm from 'ohm-js-legacy';

import {checkAcorn, extraInputs} from '../examples/es5-vs-acorn.ts';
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

test('ESTree positions: parentheses, comments and inserted semicolons', () => {
  const input = ' if (a) (b) //;\n c ; ';
  const program = parse(input);
  const [branch, next] = program.body;
  const text = (n: {start: number; end: number}) => input.slice(n.start, n.end);
  assert.equal(text(program), input);
  assert.equal(text(branch), 'if (a) (b)');
  assert.equal(text(branch.test), 'a');
  assert.equal(text(branch.consequent), '(b)');
  assert.equal(text(branch.consequent.expression), 'b');
  assert.equal(text(next), 'c ;');
  assert.equal(text(next.expression), 'c');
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

test('ESTree reference: round a long octal literal only once', () => {
  const input = '04000000000000000011';
  assert.equal(parse(input).body[0].expression.value, Number(`0o${input}`));
  checkAcorn(corpusOf([input]));
});

test('a Unicode character inside a string cannot hide an AST mismatch', () => {
  const corpus = corpusOf(['"\u1885"']);
  corpus.entries[0].expected = {type: 'Wrong'};
  assert.throws(() => checkAcorn(corpus), /expected "Wrong", got "Program"/);
});

test('ESTree reference: agrees with Acorn', () => {
  assert.equal(checkAcorn(corpusOf(extraInputs)).accepted, extraInputs.length);
  // The standalone script checks the full set of examples.
  const sample = conformanceExamples(es5).filter((_, i) => i % 20 === 0);
  checkAcorn(corpusOf(sample));
});

test('known differences between Acorn and the grammar', () => {
  const ohmOnly = [
    'a() = 1',
    'break',
    'return',
    '/a/x',
    'for (var a = 1 in b);',
    'a\n/)/',
  ];
  const acornOnly = [
    '08',
    '"\\8"',
    '"\\68"',
    '"\\019"',
    'a = 09.5',
    '\u1885',
    'if (a) function f() {}',
    '{ function f() {} }',
  ];
  const corpus = corpusOf([...ohmOnly, ...acornOnly]);
  for (const {input, expected} of corpus.entries) {
    assert.equal(expected !== null, ohmOnly.includes(input), input);
  }
  assert.equal(checkAcorn(corpus).skipped, corpus.entries.length);
});

test('fixed lexical bugs are rejected instead of skipped', () => {
  const inputs = ['3in a', 'a * default\u{1D491}', 'var \u{10400};', 'var a\u{10400};'];
  const corpus = corpusOf(inputs);
  for (const {input, expected} of corpus.entries) {
    assert.equal(expected, null, input);
  }
  assert.deepEqual(checkAcorn(corpus), {accepted: 0, rejected: inputs.length, skipped: 0});
});

test('ES6 identifiers allow letters outside the BMP', () => {
  const dir = new URL('../../../examples/ecmascript/src/', import.meta.url);
  const es5 = ohm.grammars(fs.readFileSync(new URL('es5.ohm', dir), 'utf-8')).ES5;
  const es6 = ohm.grammar(fs.readFileSync(new URL('es6.ohm', dir), 'utf-8'), {ES5: es5});
  for (const cp of [0x10400, 0x1d491]) {
    const char = String.fromCodePoint(cp);
    assert.equal(es5.match(`var ${char};`).succeeded(), false, `ES5 start U+${cp.toString(16)}`);
    assert.equal(es5.match(`var a${char};`).succeeded(), false, `ES5 part U+${cp.toString(16)}`);
    assert.equal(es6.match(`var ${char};`).succeeded(), true, `ES6 start U+${cp.toString(16)}`);
    assert.equal(es6.match(`var a${char};`).succeeded(), true, `ES6 part U+${cp.toString(16)}`);
  }
});

test('count matching rejections even if the input resembles a known difference', () => {
  const inputs = ['a * default + \u00e9', 'a b', 'var if', 'return )', '08 +'];
  assert.equal(checkAcorn(corpusOf(inputs)).rejected, inputs.length);
});

test('the slash check handles long runs of comments without backtracking', () => {
  const corpus = corpusOf([`)\n${'//'.repeat(1000)}${'/*a*/ '.repeat(1000)}`]);
  corpus.entries[0].expected = {};
  assert.throws(() => checkAcorn(corpus), /Parser rejects/);
});
