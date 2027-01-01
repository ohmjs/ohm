import test from 'ava';
import {grammar as v17Grammar} from '../index.mjs';
import {grammar} from '../src/v18.js';

test('v18 semantics: collect unpacks list rows', t => {
  const g = grammar(`G {
    Properties = (key ":" value)*
    key = letter+
    value = digit+
  }`);
  const s = g.createSemantics().addOperation('eval', {
    Properties(entries) {
      return entries.collect((key, _, value) => ({
        key: key.sourceString,
        value: value.eval(),
      }));
    },
    key(chars) {
      return chars.sourceString;
    },
    value(digits) {
      return parseInt(digits.sourceString, 10);
    },
  });

  const result = g.match('a:12 b:3');
  t.true(result.succeeded());
  t.deepEqual(s(result).eval(), [
    {key: 'a', value: 12},
    {key: 'b', value: 3},
  ]);

  const keys = g.createSemantics().addOperation('keys', {
    Properties(entries) {
      return entries.collect(key => key.sourceString);
    },
    key(chars) {
      return chars.sourceString;
    },
  });
  t.deepEqual(keys(result).keys(), ['a', 'b']);
});

test('v18 semantics: ifPresent and unpack handle optionals and sequences', t => {
  const g = grammar('G { Start = ("a" "b")? }');
  const s = g.createSemantics().addOperation('op', {
    Start(opt) {
      return opt.ifPresent(
        (a, b) => a.sourceString + b.sourceString,
        () => 'missing'
      );
    },
  });

  t.is(s(g.match('ab')).op(), 'ab');
  t.is(s(g.match('')).op(), 'missing');

  const single = grammar('G { Start = "a"? }');
  const singleSemantics = single.createSemantics().addOperation('op', {
    Start(opt) {
      return opt.ifPresent(child => child.sourceString);
    },
  });
  t.is(singleSemantics(single.match('a')).op(), 'a');
  t.is(singleSemantics(single.match('')).op(), undefined);

  const seq = grammar('G { Start = ("a" "b")* }');
  const seqSemantics = seq.createSemantics().addOperation('op', {
    Start(list) {
      return list.children[0].unpack((a, b) => a.sourceString + b.sourceString);
    },
  });
  t.is(seqSemantics(seq.match('ab')).op(), 'ab');
});

test('v18 semantics: iteration and optional actions have arity one', t => {
  const g = grammar('G { Start = ("a" "b")* "c"? }');
  const s = g.createSemantics().addOperation('op', {
    Start(list, opt) {
      return [list.sourceString, opt.sourceString];
    },
  });
  t.deepEqual(s(g.match('ababc')).op(), ['abab', 'c']);
  t.deepEqual(s(g.match('')).op(), ['', '']);

  t.throws(
    () =>
      g.createSemantics().addOperation('bad', {
        Start(list, c, opt) {},
      }),
    {message: /wrong arity/i}
  );
});

test('v18 semantics: _iter and _seq walk native nodes', t => {
  const g = grammar('G { Start = ("a" "b")+ "c"? }');
  const s = g.createSemantics().addOperation('op', {
    Start(list, opt) {
      return list.op() + '/' + opt.op();
    },
    _terminal() {
      return this.sourceString;
    },
    _seq(...children) {
      return children.map(child => child.op()).join('');
    },
    _iter(...children) {
      return children.map(child => child.op()).join('|');
    },
  });

  t.is(s(g.match('abab')).op(), 'ab|ab/');
  t.is(s(g.match('abc')).op(), 'ab/c');
});

test('v18 semantics: missing _seq and invalid _seq arity are errors', t => {
  const g = grammar('G { Start = ("a" "b")+ }');
  const s = g.createSemantics().addOperation('op', {
    Start(list) {
      return list.op();
    },
    _iter(...children) {
      return children.map(child => child.op());
    },
  });
  t.throws(() => s(g.match('ab')).op(), {
    message: /Missing semantic action.*_seq/,
  });

  t.throws(
    () =>
      g.createSemantics().addOperation('bad', {
        _seq(children) {},
      }),
    {message: /wrong arity/i}
  );

  const v17 = v17Grammar('G { Start = ("a" "b")+ }');
  t.throws(
    () =>
      v17.createSemantics().addOperation('bad', {
        _seq() {},
      }),
    {message: /not a valid semantic action/i}
  );
});

