import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import * as ohm from 'ohm-js-legacy';

import {referenceParser} from '../index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf-8');
const json = ohm.grammar(read('../../lang-json/json.ohm'));

test('canonical trees', () => {
  const parse = referenceParser(json as any);
  assert.deepEqual(parse('{"a": [1, true]}'), [
    'Object_nonEmpty',
    '{',
    [
      'Pair',
      ['stringLiteral', '"a"'],
      ':',
      ['Array_nonEmpty', '[', ['numberLiteral', '1'], ',', ['True', 'true'], ']'],
    ],
    '}',
  ]);
  assert.equal(parse('{'), null);

  const g = ohm.grammar(`
    G {
      Start = ListOf<Item, ","> ";"
      Item = Item ("+" | "-") digit -- op
           | "-"* digit -- neg
      Pairs = (Key ":" digit)*
      Key = letter
    }
  `);
  const p = referenceParser(g as any);
  assert.deepEqual(p('1+2-3, --4;'), [
    'Start',
    [
      'NonemptyListOf',
      [
        'Item_op',
        ['Item_op', ['Item_neg', ['digit', '1']], '+', ['digit', '2']],
        '-',
        ['digit', '3'],
      ],
      ',',
      ['Item_neg', '-', '-', ['digit', '4']],
    ],
    ';',
  ]);
  // Children are in source order, even though Ohm stores iterations column by column.
  assert.deepEqual(referenceParser(g as any, {startRule: 'Pairs'})('a:1 b:2'), [
    'Pairs',
    ['letter', 'a'],
    ':',
    ['digit', '1'],
    ['letter', 'b'],
    ':',
    ['digit', '2'],
  ]);
});

test('canonical trees: lookaheads, and empty nodes', () => {
  const g = ohm.grammar(`
    G {
      Start = &(Item*) ListOf<Elem, ",">
      Item = "a"
      Elem = "a" -- a
           | -- empty
    }
  `);
  // Nothing from the lookahead; and the empty element is between the commas.
  assert.deepEqual(referenceParser(g as any)('a,,a'), [
    'Start',
    ['NonemptyListOf', ['Elem_a', 'a'], ',', ['Elem_empty'], ',', ['Elem_a', 'a']],
  ]);
});
