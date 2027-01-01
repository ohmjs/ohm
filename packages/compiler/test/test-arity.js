import test from 'ava';
import {readFileSync} from 'node:fs';

import {compile, compileGrammars} from '../src/api.ts';
import {scriptRel} from './_helpers.js';

test('positive lookahead has an arity of 0', t => {
  t.notThrows(() => compile('G { start = "a" &"b" | "c" }'));
  t.notThrows(() => compile('G { start = &("a" "b") "a" | "c" }'));

  t.throws(() => compile('G { start = "a" | &"b" }'), {message: /inconsistent arity/});
  t.throws(() => compile('G { start = &("a" "b") | "c" "d" }'), {
    message: /inconsistent arity/,
  });
});

test('applying a rule whose body is a lookahead has an arity of 1', t => {
  t.notThrows(() => compile('G { start = "a" | bAhead  bAhead = &"b" }'));
});

for (const path of [
  '../../ohm-js/src/ohm-grammar.ohm',
  '../../../examples/ecmascript/src/es5.ohm',
  '../../es-grammars/gen/es2015.grammar.ohm',
  '../../es-grammars/gen/es2022.grammar.ohm',
]) {
  test(`compiles ${path.split('/').at(-1)}`, t => {
    t.notThrows(() => compileGrammars(readFileSync(scriptRel(path), 'utf8')));
  });
}