test('v18 semantics: attributes, parameterized operations, and extension', t => {
  const g = grammar(`G {
    Start = Pair<word, digit>+
    Pair<x, y> = x "=" y
    word = letter+
  }`);
  const base = g
    .createSemantics()
    .addAttribute('value', {
      Start(pairs) {
        return pairs.children.map(pair => pair.value).join(',');
      },
      Pair(x, _, y) {
        return x.sourceString + '=' + y.sourceString;
      },
    })
    .addOperation('pairText(prefix)', {
      Start(pairs) {
        return pairs.children.map(pair => pair.pairText('>')).join('|');
      },
      Pair(x, _, y) {
        return this.args.prefix + x.sourceString + '=' + y.sourceString;
      },
    });

  const extended = g.extendSemantics(base).extendOperation('pairText', {
    Pair(x, _, y) {
      return this.args.prefix + y.sourceString + '=' + x.sourceString;
    },
  });

  const result = g.match('a=1 b=2');
  t.true(result.succeeded());
  t.is(base(result).value, 'a=1,b=2');
  t.is(base(result).pairText(''), '>a=1|>b=2');
  t.is(extended(result).pairText(''), '>1=a|>2=b');
});

test('v18 semantics: inherited built-in asIteration works', t => {
  const g = grammar('G { Start = ListOf<letter, ","> }');
  const s = g.createSemantics().addOperation('items', {
    Start(list) {
      return list
        .asIteration()
        .children.map(child => child.sourceString)
        .join('');
    },
  });

  t.is(s(g.match('a, b, c')).items(), 'abc');
  t.is(s(g.match('')).items(), '');

  const extended = g.extendSemantics(s).extendOperation('asIteration', {
    NonemptyListOf(first, rest) {
      const elements = [first];
      for (const row of rest.children) {
        elements.push(row.isSeq() ? row.children[1] : row);
      }
      return this.iteration(elements.reverse());
    },
  });
  t.is(extended(g.match('a, b, c')).items(), 'cba');

  const v17 = v17Grammar('G { Start = ListOf<letter, ","> }');
  const v17Semantics = v17.createSemantics().addOperation('items', {
    Start(list) {
      return list
        .asIteration()
        .children.map(child => child.sourceString)
        .join('');
    },
  });
  t.is(v17Semantics(v17.match('a, b, c')).items(), 'abc');
});

test('v18 semantics: helpers are reserved and modes cannot be mixed', t => {
  const g = grammar('G { Start = "a"* }');
  t.throws(() => g.createSemantics().addOperation('collect', {}), {
    message: /reserved name/i,
  });

  const v17 = v17Grammar('G { Start = "a"* }');
  const v17Semantics = v17.createSemantics().addOperation('op', {});
  t.throws(() => g.extendSemantics(v17Semantics), {
    message: /different Ohm version/i,
  });

  const v18Semantics = g.createSemantics().addOperation('op', {});
  t.throws(() => v17.extendSemantics(v18Semantics), {
    message: /different Ohm version/i,
  });
});

test('v18 semantics: lookahead children are not passed to actions', t => {
  const g = grammar('G { Start = &("a" "b") ("a" "b") }');
  const s = g.createSemantics().addOperation('op', {
    Start(a, b) {
      return a.sourceString + b.sourceString;
    },
  });
  t.is(s(g.match('ab')).op(), 'ab');

  t.throws(
    () =>
      g.createSemantics().addOperation('bad', {
        Start(a, b, c) {},
      }),
    {message: /wrong arity/i}
  );
});

test('v18 semantics: memoized and incremental matches preserve CST structure', t => {
  const g = grammar(`G {
    Start = Expr
    Expr = Expr repeat -- many
         | "x"
    repeat = "y"+
  }`);
  const snapshot = node => ({
    ctorName: node.ctorName,
    source: [node.source.startIdx, node.source.endIdx],
    sourceString: node.sourceString,
    children: node.children.map(snapshot),
  });

  const matcher = g.matcher();
  matcher.replaceInputRange(0, 0, 'xyyy');
  const first = matcher.match();
  t.true(first.succeeded());
  t.deepEqual(snapshot(first.getCstRoot()), snapshot(g.match('xyyy').getCstRoot()));

  matcher.replaceInputRange(2, 4, '');
  const second = matcher.match();
  t.true(second.succeeded());
  t.deepEqual(snapshot(second.getCstRoot()), snapshot(g.match('xy').getCstRoot()));
});
