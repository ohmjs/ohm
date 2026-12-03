// Mutation testing: how good are the library's checks at catching realistic
// bugs in a hand-written parser? Plants one bug at a time in parser.ts, and
// reports which checks catch it: with acceptance only, and with spans.
//
// Usage: node experiments/es5-parser/mutants.ts [numRuns]

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {conformanceProperty, referenceSpans} from '../../index.ts';
import type {Span} from '../../index.ts';
import {conformanceExamples} from '../../src/conformance.ts';
import {parseSpans} from './spans.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(
  path.join(__dirname, '../../../../examples/ecmascript/src/es5.ohm'),
  'utf-8'
);
const es5 = ohm.grammars(src).ES5;
const reference = referenceSpans(es5 as any);
const observe = Object.keys(es5.rules).filter(r => /^[A-Z]/.test(r));
const parserSource = fs.readFileSync(path.join(__dirname, 'parser.ts'), 'utf-8');

// [description, search, replace]
const MUTANTS: [string, string, string][] = [
  [
    'ASI: forget `}` as a statement terminator',
    "    if (c === '}') return ['sc', this.src.slice(start, this.pos)];",
    '',
  ],
  [
    'ASI: forget multi-line comments as line terminators',
    '      if (end !== -1) {\n        this.pos = end + 2;\n        return',
    '      if (false) {\n        this.pos = end + 2;\n        return',
  ],
  [
    'spacesNoNL: allow line terminators in comments',
    '        if ([...body].some(isLineTerminator)) break;',
    '',
  ],
  [
    'Strings: allow `\\8` and `\\9`',
    "    if (isDec(c) || c === 'x' || c === 'u' || isLineTerminator(c)) return false;",
    "    if (c === 'x' || c === 'u' || isLineTerminator(c)) return false;",
  ],
  [
    'Numbers: no octal literals',
    '      if (this.digits(oct, 1)) return true;',
    '      if (false) return true;',
  ],
  [
    'Numbers: allow an exponent without digits',
    '        if (this.digits(dec, 1)) return;',
    '        this.digits(dec, 0);\n        return;',
  ],
  [
    'Regexes: no character classes (so `/[/]/` ends early)',
    '      return backslashSeq() || klass();',
    '      return backslashSeq();',
  ],
  [
    'Identifiers: forget strict-mode reserved words (e.g. `let`)',
    "const RESERVED = new Set([...KEYWORDS, ...FUTURE_RESERVED, 'null', 'true', 'false']);",
    "const RESERVED = new Set([...KEYWORDS, 'class', 'enum', 'extends', 'super', 'const', 'export', 'import', 'null', 'true', 'false']);",
  ],
  [
    'Identifiers: forget ZWNJ/ZWJ',
    " || c === '\\u200C' || c === '\\u200D') return 1;",
    ') return 1;',
  ],
  [
    'Postfix: allow a line break before `++`',
    "    const sp = this.spacesNoNL();\n    for (const [op, name] of [\n      ['++', 'postIncrement'],",
    "    const q = this.pos;\n    this.skipSpaces();\n    const sp = this.src.slice(q, this.pos);\n    for (const [op, name] of [\n      ['++', 'postIncrement'],",
  ],
  [
    'return: allow a line break before the expression',
    '    const sp = this.sameLineSpaces();\n    const e = sp !== null ? this.expression(false) : null;\n    if (!e) this.pos = p;',
    '    const sp = this.spacesNoNL();\n    const e = this.expression(false);\n    if (!e) this.pos = p;',
  ],
  [
    'Objects: no trailing commas',
    "    if (nonEmpty[0] === 'NonemptyListOf' && this.eat(',') && this.eat('}')) {",
    '    if (false) {',
  ],
  [
    'Equality: swap the names of `!=` and `!==`',
    "        ['!=', 'notEqual'],\n        ['===', 'eq'],\n        ['!==', 'notEq'],",
    "        ['!=', 'notEq'],\n        ['===', 'eq'],\n        ['!==', 'notEqual'],",
  ],
  [
    'for: allow `in` in the initializer',
    '        const init = optExpr(true);',
    '        const init = optExpr(false);',
  ],
  [
    'Statements: try ExpressionStatement before LabelledStatement',
    '      this.labelledStatement() ??\n      this.expressionStatement() ??',
    '      this.expressionStatement() ??\n      this.labelledStatement() ??',
  ],
  [
    'Commas: right-associative',
    '      const right = this.assignmentExpression(noIn);\n      if (!right) {',
    '      const right = this.expression(noIn);\n      if (!right) {',
  ],
  [
    'Objects: `get` is always a getter (so `{get: 1}` fails)',
    '      this.pos = start;\n    }\n    const name = this.propertyName();',
    '      return this.fail(start);\n    }\n    const name = this.propertyName();',
  ],
  [
    'Conditional: right-hand side ignores noIn',
    '        const b = this.assignmentExpression(noIn);',
    '        const b = this.assignmentExpression(false);',
  ],
];

