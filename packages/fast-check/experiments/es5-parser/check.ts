// Checks parser.ts against the ES5 grammar.
//
// Usage: node experiments/es5-parser/check.ts [numRuns] [numSeeds]

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import * as acorn from 'acorn';
import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {
  boundarySuite,
  conformanceProperty,
  corpusMutationArbitrary,
  coveringSuite,
  formatTree,
  referenceParser,
  treesEqual,
} from '../../index.ts';
import {parse} from './parser.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(
  path.join(__dirname, '../../../../examples/ecmascript/src/es5.ohm'),
  'utf-8'
);
const es5 = ohm.grammars(src).ES5;
const reference = referenceParser(es5 as any);

// 1. The covering suite: deterministic, minimal inputs for every alternative.
let t0 = Date.now();
const {examples} = coveringSuite(es5 as any);
const failures = examples.filter(s => !treesEqual(parse(s), reference(s)));
console.log(
  `Covering suite: ${failures.length}/${examples.length} failures (${Date.now() - t0}ms)`
);
for (const s of failures.slice(0, 5)) {
  console.log(
    `  ${JSON.stringify(s)}\n    expected: ${formatTree(reference(s))}\n    actual:   ${formatTree(parse(s))}`
  );
}
if (failures.length > 0) process.exit(1);

// 1b. The boundary suite: inputs that violate one constraint of the grammar.
t0 = Date.now();
const boundary = boundarySuite(es5 as any);
const boundaryFailures = boundary.filter(s => !treesEqual(parse(s), reference(s)));
console.log(
  `Boundary suite: ${boundaryFailures.length}/${boundary.length} failures (${Date.now() - t0}ms)`
);
for (const s of boundaryFailures.slice(0, 5)) {
  console.log(
    `  ${JSON.stringify(s)}\n    expected: ${formatTree(reference(s))}\n    actual:   ${formatTree(parse(s))}`
  );
}
if (boundaryFailures.length > 0) process.exit(1);

// 2. Random conformance testing.
const numRuns = Number(process.argv[2] ?? 1000);
const numSeeds = Number(process.argv[3] ?? 5);
for (let seed = 1; seed <= numSeeds; seed++) {
  t0 = Date.now();
  const out = fc.check(conformanceProperty(es5 as any, parse), {seed, numRuns});
  if (out.failed) {
    console.log(
      `seed ${seed}: FAILED after ${out.numRuns} runs (${Date.now() - t0}ms)\n  ${out.errorInstance}`
    );
    process.exit(1);
  }
  console.log(`seed ${seed}: ${numRuns} runs passed (${Date.now() - t0}ms)`);
}

// 3. Real code: underscore.js, and mutations of its statements.
const underscore = fs.readFileSync(
  path.join(__dirname, '../../../../examples/ecmascript/src/testdata/underscore-1.0.0.js'),
  'utf-8'
);
t0 = Date.now();
const expected = reference(underscore);
const t1 = Date.now();
const actual = parse(underscore);
const t2 = Date.now();
console.log(
  `underscore.js: ${treesEqual(actual, expected) ? 'same tree' : 'DIFFERENT TREES'}` +
    ` (Ohm: ${t1 - t0}ms, parser.ts: ${t2 - t1}ms)`
);

// Its statements, as a corpus. (Canonical trees have no source positions,
// so we use acorn to find them.)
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
for (let seed = 1; seed <= numSeeds; seed++) {
  t0 = Date.now();
  const out = fc.check(
    fc.property(mutations, s => {
      const ok = treesEqual(parse(s), reference(s));
      if (!ok) {
        throw new Error(
          `${JSON.stringify(s)}\n  expected: ${formatTree(reference(s))}\n  actual:   ${formatTree(parse(s))}`
        );
      }
    }),
    {seed, numRuns}
  );
  if (out.failed) {
    console.log(
      `corpus seed ${seed}: FAILED after ${out.numRuns} runs\n  ${out.errorInstance}`
    );
    process.exit(1);
  }
  console.log(
    `corpus seed ${seed}: ${numRuns} mutations of ${corpus.length} statements passed (${Date.now() - t0}ms)`
  );
}
