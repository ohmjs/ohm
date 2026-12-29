import assert from 'node:assert/strict';
import test from 'node:test';

import {assertCorpus, buildCorpus, formatCorpus, parseCorpus} from '../index.ts';
import {arith, fastParse, OBSERVED} from './fixtures/arith.ts';
import {fastJson} from './fixtures/fastJson.ts';
import {json, toAST} from './fixtures/json.ts';

const g = json as any;

function messageOf(f: () => void): string {
  try {
    f();
  } catch (e) {
    return (e as Error).message;
  }
  return '';
}

test("offsetUnit: 'utf8'", () => {
  const input = '["\u00e9", "\u20ac", "\u{1F600}", 1]';
  const {entries} = buildCorpus(g, {toAST, offsetUnit: 'utf8', inputs: [input], numRuns: 0});
  const ast = entries[0].expected as any;
  const bytes = Buffer.from(input);
  assert.equal(ast.end, bytes.length);
  assert.deepEqual(
    ast.elements.map((e: any) => bytes.subarray(e.start, e.end).toString()),
    ['"\u00e9"', '"\u20ac"', '"\u{1F600}"', '1']
  );
  // Spans too.
  const corpus = buildCorpus(g, {
    observe: ['Array_nonEmpty', 'True'],
    offsetUnit: 'utf8',
    inputs: ['["\u20ac", true]'],
    numRuns: 0,
  });
  assert.deepEqual(corpus.entries[0].expected, [
    ['Array_nonEmpty', 0, 13],
    ['True', 8, 12],
  ]);
});

test('corpus: round trip, for each kind of comparison', () => {
  for (const [grammar, parse, opts] of [
    [json, fastJson, {toAST}],
    [json, fastJson, {}],
    [arith, fastParse, {observe: OBSERVED}],
  ] as any[]) {
    const corpus = buildCorpus(grammar, {...opts, numRuns: 100});
    const text = formatCorpus(corpus);
    assert.deepEqual(parseCorpus(text), corpus);
    // Deterministic, so that it can be checked into version control.
    assert.equal(formatCorpus(buildCorpus(grammar, {...opts, numRuns: 100})), text);
    // Representable in UTF-8, and in lines, by any definition.
    assert.equal(Buffer.from(text).toString(), text);
    assert.doesNotMatch(text, /[\r\u0085\u2028\u2029]/);
    assertCorpus(parseCorpus(text), parse);
  }
  assert.throws(() => parseCorpus('{}\n'), /Not a conformance corpus/);
  assert.throws(() => parseCorpus(''), /Not a conformance corpus/);
});

test('corpus: reports the shortest input for each kind of failure', () => {
  const corpus = buildCorpus(g, {
    toAST,
    numRuns: 0,
    inputs: ['[tooe]', '["10", 2]', '["10"]', '"7"'],
  });
  corpus.entries.length = 4;
  const parse = (s: string) =>
    fastJson(s, s.includes('t') ? 'keywordHash' : 'internedNumbers');
  assert.equal(
    messageOf(() => assertCorpus(corpus, parse)),
    [
      'Parser fails on 4 of 4 inputs. Kinds of failure: 3. The shortest input for each:',
      '',
      'Parser disagrees with the grammar on "\\"7\\""',
      '  at type: expected "String", got "Number"',
      '',
      'Parser accepts an input that the grammar rejects: "[tooe]"',
      '',
      'Parser disagrees with the grammar on "[\\"10\\"]"',
      '  at elements[0].type: expected "String", got "Number"',
    ].join('\n')
  );
  assert.match(
    messageOf(() => assertCorpus(corpus, parse, {maxFailures: 1})),
    /Kinds of failure: 3\. The shortest input for each \(first 1\):\n\n[^\n]*\n[^\n]*$/
  );
});
