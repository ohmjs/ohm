import fc from 'fast-check';

import {checkBatch} from './command.ts';
import type {Parser} from './command.ts';
import {checkInput} from './compare.ts';
import {WIDE_CHARS, grammarExamples} from './examples.ts';
import {grammarArbitrary} from './generator.ts';
import {nearMissArbitrary} from './nearMiss.ts';
import type {GrammarLike} from './pexprs.ts';
import {makeReference} from './reference.ts';
import type {Reference, ReferenceOptions} from './reference.ts';

export type ConformanceOptions = ReferenceOptions & fc.Parameters<[string]>;

/** Mix valid inputs with small mutations of them. */
export function conformanceInputs(
  grammar: GrammarLike,
  opts: {startRule?: string} = {}
): fc.Arbitrary<string> {
  const valid = grammarArbitrary(grammar, opts);
  return fc.oneof(valid, nearMissArbitrary(grammar, valid, WIDE_CHARS));
}

export function conformanceExamples(grammar: GrammarLike, startRule?: string): string[] {
  return grammarExamples(grammar, {startRule});
}

// Unpaired surrogates can't be represented in UTF-8.
function canCheck(reference: Reference, input: string): boolean {
  return reference.offsetUnit !== 'utf8' || !/\p{Surrogate}/u.test(input);
}

function check(reference: Reference, parse: Parser) {
  return (input: string) => {
    if (!canCheck(reference, input)) return;
    const failure = checkInput(input, reference.run(input), parse, reference.comparison);
    if (failure) throw new Error(failure.message);
  };
}

/** A fast-check property for random inputs only. */
export function conformanceProperty(
  grammar: GrammarLike,
  parse: Parser,
  opts: ReferenceOptions = {}
): fc.IPropertyWithHooks<[string]> {
  const reference = makeReference(grammar, opts);
  const checkOne = check(reference, parse);
  return fc.property(conformanceInputs(grammar, opts), input => {
    if (!parse.batch) return checkOne(input);
    if (!canCheck(reference, input)) return;
    checkBatch(parse, [input], run => check(reference, run)(input));
  });
}

/** Check examples first, then use fast-check to generate and shrink random inputs. */
export function assertConformance(
  grammar: GrammarLike,
  parse: Parser,
  opts: ConformanceOptions = {}
): void {
  const {startRule, toAST, offsetUnit, examples = [], ...params} = opts;
  const reference = makeReference(grammar, {startRule, toAST, offsetUnit});
  const inputs = [...examples.map(([s]) => s), ...conformanceExamples(grammar, startRule)];
  const random = params.numRuns === 0 ? undefined : conformanceInputs(grammar, {startRule});

  let batch = inputs;
  if (parse.batch && random) {
    // Share process startup across examples and random inputs. Replay the
    // sample with the same seed; checkBatch runs shrinks individually.
    params.seed ??= Math.floor(Math.random() * 2 ** 31);
    const sample = fc.sample(fc.tuple(random), params).map(([s]) => s);
    batch = [...inputs, ...sample];
  }

  if (parse.batch && offsetUnit === 'utf8') batch = batch.filter(s => canCheck(reference, s));

  // fast-check counts examples toward numRuns. Keep the two budgets independent.
  checkBatch(parse, batch, run => {
    const checkOne = check(reference, run);
    for (const input of inputs) checkOne(input);
    if (random)
      fc.assert(fc.property(random, checkOne), {includeErrorInReport: true, ...params});
  });
}
