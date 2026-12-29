import fc from 'fast-check';

import {TargetHeights} from './analysis.ts';
import type {Target} from './analysis.ts';
import {enumerateMutationSites, isMinor} from './coverage.ts';
import {GrammarGenerator, makeMatchPredicate, plainSpace} from './generator.ts';
import {isSyntactic, makeApply} from './pexprs.ts';
import type {GrammarLike} from './pexprs.ts';
import {grammarAlphabet} from './nearMiss.ts';
import {treeParser} from './spans.ts';
import type {ParseNode} from './spans.ts';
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
  /**
   * For each uncovered alternative, the shortest input that was generated
   * for it (if any), even though the grammar rejects it. These are often
   * good boundary cases (see `boundarySuite`).
   */
  rejected: string[];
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
  // For readability: a single space between tokens (if allowed).
  const gen = new GrammarGenerator(grammar, {
    startRule,
    targeted: true,
    overrides: {spaces: fc.constant(plainSpace(grammar))},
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
  const rejected: string[] = [];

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
    let shortestRejected: string | undefined;
    if (arb) {
      for (const frag of fc.sample(arb, {numRuns: attempts, seed: opts.seed ?? 0})) {
        // Leading and trailing spaces are skipped anyway (for a syntactic start rule).
        const text = syn ? render(frag).trim() : render(frag);
        if (best && cost(text) >= cost(best.text)) continue;
        if (!accepts(text)) {
          if (shortestRejected === undefined || cost(text) < cost(shortestRejected)) {
            shortestRejected = text;
          }
          continue;
        }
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
      if (shortestRejected !== undefined) rejected.push(shortestRejected);
    }
  }
  return {examples, uncovered, rejected};
}

export interface BoundarySuiteOptions {
  /** The rule to generate. Defaults to the grammar's default start rule. */
  startRule?: string;
  /** Max number of inputs per mutation site. Default: 3. */
  perSite?: number;
  /** How many candidates to try for each site. Default: 20. */
  attempts?: number;
  /** Seed for generation; the same seed gives the same suite. Default: 0. */
  seed?: number;
  /** The covering suite to build on, if it's already been computed. */
  covering?: CoveringSuite;
}

/**
 * Generates short inputs right at the boundary of the language, where
 * hand-written parsers tend to go wrong. Most of them are invalid; the valid
 * ones are unusual. Complements `coveringSuite`, which only produces typical
 * valid inputs, and is built from it:
 *
 * - **Mutated constraints.** For every `e+`, zero repetitions (e.g. `1e+`, an
 *   exponent with no digits). For every `~e rest`, `e` in place of `rest`
 *   (e.g. a string containing a bare quote). This is grammar-based mutation
 *   testing (e.g. Offutt, Ammann & Liu, "Mutation testing implements
 *   grammar-based testing", 2006): the inputs come from slightly mutated
 *   grammars.
 * - **Whitespace variants** of the covering suite, where one space is
 *   replaced by a line break, a comment containing a line break, or nothing.
 *   Grammars often encode line-sensitive rules (like automatic semicolon
 *   insertion) and token boundaries in these gaps.
 * - **Word substitutions**: each word that appears as a terminal in the
 *   grammar (e.g. a keyword), substituted for a token of each lexical rule
 *   (e.g. `let` as an identifier, or `get` as a property name).
 * - **Rejected derivations**: the covering suite's attempts at alternatives it
 *   couldn't produce a valid input for (e.g. `for (a in b;;)`, where the
 *   grammar excludes `in`).
 */
export function boundarySuite(
  grammar: GrammarLike,
  opts: BoundarySuiteOptions = {}
): string[] {
  const startRule = opts.startRule ?? grammar.defaultStartRule;
  if (!startRule) {
    throw new Error('Grammar has no default start rule; please specify `startRule`');
  }
  const syn = isSyntactic(startRule);
  const cost = (s: string) => [...s].filter(c => c > '~').length * 1000 + s.length;
  const examples = new Set<string>();

  // Mutated constraints.
  const gen = new GrammarGenerator(grammar, {
    startRule,
    overrides: {spaces: fc.constant(plainSpace(grammar))},
  });
  const app = makeApply(grammar, startRule);
  for (const site of enumerateMutationSites(grammar, gen.analysis, app)) {
    if (site.builtIn) continue;
    const arb = gen.targetArbitrary(startRule, site, 0);
    if (!arb) continue;
    const candidates = new Set<string>();
    for (const frag of fc.sample(arb, {numRuns: opts.attempts ?? 20, seed: opts.seed ?? 0})) {
      const text = syn ? render(frag).trim() : render(frag);
      if (!examples.has(text)) candidates.add(text);
    }
    const best = [...candidates].sort((a, b) => cost(a) - cost(b)).slice(0, opts.perSite ?? 3);
    for (const s of best) examples.add(s);
  }

  const covering = opts.covering ?? coveringSuite(grammar, {startRule, seed: opts.seed});
  for (const s of covering.rejected) examples.add(s);

  // Whitespace variants (only meaningful when spaces are skipped implicitly).
  if (syn) {
    for (const s of covering.examples) {
      for (let i = s.indexOf(' '); i !== -1; i = s.indexOf(' ', i + 1)) {
        for (const gap of ['\n', '/*\n*/', ''])
          examples.add(s.slice(0, i) + gap + s.slice(i + 1));
      }
    }
  }

  // Word substitutions: once for each (lexical rule, word) pair, in each
  // context (parent rule). Also, line breaks at each token boundary.
  const words = grammarAlphabet(grammar).filter(w => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(w));
  const parse = treeParser(grammar, startRule);
  const done = new Set<string>();
  for (const s of covering.examples) {
    const root = parse(s);
    if (!root) continue;
    const visit = (node: ParseNode, parent: string) => {
      if (node.rule === undefined) return;
      if (!isSyntactic(node.rule) && node.end > node.start) {
        for (const w of words) {
          const key = `${parent} ${node.rule} ${w}`;
          if (done.has(key) || s.slice(node.start, node.end) === w) continue;
          done.add(key);
          examples.add(s.slice(0, node.start) + w + s.slice(node.end));
        }
        if (syn) {
          for (const i of [node.start, node.end])
            examples.add(s.slice(0, i) + '\n' + s.slice(i));
        }
        return; // Don't look inside tokens.
      }
      for (const c of node.children) visit(c, node.rule);
    };
    visit(root, '');
  }

  for (const s of covering.examples) examples.delete(s);
  return [...examples];
}
