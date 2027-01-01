import test from 'ava';
import * as ohm from '../index.mjs';
import {grammar} from '../src/v18.js';

test('v18 semantics: list actions receive one list node', t => {
  const g = grammar(`
    G {
      Properties = (key ":" value)*
      key = letter
      value = digit
    }
  `);
  const s = g.createSemantics().addOperation('eval', {
    Properties(entries) {
      t.true(entries.isList());
      return entries.collect((key, _, value) => ({
        key: key.sourceString,
        value: value.eval(),
      }));
    },
    value(v) {
      return Number(v.sourceString);
    },
  });

  const result = g.match('a:1 b:2');
  t.true(result.succeeded());
  t.deepEqual(s(result).eval(), [
    {key: 'a', value: 1},
    {key: 'b', value: 2},
  ]);
});

test('v18 semantics: collect, ifPresent, and unpack ignore trailing args', t => {
  const g = grammar('G { Start = (letter "x")* letter? }');
  const s = g.createSemantics().addOperation('op', {
    Start(list, opt) {
      const rows = list.collect((letter, x) => [letter.sourceString, x.sourceString]);
      const justLetters = list.collect(letter => letter.sourceString);
      const seq = list.children[0].unpack((letter, x) => letter.sourceString + x.sourceString);
      const present = opt.ifPresent(letter => letter.sourceString);
      return {rows, justLetters, seq, present};
    },
  });

  const result = g.match('axbxy');
  t.true(result.succeeded());
  t.deepEqual(s(result).op(), {
    rows: [
      ['a', 'x'],
      ['b', 'x'],
    ],
    justLetters: ['a', 'b'],
    seq: 'ax',
    present: 'y',
  });
});

test('v18 semantics: optionals support ifPresent, isPresent, and isEmpty', t => {
  const g = grammar('G { Start = ("a" "b")? }');
  const s = g.createSemantics().addOperation('op', {
    Start(opt) {
      t.true(opt.isOptional());
      return {
        isPresent: opt.isPresent(),
        isEmpty: opt.isEmpty(),
        value: opt.ifPresent(
          (a, b) => a.sourceString + b.sourceString,
          () => 'none'
        ),
        noDefault: opt.ifPresent(a => a.sourceString),
      };
    },
  });

  t.deepEqual(s(g.match('')).op(), {
    isPresent: false,
    isEmpty: true,
    value: 'none',
    noDefault: undefined,
  });
  t.deepEqual(s(g.match('ab')).op(), {
    isPresent: true,
    isEmpty: false,
    value: 'ab',
    noDefault: 'a',
  });
});

test('v18 semantics: wrappers preserve source ranges for lists and sequences', t => {
  const g = grammar('G { Start = ("a" "b")* }');
  const s = g.createSemantics().addOperation('op', {
    Start(list) {
      const row = list.children[0];
      return {
        list: [list.source.startIdx, list.source.endIdx, list.sourceString],
        row: [row.source.startIdx, row.source.endIdx, row.sourceString],
        parts: row.children.map(c => [c.source.startIdx, c.source.endIdx, c.sourceString]),
      };
    },
  });

  t.deepEqual(s(g.match('abab')).op(), {
    list: [0, 4, 'abab'],
    row: [0, 2, 'ab'],
    parts: [
      [0, 1, 'a'],
      [1, 2, 'b'],
    ],
  });
});

test('v18 semantics: _iter and _seq support generic tree walkers', t => {
  const g = grammar('G { Start = ("a" "b")* "c"? }');
  const s = g.createSemantics().addOperation('walk', {
    Start(list, opt) {
      return [list.walk(), opt.walk()];
    },
    _iter(...children) {
      return children.map(c => c.walk());
    },
    _seq(...parts) {
      return parts.map(p => p.walk()).join('');
    },
    _terminal() {
      return this.sourceString;
    },
  });

  t.deepEqual(s(g.match('ababc')).walk(), [['ab', 'ab'], ['c']]);
  t.deepEqual(s(g.match('abab')).walk(), [['ab', 'ab'], []]);
});

