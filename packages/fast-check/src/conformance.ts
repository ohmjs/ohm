import fc from 'fast-check';

import {boundarySuite, coveringSuite} from './coveringSuite.ts';
import {grammarArbitraryWith} from './generator.ts';
import type {GrammarArbitraryOptions} from './generator.ts';
import {nearMissArbitrary} from './nearMiss.ts';
import {isSyntactic} from './pexprs.ts';
import type {GrammarLike} from './pexprs.ts';
import {referenceSpans} from './spans.ts';
import type {Span} from './spans.ts';

export interface ConformanceOptions {
  /** The rule to check. Defaults to the grammar's default start rule. */
  startRule?: string;
  /**
   * Labels (rule names, or case names like `AddExp_plus`) whose spans must
   * agree with the grammar's (see `referenceSpans`). Spans with other labels
   * are ignored. With none (the default), only acceptance is checked.
   */
  observe?: string[];
}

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
 * input, `parse` must return null if and only if the grammar rejects it.
 * With `observe`, it must return its spans when it accepts an input, and they
 * must be the same as the grammar's for the observed labels (as a multiset).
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
  parse: (input: string) => unknown,
  opts: ConformanceOptions = {}
): fc.IPropertyWithHooks<[string]> {
  const startRule = opts.startRule ?? grammar.defaultStartRule;
  const observe = new Set(opts.observe ?? []);
  for (const label of observe) checkLabel(grammar, label);
  const reference = referenceSpans(grammar, {startRule});

  return fc.property(conformanceInputs(grammar, {startRule}), input => {
    const expected = reference(input);
    const accepts = expected !== null;
    let actual: unknown;
    try {
      actual = parse(input);
    } catch (e) {
      const which = accepts ? 'accepts' : 'rejects';
      throw new Error(`Parser threw on ${show(input)} (the grammar ${which} it): ${e}`, {
        cause: e,
      });
    }
    if (actual === undefined) {
      throw new Error(
        `Parser returned undefined on ${show(input)}. Return null to reject an input.`
      );
    }
    if ((actual !== null) !== accepts) {
      throw new Error(
        accepts
          ? `Parser rejects an input that the grammar accepts: ${show(input)}`
          : `Parser accepts an input that the grammar rejects: ${show(input)}`
      );
    }
    if (!accepts || observe.size === 0) return;
    const diff = diffSpans(
      expected.filter(s => observe.has(s[0])),
      toSpans(actual).filter(s => observe.has(s[0]))
    );
    if (diff.missing.length + diff.extra.length > 0) {
      const lines = [
        ...diff.missing.map(s => `  missing  ${formatSpan(s, input)}`),
        ...diff.extra.map(s => `  extra    ${formatSpan(s, input)}`),
      ];
      throw new Error(
        `Parser disagrees with the grammar on ${show(input)}\n${lines.join('\n')}`
      );
    }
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
 *   assertConformance(grammar, input => myParser(input), {observe: ['AddExp_plus']});
 * });
 * ```
 */
export function assertConformance(
  grammar: GrammarLike,
  parse: (input: string) => unknown,
  opts: ConformanceOptions & fc.Parameters<[string]> = {}
): void {
  const {startRule, observe, ...params} = opts;
  const prop = conformanceProperty(grammar, parse, {startRule, observe});
  // Examples count toward fast-check's `numRuns`, so run them separately.
  const examples: [string][] = [
    ...(params.examples ?? []),
    ...conformanceExamples(grammar, startRule).map(s => [s] as [string]),
  ];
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

function checkLabel(grammar: GrammarLike, label: string) {
  if (!grammar.rules[label]) {
    throw new Error(`Can't observe '${label}': grammar ${grammar.name} has no such rule`);
  }
  if (!isSyntactic(label)) {
    throw new Error(
      `Can't observe '${label}': it's a lexical rule, and tokens don't have spans`
    );
  }
}

function toSpans(result: unknown): Span[] {
  const spans = Array.isArray(result) ? result : null;
  const ok = (s: unknown) =>
    Array.isArray(s) &&
    typeof s[0] === 'string' &&
    Number.isInteger(s[1]) &&
    Number.isInteger(s[2]);
  if (!spans || !spans.every(ok)) {
    throw new Error(
      'With `observe`, the parser must return an array of spans ([label, start, end]), ' +
        `but returned ${String(JSON.stringify(result)).slice(0, 100)}`
    );
  }
  return spans;
}

const keyOf = (s: Span) => `${s[0]} ${s[1]} ${s[2]}`;

function diffSpans(expected: Span[], actual: Span[]) {
  const counts = new Map<string, number>();
  for (const s of actual) counts.set(keyOf(s), (counts.get(keyOf(s)) ?? 0) + 1);
  const missing: Span[] = [];
  for (const s of expected) {
    const n = counts.get(keyOf(s)) ?? 0;
    if (n > 0) counts.set(keyOf(s), n - 1);
    else missing.push(s);
  }
  const extra = actual.filter(s => {
    const n = counts.get(keyOf(s)) ?? 0;
    if (n > 0) counts.set(keyOf(s), n - 1);
    return n > 0;
  });
  const byPos = (a: Span, b: Span) => a[1] - b[1] || b[2] - a[2];
  return {missing: missing.sort(byPos), extra: extra.sort(byPos)};
}

// Like JSON.stringify, but also escapes invisible characters.
function show(s: string): string {
  return JSON.stringify(s).replace(
    /[^\x20-\x7e]/gu,
    c => `\\u{${c.codePointAt(0)!.toString(16)}}`
  );
}

function formatSpan([label, start, end]: Span, input: string): string {
  let text = input.slice(start, end);
  if (text.length > 40) text = `${text.slice(0, 18)}...${text.slice(-18)}`;
  return `${label}  ${start}-${end}  ${show(text)}`;
}
