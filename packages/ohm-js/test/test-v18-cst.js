import test from 'ava';
import {grammar as v17Grammar} from '../index.mjs';
import {grammar, grammars} from '../src/v18.js';

const range = node => [node.source.startIdx, node.source.endIdx];

function getCst(source, input) {
  const result = grammar(source).match(input);
  if (!result.succeeded()) {
    throw new Error(`Unexpected match failure for ${JSON.stringify(input)}`);
  }
  return result.getCstRoot();
}

test('v18 CST: repetitions produce list nodes', t => {
  const root = getCst('G { Start = "a"* ("b" "c")+ }', 'aabcbc');
  t.is(root.ctorName, 'Start');
  t.is(root.children.length, 2);

  const [aList, bcList] = root.children;
  t.true(aList.isList());
  t.is(aList.ctorName, '_list');
  t.deepEqual(range(aList), [0, 2]);
  t.is(aList.sourceString, 'aa');
  t.deepEqual(
    aList.children.map(c => c.sourceString),
    ['a', 'a']
  );
  t.true(aList.children.every(c => c.isTerminal()));

  t.true(bcList.isList());
  t.is(bcList.ctorName, '_list');
  t.deepEqual(range(bcList), [2, 6]);
  t.is(bcList.sourceString, 'bcbc');
  t.is(bcList.children.length, 2);
  for (const row of bcList.children) {
    t.true(row.isSeq());
    t.is(row.children.length, 2);
    t.deepEqual(
      row.children.map(c => c.sourceString),
      ['b', 'c']
    );
  }
});

test('v18 CST: an empty repetition is still a list node', t => {
  const root = getCst('G { Start = "a"* }', '');
  t.is(root.children.length, 1);

  const list = root.children[0];
  t.true(list.isList());
  t.is(list.ctorName, '_list');
  t.deepEqual(range(list), [0, 0]);
  t.is(list.sourceString, '');
  t.is(list.matchLength, 0);
  t.is(list.children.length, 0);
});

test('v18 CST: optionals are present or absent nodes', t => {
  const source = 'G { Start = "a"? ("b" "c")? }';

  const rootA = getCst(source, 'a');
  t.is(rootA.children.length, 2);
  const [presentA, absentBC] = rootA.children;
  t.true(presentA.isOptional());
  t.true(presentA.isPresent());
  t.false(presentA.isEmpty());
  t.is(presentA.children.length, 1);
  t.true(presentA.children[0].isTerminal());
  t.is(presentA.sourceString, 'a');

  t.true(absentBC.isOptional());
  t.false(absentBC.isPresent());
  t.true(absentBC.isEmpty());
  t.is(absentBC.children.length, 0);
  t.deepEqual(range(absentBC), [1, 1]);
  t.is(absentBC.sourceString, '');
  t.is(
    absentBC.ifPresent(() => 'present'),
    undefined
  );
  t.is(
    absentBC.ifPresent(
      () => 'present',
      () => 'missing'
    ),
    'missing'
  );

  const rootBC = getCst(source, 'bc');
  t.is(rootBC.children.length, 2);
  const [absentA, presentBC] = rootBC.children;
  t.false(absentA.isPresent());
  t.true(absentA.isEmpty());

  t.true(presentBC.isOptional());
  t.true(presentBC.isPresent());
  t.is(presentBC.children.length, 1);
  const bcSeq = presentBC.children[0];
  t.true(bcSeq.isSeq());
  t.is(bcSeq.ctorName, '_seq');
  t.deepEqual(
    bcSeq.children.map(c => c.sourceString),
    ['b', 'c']
  );
  t.is(presentBC.sourceString, 'bc');
});

test('v18 CST: collect, ifPresent, and unpack support trailing arguments', t => {
  // Issue #633 promises that callbacks may ignore trailing arguments. Note
  // that the current Wasm runtime enforces exact callback arity, so that
  // divergence needs to be resolved before sharing this suite across engines.
  const listRoot = getCst('G { Start = ("a" "b")* }', 'abab');
  const list = listRoot.children[0];
  t.deepEqual(
    list.collect((a, b) => a.sourceString + b.sourceString),
    ['ab', 'ab']
  );
  t.deepEqual(
    list.collect(a => a.sourceString),
    ['a', 'a']
  );

  const optRoot = getCst('G { Start = ("a" "b")? }', 'ab');
  const opt = optRoot.children[0];
  t.is(
    opt.ifPresent((a, b) => a.sourceString + b.sourceString),
    'ab'
  );
  t.is(
    opt.ifPresent(a => a.sourceString),
    'a'
  );

  const seq = opt.children[0];
  t.is(
    seq.unpack((a, b) => a.sourceString + b.sourceString),
    'ab'
  );
  t.is(
    seq.unpack(a => a.sourceString),
    'a'
  );
});

