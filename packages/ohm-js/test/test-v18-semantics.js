import test from 'ava';
import {grammar} from '../src/v18.js';

test('v18 semantics: actions receive list, optional, and sequence nodes', t => {
  const g = grammar('G { Properties = (key ":" value)* key = letter value = digit }');
  const s = g.createSemantics().addOperation('x', {
    Properties(entries) {
      return entries.collect((key, _, value) => key.x() + value.x());
    },
    key(letter) {
      return letter.sourceString;
    },
    value(digit) {
      return digit.sourceString;
    },
  });
  t.deepEqual(s(g.match('a:1 b:2')).x(), ['a1', 'b2']);

  const optG = grammar('G { Start = ("a" "b")? }');
  const optSemantics = optG.createSemantics().addOperation('x', {
    Start(opt) {
      return opt.ifPresent(
        (a, b) => a.sourceString + b.sourceString,
        () => 'none'
      );
    },
  });
  t.is(optSemantics(optG.match('ab')).x(), 'ab');
  t.is(optSemantics(optG.match('')).x(), 'none');
});

test('v18 semantics: _iter and _seq support generic tree walkers', t => {
  const g = grammar('G { Start = ("a" "b")* }');
  const s = g.createSemantics().addOperation('walk', {
    Start(list) {
      return list.walk();
    },
    _iter(...children) {
      return children.map(child => child.walk());
    },
    _seq(...children) {
      return children.map(child => child.walk()).join('');
    },
    _terminal() {
      return this.sourceString;
    },
  });
  t.deepEqual(s(g.match('abab')).walk(), ['ab', 'ab']);
});
