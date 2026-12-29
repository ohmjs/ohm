// Checks the ESTree reference against acorn, an independent implementation. This
// is mostly a check of the reference itself: a mistake in it would be copied by
// any parser that's written to agree with it.
//
// Usage: node examples/es5-vs-acorn.ts [seed] [numRuns]

import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

import * as acorn from 'acorn';

import {assertCorpus, buildCorpus} from '../index.ts';
import type {Corpus} from '../index.ts';
import {es5, toESTree} from './es5-estree.ts';

const acornParse = (input: string) =>
  acorn.parse(input, {ecmaVersion: 5, sourceType: 'script'});

/** Parses with acorn. Returns null for syntax errors, or else a plain ES5 ESTree AST. */
export function parseWithAcorn(input: string): unknown {
  let ast: acorn.Program;
  try {
    ast = acornParse(input);
  } catch (e) {
    if (e instanceof SyntaxError) return null;
    throw e;
  }
  const json = JSON.stringify(ast, (key, value) => {
    // Properties that aren't in the ESTree spec for ES5.
    if (key === 'sourceType') return undefined;
    if (key === 'expression' && typeof value === 'boolean') return undefined;
    return value instanceof RegExp ? null : value;
  });
  return JSON.parse(json);
}

/**
 * Errors that aren't about syntax according to the grammar in the ES5 spec, but come
 * from additional rules in its text ("early errors"). Grammars can't express most
 * of these.
 */
const EARLY_ERRORS = [
  /^Assigning to rvalue/,
  /^Unsyntactic (break|continue)/,
  /^'return' outside of function/,
  /^Label '.*' is already declared/,
  /^Redefinition of property/,
  /^Invalid Unicode escape/, // An escaped character that isn't allowed in identifiers.
  /^Escape sequence in keyword/,
  /^Invalid regular expression/, // Its pattern, or its flags.
];

// A `/` that isn't part of a comment, with only space and comments before it on its line.
// (There's only one way to match each comment, to avoid exponential backtracking.)
const SLASH_ON_NEW_LINE =
  /[\n\r\u2028\u2029](?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/.*[\n\r\u2028\u2029])*\/(?![/*])/;

/** Returns true if `input` is a case where acorn is known to differ from the grammar. */
export function isKnownDifference(input: string): boolean {
  // These were letters when acorn's tables of identifier characters begin, and
  // stayed valid at the start of an identifier; but in ES5, only letters are.
  if (/[\u1885\u1886]/.test(input)) return true;
  // Like all JavaScript engines, acorn accepts `08` and `"\8"`, but ES5 doesn't.
  if (/(?<![\w$.])0\d*[89]|\\[89]/.test(input) && !es5.match(input).succeeded()) return true;
  try {
    acornParse(input);
    return false;
  } catch (e) {
    const {message, pos} = e as SyntaxError & {pos: number};
    if (EARLY_ERRORS.some(re => re.test(message))) return true;
    // ES5 allows `for (var a = 1 in b)`, and so did acorn, before ES2015 removed it.
    if (/^for-in loop variable declaration may not have an init/.test(message)) return true;
    // Flags with an escape sequence, like `/a/\u0067`.
    if (input[pos - 1] === '/' && /^[^\s\\]*\\u/.test(input.slice(pos))) return true;
    // The grammar allows an identifier character right after a number, as in `3in a`.
    if (/^Identifier directly after number/.test(message)) return true;
    // The grammar inserts a semicolon before a regular expression on a new line, but it
    // shouldn't: after an expression, a `/` always means division.
    if (SLASH_ON_NEW_LINE.test(input)) return true;
    // Identifier characters outside the BMP, or from a later version of Unicode. They can
    // come after a keyword, which acorn then treats as a separate token.
    const [keyword] = input.slice(pos).match(/^[a-z]*/)!;
    const char = String.fromCodePoint(input.codePointAt(pos + keyword.length) ?? 0);
    return isIdentifierPart(char) && parseWithAcorn(`$${char}`) === null;
  }
}

const isIdentifierPart = (s: string) => es5.match(s, 'identifierPart').succeeded();

const underscore = new URL(
  '../../../examples/ecmascript/src/testdata/underscore-1.0.0.js',
  import.meta.url
);

/** Real code, and combinations that generated inputs are unlikely to include. */
export const extraInputs = [
  fs.readFileSync(underscore, 'utf-8'),
  '(a, b), c, (d, e)',
  '"a"; ("b"); "c"',
  'function f() { "a"; "b" + c; "d" }',
  String.raw`a = "\b\f\n\r\t\v\0\37\377\400\x41\u0042\q\'" + '\"'`,
  'a = "b\\\r\nc\\\nd\\\u2028e"',
  '[010, 0377, 0x1F, 0XaB, .5, 5., 5e-1, 1e999, /[/]\\/(a)/gi]',
  '[, a, , ]; [,]; []',
  'a = {get b() { return 1 }, set c(d) {}, get: e, "f": g, 1: h, if: i,}',
  'new a; new a.b; new a().b; new (a())(b); new new a(b)(c)',
  ' a = b || c && d | e ^ f & g == h < i << j + k * l ? m : n',
  ' \\u0061b //;',
  '++a; --a.b; a++; a[b]--; - -a; typeof void delete a.b',
  'if (a) b\n else if (c) d //;\n while (e) f /*;*/\n g: for (;;) break g\n h',
  'for (a in b) c\n for (var d in e) f\n for (var g = (h in i), j; ; ) k\n do l; while (m)\n n',
  'switch (a) { case (b): c\n case d: default: e //;\n }',
  'function f() { return\n a } function g() { return (a) }',
  'try { a } catch (b) { c } finally { d } try {} finally {} try {} catch (e) {} throw (a)\n debugger',
];

/** Throws an error if acorn disagrees with a corpus, except for known differences. */
export function checkAcorn(corpus: Corpus): string {
  const entries = corpus.entries.filter(({input}) => !isKnownDifference(input));
  assertCorpus({...corpus, entries}, parseWithAcorn);
  const valid = entries.filter(e => e.expected !== null).length;
  const skipped = corpus.entries.length - entries.length;
  return `acorn agrees on ${entries.length} inputs (${valid} valid); ${skipped} known differences`;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [seed = 0, numRuns = 1000] = process.argv.slice(2).map(Number);
  const opts = {toAST: toESTree, seed, numRuns, inputs: extraInputs};
  console.log(checkAcorn(buildCorpus(es5, opts)));
}