const numRuns = Number(process.argv[2] ?? 500);
const examples = conformanceExamples(es5 as any);
const expected = new Map(examples.map(s => [s, reference(s)]));
const underscore = fs.readFileSync(
  path.join(__dirname, '../../../../examples/ecmascript/src/testdata/underscore-1.0.0.js'),
  'utf-8'
);
const key = (spans: Span[]) => JSON.stringify(spans.map(String).sort());

const COLUMNS = ['examples', 'examples+spans', 'random', 'random+spans', 'underscore'];
const results: string[][] = [];
for (const [i, [desc, search, replace]] of MUTANTS.entries()) {
  if (!parserSource.includes(search)) throw new Error(`Mutant ${i} doesn't apply: ${desc}`);
  const file = path.join(__dirname, `.mutant-${i}.ts`);
  fs.writeFileSync(file, parserSource.replace(search, replace));
  try {
    const mutant = await import(pathToFileURL(file).href);
    const parse = (s: string) => parseSpans(s, mutant.parse);
    // Whether the parser agrees with the grammar on `s` (with `exp` = the grammar's spans).
    const agrees = (s: string, exp: Span[] | null, spans: boolean) => {
      let act: Span[] | null;
      try {
        act = parse(s);
      } catch {
        return false;
      }
      if ((act === null) !== (exp === null)) return false;
      return !spans || act === null || key(act) === key(exp!);
    };
    const firstFailure = (spans: boolean) =>
      examples.find(s => !agrees(s, expected.get(s)!, spans));
    const random = (spans: boolean) =>
      fc.check(conformanceProperty(es5 as any, parse, {observe: spans ? observe : []}), {
        seed: 1,
        numRuns,
      });
    const q = (s: string | undefined) => (s !== undefined ? JSON.stringify(s) : '-');
    const show = (r: any) =>
      r.failed ? `run ${r.numRuns}: ${JSON.stringify(r.counterexample[0])}` : '-';
    const row = [
      desc,
      q(firstFailure(false)),
      q(firstFailure(true)),
      show(random(false)),
      show(random(true)),
      agrees(underscore, reference(underscore), true) ? '-' : 'yes',
    ];
    results.push(row);
    console.log(desc + COLUMNS.map((c, j) => `\n  ${c}: ${row[j + 1]}`).join(''));
  } finally {
    fs.unlinkSync(file);
  }
}
const caught = (col: number) => results.filter(r => r[col] !== '-').length;
console.log('\nNot caught by anything:');
for (const r of results) if (r.slice(1).every(c => c === '-')) console.log(`  ${r[0]}`);
console.log(
  `\nCaught (of ${results.length}): ` +
    COLUMNS.map((c, j) => `${c} ${caught(j + 1)}`).join(', ') +
    `; any without spans ${results.filter(r => [1, 3].some(j => r[j] !== '-')).length}` +
    `; any ${results.filter(r => r.slice(1).some(c => c !== '-')).length}`
);
