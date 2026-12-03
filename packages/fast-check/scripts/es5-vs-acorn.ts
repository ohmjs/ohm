// Differential testing: the Ohm ES5 grammar vs. acorn (in ES5 mode).
// Every disagreement is either a bug in the grammar, or in acorn.
//
// First checks the deterministic examples (see `conformanceExamples`), then
// fuzzes.
//
// Usage: node scripts/es5-vs-acorn.ts [numSeeds]

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import * as acorn from 'acorn';
import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {conformanceExamples, conformanceInputs} from '../src/conformance.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(
  process.env.GRAMMAR ?? path.join(__dirname, '../../../examples/ecmascript/src/es5.ohm'),
  'utf-8'
);
// ES5Lax has sloppy-mode reserved words, like acorn's default (non-module) mode.
const es5 = ohm.grammars(src).ES5Lax;

const ohmAccepts = (s: string) => es5.match(s, 'Program').succeeded();
const acornError = (s: string): string | null => {
  try {
    acorn.parse(s, {ecmaVersion: 5, sourceType: 'script'});
    return null;
  } catch (e) {
    return (e as Error).message.replace(/ \(\d+:\d+\)$/, '');
  }
};
const acornAccepts = (s: string) => acornError(s) === null;

// Errors that acorn reports but which come from the spec's *static
// semantics* (early errors), rather than its grammar. A context-free grammar
// isn't expected to rule these out, so we don't count them as disagreements.
const EARLY_ERRORS = [
  'Assigning to rvalue',
  'Unsyntactic break',
  'Unsyntactic continue',
  "'return' outside of function",
  'Label', // undefined or duplicate labels
  'Invalid Unicode escape', // escaped chars must be valid identifier chars
  'Escape sequence in keyword',
  'Redefinition of property', // e.g. two getters with the same name
  'regular expression flag', // invalid or duplicate flags
  ...(process.env.IGNORE ? process.env.IGNORE.split('|') : []),
];
const isEarlyError = (s: string) => {
  const err = acornError(s);
  return err !== null && EARLY_ERRORS.some(e => err.includes(e));
};

// Like JSON.stringify, but also escapes invisible characters.
const show = (s: string) =>
  JSON.stringify(s).replace(/[^\x21-\x7e]/gu, c => `\\u{${c.codePointAt(0)!.toString(16)}}`);

const agree = (s: string) => {
  const ohmOk = ohmAccepts(s);
  return ohmOk === acornAccepts(s) || (ohmOk && isEarlyError(s));
};
const suite = conformanceExamples(es5 as any);
const suiteFailures = suite.filter(s => !agree(s));
console.log(`Examples: ${suite.length}, ${suiteFailures.length} disagreements`);
for (const s of suiteFailures) console.log(`  ${show(s)}  (acorn: ${acornError(s)})`);

const inputs = conformanceInputs(es5 as any, {maxIterations: 3});
const numSeeds = Number(process.argv[2] ?? 10);
const found = new Map<string, string>();
const firstSeed = Number(process.argv[3] ?? 1);
for (let seed = firstSeed; seed < firstSeed + numSeeds; seed++) {
  const out = fc.check(fc.property(inputs, agree), {seed, numRuns: 2000});
  if (!out.failed) continue;
  const cx = out.counterexample![0];
  if (found.has(cx)) continue;
  const who = ohmAccepts(cx)
    ? `Ohm accepts, acorn rejects: ${acornError(cx)}`
    : 'acorn accepts, Ohm rejects';
  found.set(cx, who);
  console.log(`seed ${seed}: ${show(cx)}  (${who})`);
}
if (found.size === 0) console.log('No disagreements found.');
