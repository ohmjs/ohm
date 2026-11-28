import fc from 'fast-check';

import {formatTree, referenceParser, treesEqual} from './canonicalTree.ts';
import type {CanonicalTreeOptions, Tree} from './canonicalTree.ts';
import {grammarArbitrary} from './generator.ts';
import type {GrammarArbitraryOptions} from './generator.ts';
import {nearMissArbitrary} from './nearMiss.ts';
import type {NearMissOptions} from './nearMiss.ts';
import type {GrammarLike} from './pexprs.ts';

export interface ConformanceOptions
  extends GrammarArbitraryOptions,
    NearMissOptions,
    CanonicalTreeOptions {
  /** Include near misses (mostly-invalid inputs) as well as valid ones. Default: true. */
  nearMisses?: boolean;
}

/**
 * Inputs for conformance testing: valid inputs (coverage-guided and
 * boundary-biased by default), mixed with near misses.
 */
export function conformanceInputs(
  grammar: GrammarLike,
  opts: ConformanceOptions = {}
): fc.Arbitrary<string> {
  const genOpts = {targeted: true, boundary: true, ...opts};
  const valid = grammarArbitrary(grammar, genOpts);
  if (opts.nearMisses === false) return valid;
  // Coverage is only recorded for the valid inputs.
  const nearMisses = nearMissArbitrary(grammar, {...genOpts, coverage: undefined});
  return fc.oneof(valid, nearMisses);
}

/**
 * A fast-check property that checks `parse` against the grammar: on every
 * input, `parse` must return the same canonical tree as the grammar (see
 * `Tree`), or `null` when the grammar rejects the input.
 *
 * ```ts
 * fc.assert(conformanceProperty(grammar, input => myParser(input)));
 * ```
 */
export function conformanceProperty(
  grammar: GrammarLike,
  parse: (input: string) => Tree | null,
  opts: ConformanceOptions = {}
): fc.IPropertyWithHooks<[string]> {
  const reference = referenceParser(grammar, opts);
  return fc.property(conformanceInputs(grammar, opts), input => {
    const expected = reference(input);
    let actual: Tree | null;
    try {
      actual = parse(input);
    } catch (e) {
      throw new Error(
        `Parser threw on ${JSON.stringify(input)}: ${e}\n  expected: ${formatTree(expected)}`
      );
    }
    if (!treesEqual(actual, expected)) {
      throw new Error(
        `Parser disagrees with the grammar on ${JSON.stringify(input)}\n` +
          `  expected: ${formatTree(expected)}\n` +
          `  actual:   ${formatTree(actual)}`
      );
    }
  });
}
