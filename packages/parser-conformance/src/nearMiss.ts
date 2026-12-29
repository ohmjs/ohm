import fc from 'fast-check';

import {preferShrinkingTo} from './combinators.ts';
import {grammarArbitraryWith} from './generator.ts';
import type {GrammarArbitraryOptions} from './generator.ts';
import {kindOf} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';
import {STRESS_LENGTHS} from './examples.ts';

export type Mutation =
  | {op: 'delete'; at: number; len: number}
  | {op: 'insert'; at: number; str: string}
  | {op: 'replace'; at: number; str: string}
  | {op: 'repeat'; at: number; len: number; times: number};

/** All the literal strings appearing in the grammar (terminals and range endpoints). */
export function grammarAlphabet(grammar: GrammarLike): string[] {
  const seen = new Set<string>();
  const visited = new Set<PExpr>();
  const visit = (e: PExpr) => {
    if (visited.has(e)) return;
    visited.add(e);
    switch (kindOf(e)) {
      case 'Terminal':
        if (typeof e.obj === 'string' && e.obj !== '') seen.add(e.obj);
        break;
      case 'Range':
        seen.add(e.from).add(e.to);
        break;
      case 'Alt':
        e.terms.forEach(visit);
        break;
      case 'Seq':
        e.factors.forEach(visit);
        break;
      case 'Apply':
        e.args.forEach(visit);
        break;
      case 'Star':
      case 'Plus':
      case 'Opt':
      case 'Not':
      case 'Lookahead':
      case 'Lex':
        visit(e.expr);
        break;
    }
  };
  for (const name in grammar.rules) visit(grammar.rules[name].body);
  return [...seen].sort();
}

export function applyMutation(s: string, m: Mutation): string {
  // Code points, so that it doesn't create unpaired surrogates.
  const chars = [...s];
  const at = m.at % (chars.length + 1);
  const slice = (from: number, to?: number) => chars.slice(from, to).join('');
  switch (m.op) {
    case 'delete':
      return slice(0, at) + slice(at + m.len);
    case 'insert':
      return slice(0, at) + m.str + slice(at);
    case 'replace':
      return slice(0, at) + m.str + slice(at + 1);
    case 'repeat':
      return slice(0, at) + slice(at, at + m.len).repeat(m.times) + slice(at + m.len);
  }
}

export interface NearMissOptions extends GrammarArbitraryOptions {
  /** Max number of mutations applied to each valid input. Default: 2. */
  maxMutations?: number;
  /** Extra strings to insert, in addition to the grammar's own terminals. */
  extraAlphabet?: string[];
}

/**
 * Generates "near misses": valid inputs with a few small, grammar-aware
 * mutations applied (deleting or repeating characters, or inserting/replacing
 * with terminals from the grammar). Most of the results are invalid, but some
 * may still be valid. Useful for checking that another parser rejects the
 * same inputs that the grammar does.
 */
export function nearMissArbitrary(
  grammar: GrammarLike,
  opts: NearMissOptions = {}
): fc.Arbitrary<string> {
  const alphabet = [...grammarAlphabet(grammar), ...(opts.extraAlphabet ?? [])];
  const str = alphabet.length > 0 ? fc.constantFrom(...alphabet) : fc.string({maxLength: 1});
  const at = fc.nat({max: 10_000});
  const mutation: fc.Arbitrary<Mutation> = fc.oneof(
    fc.record({op: fc.constant('delete' as const), at, len: fc.integer({min: 1, max: 3})}),
    fc.record({op: fc.constant('insert' as const), at, str}),
    fc.record({op: fc.constant('replace' as const), at, str}),
    // E.g. to turn `1e5` into `1111111111111111e5`; see `grammarExamples`.
    fc.record({
      op: fc.constant('repeat' as const),
      at,
      len: fc.integer({min: 1, max: 3}),
      times: fc.constantFrom(2, ...STRESS_LENGTHS),
    })
  );
  return fc
    .tuple(
      grammarArbitraryWith(grammar, opts),
      // At least one mutation, but shrinking tries removing them all: the bug
      // may not have anything to do with the mutation.
      preferShrinkingTo(
        fc.array(mutation, {minLength: 1, maxLength: opts.maxMutations ?? 2}),
        [] as Mutation[]
      )
    )
    .map(([s, ms]) => ms.reduce(applyMutation, s));
}
