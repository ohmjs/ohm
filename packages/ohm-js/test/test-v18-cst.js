import test from 'ava';
import * as ohm from '../index.mjs';
import {grammar, grammars} from '../src/v18.js';

const range = node => [node.source.startIdx, node.source.endIdx];

function getCst(source, input) {
  const result = grammar(source).match(input);
  if (!result.succeeded()) {
    throw new Error(`Unexpected match failure for ${JSON.stringify(input)}`);
  }
  return result.getCstRoot();
}

// Returns a compact description of a CST, including the kind and source range of each node.
function describe(node) {
  const [start, end] = range(node);
  const label = `${node.isTerminal() ? node.sourceString : node.ctorName}@${start}-${end}`;
  return node.children.length === 0 ? label : [label, ...node.children.map(describe)];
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

test('v18 CST: an optional may contain an empty match', t => {
  const source = 'G { start = ("a"*)? "b" }';
  t.deepEqual(describe(getCst(source, 'b')), [
    'start@0-1',
    ['_opt@0-0', '_list@0-0'],
    'b@0-1',
  ]);
  t.deepEqual(describe(getCst(source, 'ab')), [
    'start@0-2',
    ['_opt@0-1', ['_list@0-1', 'a@0-1']],
    'b@1-2',
  ]);

  // There is nothing to bind here, but the optional itself is still a child.
  t.deepEqual(describe(getCst('G { start = (~"a")? "b" }', 'b')), [
    'start@0-1',
    '_opt@0-0',
    'b@0-1',
  ]);
});

test('v18 CST: each row keeps its own bindings', t => {
  // Alternatives inside `#` are not checked for uniform arity.
  const root = getCst('G { start = "<" #("a" | "b" "c")* ">" }', '<abca>');
  t.deepEqual(describe(root), [
    'start@0-6',
    '<@0-1',
    ['_list@1-5', 'a@1-2', ['_seq@2-4', 'b@2-3', 'c@3-4'], 'a@4-5'],
    '>@5-6',
  ]);
});

test('v18 CST: source ranges in nested sequences and empty nodes', t => {
  const root = getCst('G { Start = "x" ("(" ("a" "b"?)* ")")+ }', ' x ( a b a ) ( ) ');
  t.deepEqual(describe(root), [
    'Start@1-16',
    'x@1-2',
    [
      '_list@3-16',
      [
        '_seq@3-12',
        '(@3-4',
        [
          '_list@5-10',
          ['_seq@5-8', 'a@5-6', ['_opt@7-8', 'b@7-8']],
          ['_seq@9-10', 'a@9-10', '_opt@10-10'],
        ],
        ')@11-12',
      ],
      ['_seq@13-16', '(@13-14', '_list@14-14', ')@15-16'],
    ],
  ]);
});

test('v18 CST: source ranges in memoized matches', t => {
  // `pairs` is memoized while trying the first alternative, then reused in the second.
  const g = grammar(`
    G {
      Start = "." (pairs "!" | pairs "?")
      pairs = ("a".."z" "0".."9"?)+
    }
  `);
  const expected = [
    'Start@1-8',
    '.@1-2',
    [
      'pairs@3-6',
      [
        '_list@3-6',
        ['_seq@3-5', 'a@3-4', ['_opt@4-5', '1@4-5']],
        ['_seq@5-6', 'b@5-6', '_opt@6-6'],
      ],
    ],
    '?@7-8',
  ];
  t.deepEqual(describe(g.match(' . a1b ?').getCstRoot()), expected);

  // Memoized nodes are also reused -- at a new position -- in an incremental match.
  const matcher = g.matcher();
  matcher.setInput('. a1b ?');
  t.true(matcher.match().succeeded());
  matcher.replaceInputRange(0, 0, ' ');
  t.deepEqual(describe(matcher.match().getCstRoot()), expected);
});

test('v18 CST: source ranges in left-recursive rules', t => {
  const root = getCst(
    `G {
      Exp = Exp "+" num* -- plus
          | num
      num = digit
    }`,
    ' 1 + 2 3 + '
  );
  const num = (d, start) => {
    const at = `@${start}-${start + 1}`;
    return ['num' + at, ['digit' + at, d + at]];
  };
  t.deepEqual(describe(root), [
    'Exp@1-10',
    [
      'Exp_plus@1-10',
      [
        'Exp@1-8',
        [
          'Exp_plus@1-8',
          ['Exp@1-2', num('1', 1)],
          '+@3-4',
          ['_list@5-8', num('2', 5), num('3', 7)],
        ],
      ],
      '+@9-10',
      '_list@10-10',
    ],
  ]);
});

test('v18 CST: works with an inherited match state initializer', t => {
  const g = grammar('G <: IndentationSensitive { Start = ("x" indent "y"* dedent)+ }', {
    IndentationSensitive: ohm.ExperimentalIndentationSensitive,
  });
  const list = g.match('x\n  y\n  y\nx\n  y').getCstRoot().children[0];
  t.deepEqual(
    list.collect((_x, _indent, ys, _dedent) => ys.children.length),
    [2, 1]
  );
});

test('v18 CST: grammars() handles inheritance', t => {
  const ns = grammars(`
    A { start = "a"* "b"* }
    B <: A { start += "c" "d"? }
  `);
  t.deepEqual(describe(ns.B.match('').getCstRoot()), ['start@0-0', '_list@0-0', '_list@0-0']);
  t.deepEqual(describe(ns.B.match('c').getCstRoot()), ['start@0-1', 'c@0-1', '_opt@1-1']);
});

test('v17 matching is still column-based', t => {
  const checkColumns = (cst, ctorName) => {
    t.is(cst.ctorName, ctorName);
    t.is(cst.children.length, 2);
    for (const col of cst.children) {
      t.is(col.ctorName, '_iter');
      t.true(col.isIteration());
      t.false(col.isList());
      t.is(col.children.length, 2);
      t.true(col.children.every(c => c.isTerminal()));
    }
  };

  const g = ohm.grammar('G { start = ("a" "b")* }');
  checkColumns(g.match('abab')._cst, 'start');

  const optional = ohm.grammar('G { start = ("a" "b")? }').match('ab')._cst;
  t.deepEqual(
    optional.children.map(c => [c.ctorName, c.isOptional(), c.children.length]),
    [
      ['_iter', true, 1],
      ['_iter', true, 1],
    ]
  );

  // Row-based iteration is not inherited by an ordinary grammar that extends a v18 grammar.
  const ns = grammars('Base { start = "x" }');
  const sub = ohm.grammar('Sub <: Base { pairs = ("a" "b")* }', ns);
  checkColumns(sub.match('abab', 'pairs')._cst, 'pairs');

  // v17 arity rules still apply, too.
  t.notThrows(() => ohm.grammar('G { start = ("a" "b")* | "c" "d" }'));
  t.throws(() => ohm.grammar('G { start = ("a" "b")* | "c" }'), {
    message: /inconsistent arity/i,
  });
});

test('v18 CST: unsupported combinations of v17 and v18 APIs throw', t => {
  const g = grammar('G { start = ("a" "b")* }');
  t.throws(() => g.createSemantics(), {message: /not yet supported/});
  t.throws(() => g.extendSemantics(ohm.grammar('G {}').createSemantics()), {
    message: /not yet supported/,
  });

  const v17Result = ohm.grammar('G { start = ("a" "b")* }').match('abab');
  t.throws(() => v17Result.getCstRoot(), {message: /not created with 'ohm-js\/v18'/});
});
