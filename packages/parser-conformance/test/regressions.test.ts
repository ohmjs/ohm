import assert from 'node:assert/strict';
import test from 'node:test';

import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {assertConformance, buildCorpus, conformanceProperty} from '../index.ts';
import type {CorpusOptions} from '../index.ts';

const pairs: any = ohm.grammar(`
  G {
    Start = Pair+
    Pair = name ":" number
    name = letter+
    number = digit+
  }
`);

/** A corpus with only these inputs. */
function corpusOf(g: any, inputs: string[], opts: CorpusOptions) {
  const corpus = buildCorpus(g, {...opts, numRuns: 0, inputs});
  corpus.entries.length = inputs.length;
  return corpus;
}

test('examples: rules that are each an alternative of the other', () => {
  const g: any = ohm.grammar('G { Start = A A  A = B | "x"  B = A | "y" }');
  assert.ok(buildCorpus(g, {numRuns: 0}).entries.some(e => e.input === 'x y' && e.expected));
});

test('toAST: with byte offsets, `start` and `end` must be positions', () => {
  for (const input of ['a:1', 'é:1']) {
    const toAST = () => ({type: 'Range', from: {start: 9999, end: 1}});
    assert.throws(
      () => corpusOf(pairs, [input], {toAST, offsetUnit: 'utf8'}),
      /from\.start is 9999, which isn't a position/
    );
    assert.doesNotThrow(() => corpusOf(pairs, [input], {toAST}));
  }
});

test('random inputs have no unpaired surrogates', () => {
  const g: any = ohm.grammar('G { Start = any* }');
  const inputs: string[] = [];
  const parse = (s: string) => inputs.push(s);
  fc.assert(conformanceProperty(g, parse), {numRuns: 2000, seed: 3});
  assert.ok(inputs.some(s => /[^\0-\uffff]/u.test(s)));
  assert.deepEqual(
    inputs.filter(s => /\p{Surrogate}/u.test(s)),
    []
  );
});

test('examples and random generation share one walk per grammar and start rule', () => {
  const source = 'G { Start = name | "!"  name = "a" | "b" }';
  const g = ohm.grammar(source);
  let walks = 0;
  const createSemantics = g.createSemantics.bind(g);
  g.createSemantics = () => {
    walks++;
    return createSemantics();
  };
  const opts = {numRuns: 10, seed: 1};
  const corpus = buildCorpus(g, opts);
  assertConformance(g, s => g.match(s).succeeded() || null, {...opts, startRule: 'Start'});
  assert.equal(walks, 1);
  assert.deepEqual(buildCorpus(ohm.grammar(source), opts), corpus);
  buildCorpus(g, {...opts, startRule: 'name'});
  assert.equal(walks, 2);
});

test('assertConformance: random inputs are parsed in batches too', () => {
  let batches = 0;
  let single = 0;
  const accepts = (s: string) => pairs.match(s).succeeded() || null;
  const parse = Object.assign(
    (s: string) => {
      single++;
      return accepts(s);
    },
    {
      batch: (inputs: string[]) => {
        batches++;
        return inputs.map(s => () => accepts(s));
      },
    }
  );
  for (const opts of [{}, {seed: 1, numRuns: 300}]) assertConformance(pairs, parse, opts);
  // Skipping an input that can't be encoded must keep the batch in sync.
  assertConformance(pairs, parse, {offsetUnit: 'utf8', examples: [['\ud800']], numRuns: 0});
  assert.equal(batches, 3);
  assert.equal(single, 0);
});
