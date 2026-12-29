import assert from 'node:assert/strict';
import test from 'node:test';

import fc from 'fast-check';

import {assertConformance, conformanceProperty} from '../index.ts';
import {fastJson} from './fixtures/fastJson.ts';
import {json, toAST} from './fixtures/json.ts';

const g = json as any;

/** Checks a single input. */
const check = (input: string, parse: (s: string) => unknown, opts: object = {toAST}) =>
  (
    fc.check(conformanceProperty(g, parse, opts), {examples: [[input]], numRuns: 1})
      .errorInstance as Error | null
  )?.message;

test('toAST: the correct parser conforms', () => {
  assertConformance(g, fastJson, {toAST, seed: 1, numRuns: 500});
});

test('toAST: error messages', () => {
  assert.equal(
    check('[1, "2"]', s => fastJson(s, 'internedNumbers')),
    'Parser disagrees with the grammar on "[1, \\"2\\"]"\n' +
      '  at elements[1].type: expected "String", got "Number"'
  );
  const parse = () => ({type: 'Array', start: 0, end: 3, elements: [], extra: new Map()});
  assert.equal(
    check('[1]', parse),
    [
      'Parser disagrees with the grammar on "[1]"',
      '  at elements.length: expected 1, got 0',
      '  at extra: expected nothing, got [object Map]',
    ].join('\n')
  );
});

test('toAST: only JSON values are allowed', () => {
  const message = (value: unknown) =>
    check('[1]', fastJson, {toAST: () => ({type: 'X', items: [{value}]})});
  for (const v of [-0, NaN, 1n, /x/, new Map(), () => {}]) {
    assert.match(
      message(v)!,
      /`toAST` must return a JSON value, but on .*items\[0\]\.value is/
    );
  }
  assert.match(check('1', fastJson, {toAST: () => null})!, /`toAST` returned null/);
  // A property that's undefined is the same as a missing one.
  const reference = {toAST: () => ({a: 1, b: undefined})};
  assert.equal(
    check('1', () => ({a: 1}), reference),
    undefined
  );
  assert.equal(
    check('1', () => ({a: 1, c: undefined}), reference),
    undefined
  );
});

test('AST comparison preserves JSON keys and ignores inherited values', () => {
  const reference = {toAST: () => ({['__proto__']: 42})};
  assert.match(check('1', () => ({}), reference)!, /__proto__: expected 42, got nothing/);
  assert.equal(check('1', reference.toAST, reference), undefined);
  assert.match(
    check('1', () => Object.create({type: 'Number'}), {
      toAST: () => ({type: 'Number'}),
    })!,
    /type: expected "Number", got nothing/
  );
});

test('false is neither a rejection nor an acceptance', () => {
  assert.match(check('[', () => false, {})!, /returned false.*Return null to reject/);
});
