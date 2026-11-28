import fc from 'fast-check';

import {TargetHeights} from './analysis.ts';
import type {Target} from './analysis.ts';
import {isMinor} from './coverage.ts';
import {GrammarGenerator, makeMatchPredicate} from './generator.ts';
import {isSyntactic, makeApply} from './pexprs.ts';
import type {GrammarLike} from './pexprs.ts';
import {forEachMark, render} from './tree.ts';

export interface CoveringSuiteOptions {
  /** The rule to generate. Defaults to the grammar's default start rule. */
  startRule?: string;
  /**
   * Also cover alternatives in built-in rules (e.g. `alnum`) and character
   * ranges (e.g. `"a".."z"`). Default: false.
   */
  includeAll?: boolean;
  /** How many candidates to try for each alternative. Default: 20. */
  attempts?: number;
  /** Seed for generation; the same seed gives the same suite. Default: 0. */
  seed?: number;
}

export interface CoveringSuite {
  /** The inputs. Together, they cover every alternative except `uncovered`. */
  examples: string[];
  /**
   * Alternatives for which no valid input could be generated. These are
   * often dead: due to PEG ordered choice, they can never match.
   */
  uncovered: Target[];
}

/**
 * Generates a small, deterministic set of short, valid inputs that together
 * exercise every alternative reachable from the start rule — in the spirit of
 * Purdom's sentence generator ("A sentence generator for testing parsers",
 * 1972).
 *
 * Greedily, for each alternative that isn't covered yet, it generates
 * derivations that include the alternative and are as shallow as possible,
 * and keeps the shortest valid one. Since every input covers many
 * alternatives, the suite is much smaller than the number of alternatives.
 *
 * Useful as a regression corpus, or as examples of the language.
 */
export function coveringSuite(
  grammar: GrammarLike,
  opts: CoveringSuiteOptions = {}
): CoveringSuite {
  const startRule = opts.startRule ?? grammar.defaultStartRule;
  if (!startRule) {
    throw new Error('Grammar has no default start rule; please specify `startRule`');
  }
  // For readability: a single space between tokens.
  const gen = new GrammarGenerator(grammar, {
    startRule,
    targeted: true,
    overrides: {spaces: fc.constant(' ')},
  });
  const accepts = makeMatchPredicate(grammar, startRule);
  const attempts = opts.attempts ?? 20;
  const relevant = (t: Target) => opts.includeAll || !isMinor(t);
  // Prefer readable examples: ASCII-only first, then shortest.
  const cost = (s: string) => [...s].filter(c => c > '~').length * 1000 + s.length;

  const syn = isSyntactic(startRule);
  const covered = new Set<number>();
  const examples: string[] = [];
  const uncovered: Target[] = [];

  // Deepest alternatives first: their derivations pass through many other
  // alternatives on the way, which then don't need examples of their own.
  const app = makeApply(grammar, startRule);
  const depth = new Map(
    gen.targets.map(t => [t, new TargetHeights(gen.analysis, t).height(app, true)])
  );
  const targets = gen.targets.filter(relevant).sort((a, b) => depth.get(b)! - depth.get(a)!);

  for (const target of targets) {
    if (covered.has(target.id)) continue;
    const arb = gen.targetArbitrary(startRule, target, 0);
    let best: {text: string; ids: number[]} | undefined;
    if (arb) {
      for (const frag of fc.sample(arb, {numRuns: attempts, seed: opts.seed ?? 0})) {
        // Leading and trailing spaces are skipped anyway (for a syntactic start rule).
        const text = syn ? render(frag).trim() : render(frag);
        if (best && cost(text) >= cost(best.text)) continue;
        if (!accepts(text)) continue;
        const ids: number[] = [];
        forEachMark(frag, id => ids.push(id));
        best = {text, ids};
      }
    }
    if (best) {
      examples.push(best.text);
      for (const id of best.ids) covered.add(id);
    } else {
      uncovered.push(target);
    }
  }
  return {examples, uncovered};
}
