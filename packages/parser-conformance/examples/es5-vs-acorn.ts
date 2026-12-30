// Check the ES5 reference against Acorn before using it to test another parser.
//
// Usage: node --stack-size=2048 examples/es5-vs-acorn.ts [seed] [numRuns]

import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

import * as acorn from 'acorn';

import {assertCorpus, buildCorpus} from '../index.ts';
import type {Corpus} from '../index.ts';
import {es5, toESTree} from './es5-estree.ts';

function parseWithAcorn(input: string): acorn.Program | SyntaxError {
  try {
    return acorn.parse(input, {ecmaVersion: 5});
  } catch (e) {
    if (e instanceof SyntaxError) return e;
    throw e;
  }
}

/** Strip Acorn extensions and use the same JSON representation as the reference. */
function normalize(ast: acorn.Program) {
  const json = JSON.stringify(ast, (key, value) => {
    if (key === 'sourceType') return undefined;
    if (key === 'expression' && typeof value === 'boolean') return undefined;
    return value instanceof RegExp ? null : value;
  });
  return JSON.parse(json);
}

// Acorn checks some constraints that the grammar leaves to a later pass.
const KNOWN_ERRORS = [
  /^Assigning to rvalue/,
  /^Unsyntactic (break|continue)/,
  /^'return' outside of function/,
  /^Label '.*' is already declared/,
  /^Redefinition of property/,
  /^Invalid Unicode escape/, // An escaped character that isn't allowed in identifiers.
  /^Escape sequence in keyword/,
  /^Invalid regular expression/, // Its pattern, or its flags.
  /^for-in loop variable declaration may not have an init/, // Valid in ES5.
];

// A `/` that isn't part of a comment, with only space and comments before it on its line.
// (There's only one way to match each comment, to avoid exponential backtracking.)
const SLASH_ON_NEW_LINE =
  /[\n\r\u2028\u2029](?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/.*[\n\r\u2028\u2029])*\/(?![/*])/;

/** Only called when Acorn rejects a program that Ohm accepts. */
function knownRejection(input: string, error: SyntaxError): boolean {
  if (KNOWN_ERRORS.some(re => re.test(error.message))) return true;
  const {pos} = error as SyntaxError & {pos: number};
  // Escapes in regular expression flags, e.g. `/a/\u0067`.
  if (input[pos - 1] === '/' && /^[^\s\\]*\\u/.test(input.slice(pos))) return true;
  // Ohm sometimes inserts a semicolon before a division operator.
  if (SLASH_ON_NEW_LINE.test(input)) return true;
  // Acorn may point to a keyword immediately before the unsupported character.
  const word = input.slice(pos).match(/^[a-z]+/)?.[0] ?? '';
  const cp = input.codePointAt(pos + word.length);
  if (cp === undefined || cp < 128) return false;
  const char = String.fromCodePoint(cp);
  return (
    es5.match(char, 'identifierPart').succeeded() &&
    parseWithAcorn(`$${char}`) instanceof SyntaxError
  );
}

/** Does Acorn accept a function declaration anywhere a Statement is allowed? */
function hasFunctionDeclarationAsStatement(ast: acorn.Program): boolean {
  let found = false;
  const visit = (node: any, inSourceElements: boolean): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, inSourceElements);
      return;
    }
    if (!node || typeof node !== 'object') return;
    if (node.type === 'Program') {
      visit(node.body, true);
      return;
    }
    if (node.type === 'FunctionDeclaration' && !inSourceElements) found = true;
    const isFunction =
      node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression';
    for (const [key, child] of Object.entries(node)) {
      if (isFunction && key === 'body' && (child as any)?.type === 'BlockStatement') {
        visit((child as any).body, true);
      } else {
        visit(child, false);
      }
    }
  };
  visit(ast, true);
  return found;
}

/** Only called when Ohm rejects a program that Acorn accepts. */
function knownExtension(input: string, ast: acorn.Program): boolean {
  // Acorn allows function declarations in statement positions in non-strict code.
  if (hasFunctionDeclarationAsStatement(ast)) return true;
  // Two Mongolian characters changed Unicode categories.
  if (/[\u1885\u1886]/.test(input)) return true;
  // In non-strict code Acorn accepts `08`, `\8`, and a short octal escape
  // followed by 8 or 9. For example, it reads `\68` as `\6` followed by `8`.
  return /(?<![\w$.])0\d*[89]|\\(?:[0-3]?[0-7])?[89]/.test(input);
}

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

/** Compare every pair of ASTs. Only acceptance disagreements can be skipped. */
export function checkAcorn(corpus: Corpus) {
  const results = new Map<string, unknown>();
  const entries = corpus.entries.filter(({input, expected}) => {
    const result = parseWithAcorn(input);
    if (result instanceof SyntaxError) {
      if (expected !== null && knownRejection(input, result)) return false;
      results.set(input, null);
    } else {
      if (expected === null && knownExtension(input, result)) return false;
      results.set(input, normalize(result));
    }
    return true;
  });
  assertCorpus({...corpus, entries}, input => results.get(input));
  const accepted = entries.filter(e => e.expected !== null).length;
  return {
    accepted,
    rejected: entries.length - accepted,
    skipped: corpus.entries.length - entries.length,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [seed = 0, numRuns = 1000] = process.argv.slice(2).map(Number);
  const opts = {toAST: toESTree, seed, numRuns, inputs: extraInputs};
  const {accepted, rejected, skipped} = checkAcorn(buildCorpus(es5, opts));
  console.log(
    `Matching ASTs: ${accepted}. Both rejected: ${rejected}. Known differences: ${skipped}.`
  );
}
