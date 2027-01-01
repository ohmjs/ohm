import test from 'ava';
import * as ohm from '../index.mjs';
import {grammar as v18Grammar} from '../src/v18.js';

test('v17 matching remains column-based', t => {
  const g = ohm.grammar('G { Start = (letter digit)* }');
  const result = g.match('a1b2');
  t.true(result.succeeded());

  const node = result._cst.children[0];
  t.is(result._cst.children.length, 2);
  t.true(node.isIteration());
  t.is(node.ctorName, '_iter');
  t.is(node.children.length, 2);
  t.true(result._cst.children.every(child => child.isIteration()));
});

test('v18 matching builds native list and sequence nodes', t => {
  const g = v18Grammar('G { Start = (letter digit)* }');
  const result = g.match('a1b2');
  t.true(result.succeeded());

  t.is(result._cst.children.length, 1);
  const list = result._cst.children[0];
  t.true(list.isList());
  t.false(list.isOptional());
  t.is(list.ctorName, '_list');
  t.is(list.children.length, 2);

  const [firstRow, secondRow] = list.children;
  t.true(firstRow.isSeq());
  t.is(firstRow.ctorName, '_seq');
  t.is(firstRow.children.length, 2);
  t.is(firstRow.matchLength, 2);
  t.deepEqual(firstRow.childOffsets, [0, 1]);
  t.deepEqual(secondRow.childOffsets, [0, 1]);
  t.deepEqual(list.childOffsets, [0, 2]);
});

test('v18 matching builds native optional nodes', t => {
  const g = v18Grammar('G { Start = ("a" "b")? }');

  const present = g.match('ab');
  t.true(present.succeeded());
  const presentOpt = present._cst.children[0];
  t.true(presentOpt.isOptional());
  t.is(presentOpt.children.length, 1);
  t.true(presentOpt.children[0].isSeq());

  const absent = g.match('');
  t.true(absent.succeeded());
  const absentOpt = absent._cst.children[0];
  t.true(absentOpt.isOptional());
  t.is(absentOpt.children.length, 0);
});

test('v18 grammar semantics receive one child per iteration', t => {
  const g = v18Grammar('G { Start = ("a"* "b")* }');
  const s = g.createSemantics().addOperation('rows', {
    Start(rows) {
      return rows.collect((as, b) => [as.numChildren, b.sourceString]);
    },
  });

  const result = g.match('aab ab');
  t.true(result.succeeded());
  t.deepEqual(s(result).rows(), [
    [2, 'b'],
    [1, 'b'],
  ]);
});