test('v18 semantics: missing _iter and _seq actions produce useful errors', t => {
  const listGrammar = grammar('G { Start = "a"* }');
  const listResult = listGrammar.match('aa');
  const listSemantics = listGrammar.createSemantics().addOperation('eval', {
    Start(entries) {
      return entries.eval();
    },
  });
  const listError = t.throws(() => listSemantics(listResult).eval());
  t.is(listError.name, 'missingSemanticAction');
  t.regex(listError.message, /Missing semantic action for '_iter' in operation 'eval'/);
  t.regex(listError.message, /Parent rule: 'Start'/);
  t.regex(listError.message, /Expression: "a"\*/);

  const optGrammar = grammar('G { Start = "a"? }');
  const optResult = optGrammar.match('');
  const optSemantics = optGrammar.createSemantics().addOperation('eval', {
    Start(entries) {
      return entries.eval();
    },
  });
  const optError = t.throws(() => optSemantics(optResult).eval());
  t.regex(optError.message, /Missing semantic action for '_iter' in operation 'eval'/);

  const seqGrammar = grammar('G { Start = ("a" "b")* }');
  const seqResult = seqGrammar.match('ab');
  const seqSemantics = seqGrammar.createSemantics().addOperation('eval', {
    Start(entries) {
      return entries.eval();
    },
    _iter(...rows) {
      return rows.map(row => row.eval());
    },
  });
  const seqError = t.throws(() => seqSemantics(seqResult).eval());
  t.regex(seqError.message, /Missing semantic action for '_seq' in operation 'eval'/);
  t.regex(seqError.message, /Parent rule: 'Start'/);
  t.regex(seqError.message, /Expression: "a" "b"/);

  const terminalGrammar = grammar('G { Start = "a" }');
  const terminalSemantics = terminalGrammar.createSemantics().addOperation('eval', {});
  const terminalError = t.throws(() => terminalSemantics(terminalGrammar.match('a')).eval());
  t.regex(terminalError.message, /Missing semantic action for '_terminal'/);
  t.regex(terminalError.message, /Parent rule: 'Start'/);
  t.regex(terminalError.message, /Expression: "a"/);
});

test('v18 semantics: action arities use tree arity', t => {
  const listGrammar = grammar('G { Start = (letter digit)* }');
  t.notThrows(() => {
    listGrammar.createSemantics().addOperation('op', {
      Start(entries) {
        return entries;
      },
    });
  });
  t.throws(
    () => {
      listGrammar.createSemantics().addOperation('op', {
        Start(a, b) {
          return [a, b];
        },
      });
    },
    {message: /expected 1, got 2/}
  );

  const optGrammar = grammar('G { Start = (letter digit)? }');
  t.notThrows(() => {
    optGrammar.createSemantics().addOperation('op', {
      Start(entry) {
        return entry;
      },
    });
  });

  const lookaheadGrammar = grammar('G { Start = &("a" "b") "a" "b" }');
  t.notThrows(() => {
    lookaheadGrammar.createSemantics().addOperation('op', {
      Start(a, b) {
        return [a, b];
      },
    });
  });
  t.throws(
    () => {
      lookaheadGrammar.createSemantics().addOperation('op', {
        Start(a) {
          return a;
        },
      });
    },
    {message: /expected 2, got 1/}
  );

  t.throws(
    () => {
      listGrammar.createSemantics().addOperation('op', {
        _seq(x) {
          return x;
        },
      });
    },
    {message: /Semantic action '_seq' has the wrong arity: it should use a rest parameter/}
  );
});

test('v18 semantics: attributes, inheritance, and parameters work', t => {
  const g = grammar('G { Start = ("a" "b")* }');
  const s = g
    .createSemantics()
    .addAttribute('count', {
      Start(entries) {
        return entries.numChildren;
      },
    })
    .addOperation('join(separator)', {
      Start(entries) {
        return entries
          .collect((a, b) => a.sourceString + b.sourceString)
          .join(this.args.separator);
      },
    });

  const result = g.match('abab');
  t.is(s(result).count, 2);
  t.is(s(result).join('-'), 'ab-ab');

  const sub = grammar('G2 <: G {}', {G: g});
  const s2 = sub.extendSemantics(s).addOperation('first', {
    Start(entries) {
      return entries.children[0].unpack((a, b) => a.sourceString + b.sourceString);
    },
  });
  const subResult = sub.match('abab');
  t.is(s2(subResult).count, 2);
  t.is(s2(subResult).first(), 'ab');
});

test('v18 semantics: asIteration works on v18 list nodes', t => {
  const g = grammar('G { Start = ListOf<letter, ","> }');
  const s = g.createSemantics().addOperation('items', {
    Start(list) {
      return list.asIteration().children.map(c => c.sourceString);
    },
  });
  t.deepEqual(s(g.match('a, b, c')).items(), ['a', 'b', 'c']);
});

test('v17 semantics remain column-based', t => {
  const g = ohm.grammar('G { Start = (letter ":" digit)* }');
  const s = g.createSemantics().addOperation('op', {
    Start(letters, colons, digits) {
      return [
        letters.children.map(c => c.sourceString),
        colons.children.map(c => c.sourceString),
        digits.children.map(c => c.sourceString),
      ];
    },
  });
  t.deepEqual(s(g.match('a:1 b:2')).op(), [
    ['a', 'b'],
    [':', ':'],
    ['1', '2'],
  ]);
});