test('v18 CST: positive lookahead does not add a child', t => {
  const root = getCst('G { Start = &("a" "b") "a" "b" }', 'ab');
  t.deepEqual(
    root.children.map(c => c.sourceString),
    ['a', 'b']
  );
  t.true(root.children.every(c => c.isTerminal()));

  const listRoot = getCst('G { Start = (&"a" "a")+ }', 'aa');
  t.is(listRoot.children.length, 1);
  const list = listRoot.children[0];
  t.true(list.isList());
  t.deepEqual(
    list.children.map(c => c.sourceString),
    ['a', 'a']
  );
});

test('v18 CST: source ranges account for implicit whitespace', t => {
  // This characterizes the legacy preview's source spans. Final ownership of
  // leading and trailing whitespace for v18 is still being specified in #633.
  const root = getCst('G { Start = "a"* "b"* }', ' a a  b b ');
  t.deepEqual(range(root), [1, 9]);
  t.is(root.sourceString, 'a a  b b');

  t.is(root.children.length, 2);
  const [aList, bList] = root.children;

  t.deepEqual(range(aList), [1, 4]);
  t.is(aList.sourceString, 'a a');
  t.deepEqual(aList.children.map(range), [
    [1, 2],
    [3, 4],
  ]);

  t.deepEqual(range(bList), [6, 9]);
  t.is(bList.sourceString, 'b b');
  t.deepEqual(bList.children.map(range), [
    [6, 7],
    [8, 9],
  ]);
});

test('v18 CST: lists and optionals preserve nonterminal children and kinds', t => {
  const root = getCst(
    `G {
      Start = item* ":" item?
      item = letter
    }`,
    ' a b : c '
  );
  t.is(root.children.length, 3);

  const [itemsList, colon, optItem] = root.children;
  t.true(itemsList.isList());
  t.deepEqual(range(itemsList), [1, 4]);
  t.is(itemsList.sourceString, 'a b');
  t.is(itemsList.children.length, 2);
  for (const item of itemsList.children) {
    t.true(item.isNonterminal());
    t.is(item.ctorName, 'item');
    t.false(item.isSyntactic());
    t.true(item.isLexical());
  }
  t.deepEqual(itemsList.children.map(range), [
    [1, 2],
    [3, 4],
  ]);

  t.true(colon.isTerminal());
  t.is(colon.sourceString, ':');

  t.true(optItem.isOptional());
  t.true(optItem.isPresent());
  t.is(optItem.children.length, 1);
  t.deepEqual(range(optItem), [7, 8]);
  const item = optItem.children[0];
  t.true(item.isNonterminal());
  t.is(item.ctorName, 'item');
  t.is(item.sourceString, 'c');
  t.deepEqual(range(item), [7, 8]);
});

test('v18 CST: adjacent non-empty repetitions are separate list nodes', t => {
  const root = getCst('G { Start = "a"* "b"* }', 'aabb');
  t.is(root.children.length, 2);
  t.true(root.children[0].isList());
  t.true(root.children[1].isList());
  t.deepEqual(
    root.children.map(c => c.children.map(item => item.sourceString)),
    [
      ['a', 'a'],
      ['b', 'b'],
    ]
  );
});

test('v18 CST: getCstRoot rejects matches from v17 grammars', t => {
  const result = v17Grammar('G { Start = "a"* }').match('aa');
  t.true(result.succeeded());
  t.throws(() => result.getCstRoot(), {
    message: /Cannot get CST root from a match with a v17 grammar/,
  });
});

test('v18 CST: adjacent empty repetitions stay separate', t => {
  const listsRoot = getCst('G { Start = "a"* "b"* }', '');
  t.is(listsRoot.children.length, 2);
  t.true(listsRoot.children[0].isList());
  t.true(listsRoot.children[1].isList());
  t.is(listsRoot.children[0].children.length, 0);
  t.is(listsRoot.children[1].children.length, 0);

  const optsRoot = getCst('G { Start = "a"? "b"? }', '');
  t.is(optsRoot.children.length, 2);
  t.true(optsRoot.children[0].isOptional());
  t.true(optsRoot.children[1].isOptional());
  t.true(optsRoot.children[0].isEmpty());
  t.true(optsRoot.children[1].isEmpty());

  const listOptRoot = getCst('G { Start = "a"* "b"? }', '');
  t.is(listOptRoot.children.length, 2);
  t.true(listOptRoot.children[0].isList());
  t.true(listOptRoot.children[1].isOptional());
  t.is(listOptRoot.children[0].children.length, 0);
  t.true(listOptRoot.children[1].isEmpty());

  const optListRoot = getCst('G { Start = "a"? "b"* }', '');
  t.is(optListRoot.children.length, 2);
  t.true(optListRoot.children[0].isOptional());
  t.true(optListRoot.children[1].isList());
  t.true(optListRoot.children[0].isEmpty());
  t.is(optListRoot.children[1].children.length, 0);
});

