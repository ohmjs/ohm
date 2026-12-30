import test from 'node:test';

import {assertCorpus, buildCorpus} from '../index.ts';
import {es5, toESTree} from '../examples/es5-estree.ts';
import {parseWithV18} from '../examples/es5-estree-v18.ts';
import {extraInputs} from '../examples/es5-vs-acorn.ts';

test('v18 migration: ES5 ESTree operation matches the v17 reference', () => {
  const corpus = buildCorpus(es5, {
    toAST: toESTree,
    inputs: extraInputs,
    numRuns: 100,
    seed: 0,
  });
  assertCorpus(corpus, parseWithV18);
});
