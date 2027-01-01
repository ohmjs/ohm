import test from 'ava';
import * as ohm from '../index.mjs';
import {ExperimentalIndentationSensitive as IndentationSensitive} from '../src/main.js';
import {getCstRoot, grammar} from '../src/v18.js';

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
  // This characterizes the interpreter's source spans. Final ownership of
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
});

test('v18 grammar accepts alternatives using v18 tree arity', t => {
  // An iteration or optional counts as one child in v18, regardless of how
  // many children its inner expression has.
  t.notThrows(() => grammar('G { Start = ("a" "b")* | "c" }'));
  t.notThrows(() => grammar('G { Start = ("a" "b")? | "c" }'));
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

const shape = node =>
  node.children.length === 0
    ? `${node.ctorName}:${node.sourceString}`
    : `${node.ctorName}(${node.children.map(shape).join(' ')})`;

test('v18 CST: positive lookahead failures describe the inner expression', t => {
  const g = grammar('G { start = &"a" letter }');
  t.is(g.match('1').shortMessage, 'Line 1, col 1: expected "a"');
});

test('v18 parameters are checked using v18 arity', t => {
  const g = grammar('G { start = wrap<("a" "b")*>  wrap<x> = x }');
  t.is(shape(g.match('ab').getCstRoot()), 'start(wrap(_list(_seq(_terminal:a _terminal:b))))');
  t.throws(() => grammar('G { start = wrap<&"a"> "a"  wrap<x> = x }'), {
    message: /&"a" has arity 0, but parameter expressions must have arity 1/,
  });
});

test('v18 CST: built-in list rules', t => {
  const root = getCst('G { Start = ListOf<"a", ","> }', 'a, a');
  t.is(
    shape(root),
    'Start(ListOf(NonemptyListOf(_terminal:a _list(_seq(_terminal:, _terminal:a)))))'
  );
});

test('v18 CST: left recursion', t => {
  const root = getCst('G { Exp = Exp ("+" digit)+ "!" -- plus\n | digit }', '1+2+3!+4!');
  t.is(root.sourceString, '1+2+3!+4!');
  const plus = root.children[0];
  t.is(plus.ctorName, 'Exp_plus');
  t.is(plus.children.length, 3);
  t.deepEqual(range(plus.children[1]), [6, 8]);
  const inner = plus.children[0].children[0];
  t.deepEqual(
    inner.children[1].collect((_, d) => d.sourceString),
    ['2', '3']
  );
});

test('v18 CST: reused nodes have correct positions with incremental parsing', t => {
  const g = grammar('G { Start = Item*  Item = letter+ ("=" digit+)? ";" }');
  const matcher = g.matcher();
  matcher.setInput('a=1; bc=23; d;');
  const before = matcher.match().getCstRoot();
  const shapeBefore = shape(before);

  matcher.replaceInputRange(0, 1, 'xyz');
  const input = matcher.getInput();
  const after = matcher.match().getCstRoot();
  const fresh = g.match(input).getCstRoot();

  const withRanges = n => [n.ctorName, n.sourceString, range(n), n.children.map(withRanges)];
  t.deepEqual(withRanges(after), withRanges(fresh));
  t.is(shape(before), shapeBefore);
});

test('v18 grammars can be traced', t => {
  const trace = grammar('G { start = (&"a" "a" "b")* "c"? }').trace('ab');
  t.true(trace.succeeded);
  t.is(shape(trace.result.getCstRoot()), 'start(_list(_seq(_terminal:a _terminal:b)) _opt:)');
});

test('v18 grammars can extend v17 grammars', t => {
  const Base = ohm.grammar('Base { start = &"a" letter ("b" "c")* }');
  const g = grammar('G <: Base {}', {Base});
  t.is(
    shape(g.match('abc').getCstRoot()),
    'start(letter(lower(_terminal:a)) _list(_seq(_terminal:b _terminal:c)))'
  );
  // ...without affecting the supergrammar.
  t.is(Base.match('abc')._cst.numChildren(), 4);

  const I = grammar('I <: IndentationSensitive { Start = (indent any dedent)? }', {
    IndentationSensitive,
  });
  t.is(
    shape(I.match('  x').getCstRoot().children[0].children[0].children[1]),
    'any(_terminal:x)'
  );
});

test('inherited rules are checked using the arity rules of the subgrammar', t => {
  const message = /inconsistent arity/i;
  const V17 = ohm.grammar('V17 { start = ("a" "b")* | "c" "d" }');
  t.throws(() => grammar('G <: V17 {}', {V17}), {message});
  // It's ok if the offending rule is overridden.
  t.notThrows(() => grammar('G <: V17 { start := "a" }', {V17}));

  const V18 = grammar('V18 { start = ("a" "b")* | "c" }');
  t.throws(() => ohm.grammar('G <: V18 {}', {V18}), {message});
});

test('v18 grammars survive a round trip through a recipe', t => {
  const g = grammar('G { start = &"a" ("a" "b")* | "c" }');
  const g2 = ohm.makeRecipe(JSON.parse(g.toRecipe()));
  t.is(shape(g2.match('ab').getCstRoot()), shape(g.match('ab').getCstRoot()));
});

test('unsupported combinations of v17 and v18 APIs throw', t => {
  const message = /Semantics are not supported yet for v18 grammars/;
  const g = grammar('G { start = "a" }');
  t.throws(() => g.createSemantics(), {message});
  t.throws(() => g.extendSemantics(ohm.grammar('G { start = "a" }').createSemantics()), {
    message,
  });
  t.throws(() => getCstRoot(ohm.grammar('G { start = "a" }').match('a')), {
    message: /requires a grammar that was created with the 'ohm-js\/v18' entry point/,
  });
});