test('v18 CST: nested repetitions and optionals keep their node kinds', t => {
  const listRoot = getCst('G { Start = ("ab"* "c")+ }', 'cababc');
  t.is(listRoot.children.length, 1);
  const outerList = listRoot.children[0];
  t.true(outerList.isList());
  t.is(outerList.children.length, 2);
  t.true(outerList.children.every(row => row.isSeq()));

  const [firstRow, secondRow] = outerList.children;
  t.is(firstRow.children.length, 2);
  t.true(firstRow.children[0].isList());
  t.is(firstRow.children[0].children.length, 0);
  t.true(firstRow.children[1].isTerminal());
  t.deepEqual(range(firstRow), [0, 1]);
  t.deepEqual(range(firstRow.children[0]), [0, 0]);
  t.deepEqual(range(secondRow), [1, 6]);

  t.true(secondRow.children[0].isList());
  t.is(secondRow.children[0].children.length, 2);
  t.true(secondRow.children[1].isTerminal());

  const optRoot = getCst('G { Start = (("a" "b")? "c")+ }', 'cabc');
  const outerOptList = optRoot.children[0];
  t.true(outerOptList.isList());
  t.is(outerOptList.children.length, 2);
  t.true(outerOptList.children.every(row => row.isSeq()));

  const [rowWithEmptyOpt, rowWithFullOpt] = outerOptList.children;
  t.is(rowWithEmptyOpt.children.length, 2);
  t.true(rowWithEmptyOpt.children[0].isOptional());
  t.true(rowWithEmptyOpt.children[0].isEmpty());
  t.true(rowWithEmptyOpt.children[1].isTerminal());

  t.is(rowWithFullOpt.children.length, 2);
  const fullOpt = rowWithFullOpt.children[0];
  t.true(fullOpt.isOptional());
  t.true(fullOpt.isPresent());
  t.is(fullOpt.children.length, 1);
  t.true(fullOpt.children[0].isSeq());
  t.deepEqual(
    fullOpt.children[0].children.map(c => c.sourceString),
    ['a', 'b']
  );
  t.true(rowWithFullOpt.children[1].isTerminal());
  t.deepEqual(range(fullOpt.children[0]), [1, 3]);
});

test('v18 grammar accepts alternatives using v18 tree arity', t => {
  // An iteration or optional counts as one child in v18, regardless of how
  // many children its inner expression has.
  t.notThrows(() => grammar('G { Start = ("a" "b")* "!" | "c" "!" }'));
  t.notThrows(() => grammar('G { Start = ("a" "b")? "!" | "c" "!" }'));

  const star = grammar('G { Start = ("a" "b")* "!" | "c" "!" }');
  t.true(star.match('abab!').succeeded());
  t.true(star.match('c!').succeeded());
  t.deepEqual(
    star
      .match('abab!')
      .getCstRoot()
      .children[0].children.map(row => row.children.map(c => c.sourceString)),
    [
      ['a', 'b'],
      ['a', 'b'],
    ]
  );

  const opt = grammar('G { Start = ("a" "b")? "!" | "c" "!" }');
  t.true(opt.match('ab!').succeeded());
  t.true(opt.match('!').succeeded());
  t.true(opt.match('c!').succeeded());
});

test('v18 grammar rejects alternatives only compatible with v17 arity', t => {
  // These load under v17 arity rules, but must be rejected under v18 rules.
  t.throws(() => grammar('G { Start = ("a" "b")* | "c" "d" }'), {
    message: /inconsistent arity/i,
  });
  t.throws(() => grammar('G { Start = &("a" "b") | "c" "d" }'), {
    message: /inconsistent arity/i,
  });
});

test('v18 grammar mode is inherited by subgrammars', t => {
  const base = grammar('G { Start = ("a" "b")* }');
  const ns = grammars('H <: G { Start += "c" }', {G: base});
  t.true(ns.H.v18);
  t.true(ns.H.match('abab').succeeded());
  t.true(ns.H.match('c').succeeded());

  const v17 = v17Grammar('G { Start = "x" }');
  t.throws(() => grammars('H <: G {}', {G: v17}), {
    message: /different Ohm version/i,
  });
});

test('v18 parameterized rules validate argument arity using v18 rules', t => {
  const g = grammar('G { Start = W<("a" "b")*> W<x> = x }');
  t.true(g.match('abab').succeeded());

  t.throws(() => grammar('G { Start = W<digit digit> W<x> = x }'), {
    message: /Invalid parameter to rule W/,
  });

  t.throws(() => v17Grammar('G { Start = W<("a" "b")*> W<x> = x }'), {
    message: /Invalid parameter to rule W/,
  });
});
