import test from 'ava';
import {grammar as v17Grammar} from '../src/main.js';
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

test('v18 grammar rejects alternatives only compatible with v17 arity', t => {
  // These load under v17 arity rules, but must be rejected under v18 rules.
  t.throws(() => grammar('G { Start = ("a" "b")* | "c" "d" }'), {
    message: /inconsistent arity/i,
  });
  t.throws(() => grammar('G { Start = &("a" "b") | "c" "d" }'), {
    message: /inconsistent arity/i,
  });
  t.throws(() => grammar('G { Start = "x"? | "y" "z" }'), {
    message: /inconsistent arity/i,
  });
  t.throws(() => grammar('G { Start = Inner\n Inner = ("a" "b")+ | "c" "d" }'), {
    message: /Inner.*inconsistent arity|inconsistent arity.*Inner/is,
  });

  // The default (v17) entry point is unchanged.
  t.notThrows(() => v17Grammar('G { Start = ("a" "b")* | "c" "d" }'));
});

test('v18 grammar accepts alternatives consistent under v17 and v18 arity', t => {
  const g = grammar('G { Start = ("c" "d")+ | ("a" "b")+ | ("x" "y")? }');
  t.true(g.match('abab').succeeded());
  t.true(g.match('cdcd').succeeded());
  t.true(g.match('xy').succeeded());
  t.true(g.match('').succeeded());
  t.is(g.match('cd').getCstRoot().children.length, 1);

  t.notThrows(() => grammar('G { Start = &"a" "a" | ~"b" "c" }'));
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

test('v18 grammar matches alternatives that are only consistent under v18 arity', t => {
  const g = grammar('G { Start = X "z"\n X = "c" | ("a" "b")* }');

  const cRoot = g.match('cz').getCstRoot();
  t.deepEqual(
    cRoot.children.map(c => c.ctorName),
    ['X', '_terminal']
  );
  const [cX] = cRoot.children;
  t.is(cX.children.length, 1);
  t.true(cX.children[0].isTerminal());

  const zX = g.match('z').getCstRoot().children[0];
  t.is(zX.children.length, 1);
  t.true(zX.children[0].isList());
  t.is(zX.children[0].children.length, 0);
  t.deepEqual(range(zX.children[0]), [0, 0]);

  t.true(g.match('ababz').succeeded());
  const abX = g.match('ababz').getCstRoot().children[0];
  t.is(abX.children.length, 1);
  const abList = abX.children[0];
  t.true(abList.isList());
  t.deepEqual(range(abList), [0, 4]);
  t.deepEqual(
    abList.collect((a, b) => a.sourceString + b.sourceString),
    ['ab', 'ab']
  );

  // A v18-only rule can be used inside another iteration.
  const nested = grammar('G { Start = X+\n X = ("a" "b")+ | "c" }');
  t.true(nested.match('cabc').succeeded());
  const list = nested.match('cabc').getCstRoot().children[0];
  t.deepEqual(
    list.children.map(x => x.sourceString),
    ['c', 'ab', 'c']
  );
});

test('v18 CST: built-in list rules', t => {
  const root = getCst('G { Start = ListOf<letter, ","> }', 'a,b,c');
  const listOf = root.children[0];
  t.is(listOf.ctorName, 'ListOf');
  const nonempty = listOf.children[0];
  t.is(nonempty.ctorName, 'NonemptyListOf');
  t.is(nonempty.children.length, 2);
  const [first, rest] = nonempty.children;
  t.is(first.sourceString, 'a');
  t.true(rest.isList());
  t.deepEqual(range(rest), [1, 5]);
  t.deepEqual(
    rest.collect((sep, elem) => [sep.sourceString, elem.sourceString]),
    [
      [',', 'b'],
      [',', 'c'],
    ]
  );

  const empty = getCst('G { Start = ListOf<letter, ","> }', '').children[0];
  t.is(empty.children[0].ctorName, 'EmptyListOf');
});

// Serializes a CST (through the v17 semantics API) so that the results for
// v17 and v18 grammars can be compared.
function shapeOperation(g) {
  return g.createSemantics().addOperation('shape', {
    _nonterminal(...children) {
      return [this.ctorName, this.source.startIdx, children.map(c => c.shape())];
    },
    _iter(...children) {
      return [
        this.isOptional() ? '_opt' : '_iter',
        this.source.startIdx,
        this.source.endIdx,
        children.map(c => c.shape()),
      ];
    },
    _terminal() {
      return [this.sourceString, this.source.startIdx];
    },
  });
}

const semanticsCases = [
  ['G { Start = ("a" "b")* "c"? }', ['', 'ab', 'ababc', 'c']],
  ['G { Start = ("ab"* "c")+ }', ['cababc', 'c']],
  ['G { Start = (("a" "b")? "c")+ }', ['cabc', 'abc']],
  ['G { Start = "a"* "b"* }', ['', 'aab', 'bb']],
  ['G { Start = ListOf<Pair, ",">\n Pair = letter ":" digit? }', ['', 'a:1, b: , c:2']],
  ['G { Start = letter+ ~"x" }', ['abc']],
];

test('semantics on v18 grammars see the same CST as on v17 grammars', t => {
  for (const [source, inputs] of semanticsCases) {
    const v17 = v17Grammar(source);
    const v18 = grammar(source);
    const v17Shape = shapeOperation(v17);
    const v18Shape = shapeOperation(v18);
    for (const input of inputs) {
      const v17Match = v17.match(input);
      const v18Match = v18.match(input);
      t.true(v17Match.succeeded(), `${source} / ${JSON.stringify(input)}`);
      t.true(v18Match.succeeded(), `${source} / ${JSON.stringify(input)}`);
      t.deepEqual(
        v18Shape(v18Match).shape(),
        v17Shape(v17Match).shape(),
        `${source} / ${JSON.stringify(input)}`
      );
    }
  }
});

test('built-in semantics work on v18 grammars', t => {
  const g = grammar('G { Start = ListOf<letter, ","> }');
  const s = g.createSemantics().addOperation('letters', {
    Start(list) {
      return list.asIteration().children.map(c => c.sourceString);
    },
  });
  t.deepEqual(s(g.match('a,b,c')).letters(), ['a', 'b', 'c']);
  t.deepEqual(s(g.match('')).letters(), []);
});

test('semantics are rejected for grammars only valid under v18 arity', t => {
  const g = grammar('G { Start = ("a" "b")* | "c" }');
  t.throws(() => g.createSemantics(), {
    message: /only valid under v18 arity rules[\s\S]*inconsistent arity/,
  });

  const sub = grammars(`
    G { Start = ("a" "b")* | "c" }
    H <: G { Other = "x" }
  `).H;
  t.throws(() => sub.createSemantics(), {message: /only valid under v18 arity rules/});
});

test('tracing works on v18 grammars', t => {
  const g = grammar('G { Start = "c" | ("a" "b")* }');
  t.true(g.trace('abab').succeeded);
  t.true(g.trace('c').succeeded);
});
