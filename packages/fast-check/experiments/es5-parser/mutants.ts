// Mutation testing: how good are the library's checks at catching realistic
// bugs in a hand-written parser? Plants one bug at a time in parser.ts, and
// reports which checks catch it.
//
// Usage: node experiments/es5-parser/mutants.ts [numRuns]

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import * as acorn from 'acorn';
import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {
  boundarySuite,
  conformanceInputs,
  conformanceProperty,
  corpusMutationArbitrary,
  coveringSuite,
  referenceParser,
  treesEqual,
} from '../../index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(
  path.join(__dirname, '../../../../examples/ecmascript/src/es5.ohm'),
  'utf-8'
);
const es5 = ohm.grammars(src).ES5;
const reference = referenceParser(es5 as any);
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
const suite = coveringSuite(es5 as any).examples;
const boundary = boundarySuite(es5 as any);

const underscore = fs.readFileSync(
  path.join(__dirname, '../../../../examples/ecmascript/src/testdata/underscore-1.0.0.js'),
  'utf-8'
);
const statements = new Set<string>();
const visit = (n: any) => {
  if (!n || typeof n.type !== 'string') return;
  if (/Statement$|Declaration$/.test(n.type) && n.end - n.start < 1500) {
    statements.add(underscore.slice(n.start, n.end));
  }
  for (const v of Object.values(n)) {
    if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === 'object') visit(v);
  }
};
visit(acorn.parse(underscore, {ecmaVersion: 5}));
const corpus = [...statements].filter(s => reference(s) !== null);
const mutations = corpusMutationArbitrary(es5 as any, corpus, {maxMutations: 3});

const results: string[][] = [];
for (const [i, [desc, search, replace]] of MUTANTS.entries()) {
  if (!parserSource.includes(search)) throw new Error(`Mutant ${i} doesn't apply: ${desc}`);
  const file = path.join(__dirname, `.mutant-${i}.ts`);
  fs.writeFileSync(file, parserSource.replace(search, replace));
  try {
    const {parse} = await import(pathToFileURL(file).href);
    // ACCEPT_ONLY=1 compares only whether each side accepts the input, not the trees.
    const agree = process.env.ACCEPT_ONLY
      ? (s: string) => (parse(s) === null) === (reference(s) === null)
      : (s: string) => treesEqual(parse(s), reference(s));
    const bySuite = suite.find(s => !agree(s));
    const byBoundary = boundary.find(s => !agree(s));
    const random = process.env.ACCEPT_ONLY
      ? fc.check(fc.property(conformanceInputs(es5 as any), agree), {seed: 1, numRuns})
      : fc.check(conformanceProperty(es5 as any, parse), {seed: 1, numRuns});
    const corpusRun = fc.check(fc.property(mutations, agree), {seed: 1, numRuns});
    const whole = agree(underscore);
    const show = (r: any) =>
      r.failed ? `run ${r.numRuns}: ${JSON.stringify(r.counterexample[0])}` : '-';
    const q = (s: string | undefined) => (s !== undefined ? JSON.stringify(s) : '-');
    results.push([
      desc,
      q(bySuite),
      q(byBoundary),
      show(random),
      show(corpusRun),
      whole ? '-' : 'yes',
    ]);
    const r = results.at(-1)!;
    console.log(
      `${desc}\n  suite: ${r[1]}\n  boundary: ${r[2]}\n  random: ${r[3]}\n  corpus: ${r[4]}\n  underscore.js: ${r[5]}`
    );
  } finally {
    fs.unlinkSync(file);
  }
}
const caught = (col: number) => results.filter(r => r[col] !== '-').length;
console.log('\nNot caught by anything:');
for (const r of results) if (r.slice(1).every(c => c === '-')) console.log(`  ${r[0]}`);
console.log(
  `\nCaught (of ${results.length}): suite ${caught(1)}, boundary ${caught(2)}, random ${caught(3)}, corpus ${caught(4)}, underscore.js ${caught(5)}` +
    `, any ${results.filter(r => r.slice(1).some(c => c !== '-')).length}`
);
