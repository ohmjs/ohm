import fc from 'fast-check';

import {runAll} from './command.ts';
import type {Parser} from './command.ts';
import {checkInput} from './compare.ts';
import {boundarySuite, coveringSuite} from './coveringSuite.ts';
import {grammarArbitraryWith} from './generator.ts';
import type {GrammarArbitraryOptions} from './generator.ts';
import {nearMissArbitrary} from './nearMiss.ts';
import type {GrammarLike} from './pexprs.ts';
import {makeReference} from './reference.ts';
import type {ReferenceOptions} from './reference.ts';

export type ConformanceOptions = ReferenceOptions;

/**
 * Inputs for conformance testing: valid inputs (coverage-guided, and biased
 * toward boundary cases), mixed with near misses.
 */
export function conformanceInputs(
  grammar: GrammarLike,
  opts: GrammarArbitraryOptions = {}
): fc.Arbitrary<string> {
  const genOpts = {targeted: true, boundary: true, ...opts};
  const valid = grammarArbitraryWith(grammar, genOpts);
  // Coverage is only recorded for the valid inputs.
  const nearMisses = nearMissArbitrary(grammar, {...genOpts, coverage: undefined});
  return fc.oneof(valid, nearMisses);
}

/**
 * A fast-check property that checks `parse` against the grammar. On every
 * input, `parse` must return null if and only if the grammar rejects it. With
 * `toAST` or `observe`, it must also return the same AST or spans as the
 * grammar when it accepts an input.
 *
 * This only uses random inputs; `assertConformance` also checks a set of
 * deterministic examples, which are much better at finding some bugs.
 *
 * ```ts
 * fc.assert(conformanceProperty(grammar, input => myParser(input)));
 * ```
 */
export function conformanceProperty(
  grammar: GrammarLike,
  parse: Parser,
  opts: ConformanceOptions = {}
): fc.IPropertyWithHooks<[string]> {
  const reference = makeReference(grammar, opts);
  return fc.property(conformanceInputs(grammar, {startRule: opts.startRule}), input => {
    // Unpaired surrogates can't be represented in UTF-8.
    if (reference.offsetUnit === 'utf8' && /\p{Surrogate}/u.test(input)) return;
    const {comparison, observe} = reference;
    const failure = checkInput(input, reference.run(input), parse, comparison, observe);
    if (failure) throw new Error(failure.message);
  });
}

/**
 * Checks `parse` against the grammar (see `conformanceProperty`): first on a
 * deterministic set of examples (see `conformanceExamples`), then on random
 * inputs. Throws on the first disagreement. Accepts fast-check's parameters,
 * e.g. `numRuns` (the number of random inputs; default 100) or `seed`.
 *
 * ```ts
 * test('my parser conforms to the grammar', () => {
 *   assertConformance(grammar, input => myParser(input), {
 *     toAST: match => semantics(match).toAST(),
 *   });
 * });
 * ```
 */
export function assertConformance(
  grammar: GrammarLike,
  parse: Parser,
  opts: ConformanceOptions & fc.Parameters<[string]> = {}
): void {
  const {startRule, observe, toAST, offsetUnit, ...params} = opts;
  // Examples count toward fast-check's `numRuns`, so run them separately.
  const examples: [string][] = [
    ...(params.examples ?? []),
    ...conformanceExamples(grammar, startRule).map(s => [s] as [string]),
  ];
  const run = runAll(
    parse,
    examples.map(([s]) => s)
  );
  const prop = conformanceProperty(grammar, run, {startRule, observe, toAST, offsetUnit});
  // Include our error messages in fast-check's report (which some test
  // runners only show the message of).
  const base = {includeErrorInReport: true, ...params};
  fc.assert(prop, {...base, examples, numRuns: examples.length});
  fc.assert(prop, {...base, examples: []});
}

const examplesCache = new WeakMap<GrammarLike, Map<string | undefined, string[]>>();

/**
 * A small, deterministic set of inputs: short valid inputs that together
 * cover every alternative in the grammar, and inputs right at the boundary
 * of the language. E.g. zero repetitions of `e+`, the excluded `e` in `~e`,
 * line breaks and comments between tokens, and keywords in place of
 * identifiers. (Computing them takes a few seconds for a big grammar, so
 * they're cached.)
 */
export function conformanceExamples(grammar: GrammarLike, startRule?: string): string[] {
  let byRule = examplesCache.get(grammar);
  if (!byRule) examplesCache.set(grammar, (byRule = new Map()));
  let examples = byRule.get(startRule);
  if (!examples) {
    const covering = coveringSuite(grammar, {startRule});
    const boundary = boundarySuite(grammar, {startRule, covering});
    examples = [...new Set([...covering.examples, ...boundary])];
    byRule.set(startRule, examples);
  }
  return examples;
}
