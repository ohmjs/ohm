// Checks parser.ts against the ES5 grammar.
//
// Usage: node experiments/es5-parser/check.ts [numRuns] [numSeeds]

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {conformanceProperty, referenceSpans} from '../../index.ts';
import {conformanceExamples} from '../../src/conformance.ts';
import {parseSpans} from './spans.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(
  path.join(__dirname, '../../../../examples/ecmascript/src/es5.ohm'),
  'utf-8'
);
const es5 = ohm.grammars(src).ES5;

// The parser builds a node for every syntactic rule, so observe all of them.
export const OBSERVE = Object.keys(es5.rules).filter(r => /^[A-Z]/.test(r));
const prop = conformanceProperty(es5 as any, parseSpans, {observe: OBSERVE});

// 1. The examples: deterministic inputs that cover every alternative, and
// probe the boundaries of the language.
let t0 = Date.now();
const examples = conformanceExamples(es5 as any).map(s => [s] as [string]);
console.log(`${examples.length} examples (${Date.now() - t0}ms)`);
t0 = Date.now();
const out = fc.check(prop, {examples, numRuns: examples.length});
if (out.failed) {
  console.log(`Examples: FAILED\n  ${out.errorInstance}`);
  process.exit(1);
}
console.log(`Examples: passed (${Date.now() - t0}ms)`);

// 2. Random inputs.
const numRuns = Number(process.argv[2] ?? 1000);
const numSeeds = Number(process.argv[3] ?? 5);
for (let seed = 1; seed <= numSeeds; seed++) {
  t0 = Date.now();
  const out = fc.check(prop, {seed, numRuns});
  if (out.failed) {
    console.log(
      `seed ${seed}: FAILED after ${out.numRuns} runs (${Date.now() - t0}ms)\n  ${out.errorInstance}`
    );
    process.exit(1);
  }
  console.log(`seed ${seed}: ${numRuns} runs passed (${Date.now() - t0}ms)`);
}

// 3. Real code: underscore.js.
const underscore = fs.readFileSync(
  path.join(__dirname, '../../../../examples/ecmascript/src/testdata/underscore-1.0.0.js'),
  'utf-8'
);
t0 = Date.now();
const expected = referenceSpans(es5 as any)(underscore);
const t1 = Date.now();
const actual = parseSpans(underscore);
const t2 = Date.now();
const key = (spans: unknown[] | null) => JSON.stringify(spans?.map(String).sort());
console.log(
  `underscore.js: ${key(actual) === key(expected) ? 'same spans' : 'DIFFERENT SPANS'}` +
    ` (${expected?.length} spans; Ohm: ${t1 - t0}ms, parser.ts: ${t2 - t1}ms)`
);
