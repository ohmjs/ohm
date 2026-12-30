/* global URL */

import {compile} from '../compile.js';
import * as es5 from './es5.js';

import test from 'ava';
import {join} from 'node:path';

const testdataPath = filename => new URL(join('testdata', filename), import.meta.url);

test('es5 - basic tests', t => {
  let results = es5.grammar.match('var x = 3; console.log(x)');
  t.truthy(results.succeeded(), 'Example in readme is valid');

  results = es5.grammar.match('var x =; console.log(x)');
  t.falsy(results.succeeded(), 'Basic invalid example fails');
});

test('hoistDeclarations()', t => {
  const result = es5.grammar.match(`
    function x() {}
    for (var x, y;;) {      // x shadows
      var z = function() {
        var y;              // no shadow
        var notHoisted;
      }
      var x;                // shadow
      while (true) {
        var z;              // shadow
      }
    }
  `);
  t.truthy(result.succeeded());

  const bindings = es5.semantics(result).hoistDeclarations();
  t.deepEqual(Array.from(bindings.keys()), ['x', 'y', 'z']);
  t.is(bindings.get('x').length, 3);
  t.is(bindings.get('y').length, 1);
  t.is(bindings.get('z').length, 2);
});

test('es5 - parsing underscore.js', t => {
  t.truthy(compile([testdataPath('underscore-1.0.0.js')]));
});

test('es6', t => {
  t.truthy(compile(['-g', 'es6', testdataPath('test.es6')]));
});

test('es5 - regressions', t => {
  const accepts = src => es5.grammar.match(src).succeeded();

  // `instanceof` and `in` must not be glued to the following identifier.
  t.true(accepts('a instanceof b; a in b; for (x in y);'));
  t.false(accepts('a instanceofb'));
  t.false(accepts('a inb'));

  // An exponent must have at least one digit.
  t.true(accepts('1e5; 1e+5; 1E-5; 0.e+1;'));
  t.false(accepts('1e+'));
  t.false(accepts('0.e-'));

  // A numeric literal must not be followed by an identifier start or digit.
  t.true(accepts('3 in a; 3 .toString(); 3..toString(); 0.5; 1e3;'));
  t.false(accepts('3in a'));
  t.false(accepts('3instanceof a'));
  t.false(accepts('1.5in a'));
  t.false(accepts('0x1in a'));
  t.false(accepts('3a;'));

  // No line terminator is allowed between `throw` and its expression.
  t.true(accepts('throw 1; throw /* comment */ 1;'));
  t.false(accepts('throw\n1;'));
  t.false(accepts('throw /*\n*/ 1;'));

  // A label can be followed by a line terminator.
  t.true(accepts('foo\n: while (1) break foo;'));
  t.true(accepts('foo: bar\n: x;'));

  // Unicode whitespace (Zs). U+200B is not whitespace (it's Cf since Unicode 4.0.1).
  const ch = cp => String.fromCodePoint(cp);
  for (const cp of [0x1680, 0x202f, 0x205f, 0x3000]) {
    t.true(accepts(`var${ch(cp)}x;`), `U+${cp.toString(16)}`);
  }
  t.false(accepts(`var${ch(0x200b)}x;`));

  // Identifier parts: spacing combining marks (Mc), digits (Nd), connector
  // punctuation (Pc), and letter numbers (Nl).
  for (const cp of [0x0903, 0x0bbe, 0x1040, 0x17e0, 0x2054, 0x16ee]) {
    t.true(accepts(`var a${ch(cp)};`), `U+${cp.toString(16)}`);
  }
  t.true(accepts(`var ${ch(0x16ee)};`), 'Nl as identifier start');

  // Identifier characters are limited to the BMP.
  t.true(accepts(`var ${ch(0x00e9)};`), 'BMP letter as identifier start');
  t.false(accepts(`var ${ch(0x10400)};`), 'astral letter as identifier start');
  t.false(accepts(`var a${ch(0x10400)};`), 'astral letter as identifier part');
  t.false(accepts(`var a${ch(0x1d491)};`), 'astral letter as identifier part');
});
