import fc from 'fast-check';

import {checkBatch} from './command.ts';
import type {Parser} from './command.ts';
import {checkInput, jsonLine} from './compare.ts';
import type {Comparison, Failure} from './compare.ts';
import {conformanceExamples, conformanceInputs} from './conformance.ts';
import type {GrammarLike} from './pexprs.ts';
import {makeReference} from './reference.ts';
import type {OffsetUnit, ReferenceOptions} from './reference.ts';

/**
 * Inputs, along with the results that the grammar expects for them. Checking a
 * parser against a corpus doesn't need Ohm (or JavaScript; see `formatCorpus`).
 */
export interface Corpus {
  /** What `expected` is, for inputs that the grammar accepts: `true`, or an AST. */
  comparison: Comparison;
  /** What the positions in `expected` count. */
  offsetUnit: OffsetUnit;
  entries: CorpusEntry[];
}

export interface CorpusEntry {
  input: string;
  /** Null if the grammar rejects the input. */
  expected: unknown;
}

export interface CorpusOptions extends ReferenceOptions {
  /** The number of random inputs, in addition to the deterministic examples. Default: 1000. */
  numRuns?: number;
  /** Seed for random inputs. Default: 0. */
  seed?: number;
  /** Your own inputs to include, e.g. real programs, or inputs that failed before. */
  inputs?: string[];
}

/**
 * Builds a corpus from the inputs that `assertConformance` would use. It's
 * deterministic, except that a few of the most deeply nested inputs may come and
 * go: they're left out if they're too deep for Ohm, which can vary slightly.
 *
 * Inputs with unpaired surrogates are left out, since they can't be
 * represented in UTF-8.
 */
export function buildCorpus(grammar: GrammarLike, opts: CorpusOptions = {}): Corpus {
  const {startRule, numRuns = 1000, seed = 0} = opts;
  const reference = makeReference(grammar, opts);
  const random =
    numRuns > 0 ? fc.sample(conformanceInputs(grammar, {startRule}), {numRuns, seed}) : [];
  const inputs = new Set([
    ...(opts.inputs ?? []),
    ...conformanceExamples(grammar, startRule),
    ...random,
  ]);
  const entries: CorpusEntry[] = [];
  for (const input of inputs) {
    if (/\p{Surrogate}/u.test(input)) continue;
    entries.push({input, expected: reference.run(input)});
  }
  const {comparison, offsetUnit} = reference;
  return {comparison, offsetUnit, entries};
}

const FORMAT = 'ohm-conformance-corpus';
const VERSION = 1;

/**
 * Formats a corpus as JSON Lines, to be saved in a file, and used by parsers in
 * any language. The first line is a header:
 *
 *     {"format": "ohm-conformance-corpus", "version": 1, "comparison": "ast", "offsetUnit": "utf8"}
 *
 * Every other line is `[input, expected]`, where `expected` is null if the input
 * must be rejected.
 */
export function formatCorpus(corpus: Corpus): string {
  const {comparison, offsetUnit, entries} = corpus;
  const header = {format: FORMAT, version: VERSION, comparison, offsetUnit};
  const lines = entries.map(({input, expected}) => jsonLine([input, expected]));
  return `${[JSON.stringify(header), ...lines].join('\n')}\n`;
}

/** The inverse of `formatCorpus`. */
export function parseCorpus(text: string): Corpus {
  const [first, ...lines] = text.split('\n').filter(line => line !== '');
  const header = first === undefined ? undefined : JSON.parse(first);
  if (header?.format !== FORMAT) throw new Error('Not a conformance corpus');
  if (header.version !== VERSION) {
    throw new Error(`Unsupported corpus version ${header.version}`);
  }
  const entries = lines.map(line => {
    const [input, expected] = JSON.parse(line);
    return {input, expected};
  });
  const {comparison, offsetUnit} = header;
  return {comparison, offsetUnit, entries};
}

/**
 * Checks `parse` against every input in a corpus. Unlike `assertConformance`, it
 * doesn't stop at the first failure: it throws an error that shows the shortest
 * failing input for each kind of failure (up to `maxFailures`; default 10).
 */
export function assertCorpus(
  corpus: Corpus,
  parse: Parser,
  opts: {maxFailures?: number} = {}
): void {
  checkBatch(
    parse,
    corpus.entries.map(e => e.input),
    run => checkEntries(corpus, run, opts.maxFailures ?? 10)
  );
}

function checkEntries(corpus: Corpus, run: Parser, maxFailures: number): void {
  const byCategory = new Map<string, {input: string; failure: Failure}>();
  let numFailures = 0;
  for (const {input, expected} of corpus.entries) {
    const failure = checkInput(input, expected, run, corpus.comparison);
    if (!failure) continue;
    numFailures++;
    const best = byCategory.get(failure.category);
    if (!best || input.length < best.input.length) {
      byCategory.set(failure.category, {input, failure});
    }
  }
  if (numFailures === 0) return;
  const shown = [...byCategory.values()]
    .sort((a, b) => a.input.length - b.input.length)
    .slice(0, maxFailures)
    .map(({failure}) => failure.message);
  throw new Error(
    `Parser fails on ${numFailures} of ${corpus.entries.length} inputs. ` +
      `Kinds of failure: ${byCategory.size}. The shortest input for each` +
      `${byCategory.size > shown.length ? ` (first ${shown.length})` : ''}:\n\n` +
      shown.join('\n\n')
  );
}
