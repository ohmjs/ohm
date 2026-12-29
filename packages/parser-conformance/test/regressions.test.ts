import assert from 'node:assert/strict';
import test from 'node:test';

import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {
  assertConformance,
  assertCorpus,
  buildCorpus,
  conformanceProperty,
  referenceSpans,
} from '../index.ts';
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

test('spans: errors show the right text with byte offsets', () => {
  const corpus = corpusOf(pairs, ['éé:1 b:2'], {observe: ['Pair'], offsetUnit: 'utf8'});
  assert.throws(
    () => assertCorpus(corpus, () => [['Pair', 0, 6]]),
    /missing {2}Pair {2}7-10 {2}"b:2"/
  );
});

test('spans: a result that is malformed is blamed on its input', () => {
  const corpus = corpusOf(pairs, ['a:1', 'b:2 c:3'], {observe: ['Pair']});
  const parse = (s: string) => (s === 'a:1' ? [['Pair', 0, 3]] : [['Pair', 'x', 3]]);
  assert.throws(
    () => assertCorpus(corpus, parse),
    /fails on 1 of 2 .*array of spans.*"b:2 c:3"/s
  );
});

test('spans: alternatives that only differ in what is in a lookahead', () => {
  const spansOf = (body: string, input: string) => {
    const g = ohm.grammar(`G { Start = ${body}  Item = "a"  Other = "b" }`);
    return referenceSpans(g as any)(input);
  };
  const items = [
    ['Start', 0, 3],
    ['Item', 0, 1],
    ['Item', 2, 3],
  ];
  assert.deepEqual(spansOf('&Item Item end | Item Item end', 'a a'), items);
  // The first alternative looks possible at first, but not once we get to the last `Item`.
  assert.deepEqual(spansOf('(&Item ~(Item Item) | Item) Item', 'a a'), items);
  assert.deepEqual(spansOf('(&Item ~(Item Item) | Item) Item', 'a'), [['Item', 0, 1]]);
});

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
  assert.equal(batches, 2);
  assert.equal(single, 0);
});
