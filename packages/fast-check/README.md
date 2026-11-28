# @ohm-js/fast-check (prototype)

Generate random inputs from an [Ohm](https://ohmjs.org) grammar, as
[fast-check](https://fast-check.dev) arbitraries.

The goal is to make an Ohm grammar usable as an **executable specification**:
the reference model that another implementation of the language (e.g., a fast,
hand-written parser) is tested against.

```ts
import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';
import {grammarArbitrary, nearMissArbitrary} from '@ohm-js/fast-check';

const g = ohm.grammar(source);

// Valid inputs, plus "near misses" (small mutations, mostly invalid).
const inputs = fc.oneof(grammarArbitrary(g), nearMissArbitrary(g));

fc.assert(
  fc.property(inputs, input => {
    // Both reject, or both produce the same AST.
    assert.deepEqual(fastParse(input), referenceParse(input));
  })
);
```

See `test/reference-model.test.ts` for a complete example, where planted bugs in
a hand-written parser shrink to counterexamples like `0-0+0` and `00`.

## API

### `grammarArbitrary(grammar, options?)`

Returns an `fc.Arbitrary<string>` of strings in the grammar's language.

Options:

- `startRule`: defaults to the grammar's default start rule.
- `extraDepth` (default 8): how much structural nesting to allow beyond the
  minimum needed to derive the start rule.
- `maxIterations` (default 4): max repetitions for `*` and `+`.
- `overrides`: `{ruleName: fc.Arbitrary<string>}`. Use custom arbitraries for
  specific rules, e.g. a small pool of identifiers. Overriding `spaces`
  controls what goes between tokens in syntactic rules.
- `validOnly` (default `true`): check each string against the grammar and
  discard non-matches. Can also be a custom predicate, or `false`.
- `depthSize`: passed to fast-check, controls how quickly generation biases
  toward simple alternatives as it goes deeper.

### `nearMissArbitrary(grammar, options?)`

Valid inputs with 1–2 grammar-aware mutations: deleting characters, or
inserting or replacing characters using the grammar's own terminals.

## How it works

**Generation.** Each parsing expression maps directly to a fast-check
combinator: alternation to `fc.oneof`, repetition to `fc.array`, sequences to
`fc.tuple`, and so on. In syntactic rules, whitespace is inserted before each
token, as Ohm would skip it.

**Termination and size.** A fixpoint analysis computes the minimum derivation
height of every rule application. Generation runs with a depth budget and only
picks alternatives that fit in the remaining budget, so it always terminates.
_Unit productions_ (an alternative that is a single rule application, like
`AddExp = MulExp`, including `-- case` alternatives) don't use up the budget.
Long precedence chains like ES5's therefore don't eat the budget before
reaching interesting structure. Alternatives are ordered simplest-first, and
fast-check's depth bias steers toward them as nesting grows.

**Lookahead.** For `~e rest` and `&e rest` inside a sequence, the text
generated for `rest` is filtered with a small PEG interpreter that checks
whether `e` matches a prefix. That handles idioms like `~"\"" any` and
`~keyword ident`. Anything it can't resolve is left to the final validity
check.

**Shrinking.** Values are derivation trees, not flat strings, so shrinking works
at the level of the grammar:

- Alternatives shrink toward the first (simplest) alternative.
- Repetitions shrink by dropping elements.
- Inter-token whitespace shrinks to `""` (generation never produces `""`,
  because it would often glue tokens together).
- **Hoisting**: a node can be replaced by a descendant that could appear in
  its place, either an application of the same rule or one reachable through
  unit productions (`Value ⇒ String`). This removes whole layers of nesting in
  one step. For example, `{"":{},"\n":{}}` shrinks to `"\n"`, even though the
  first element of `"{" Pair ("," Pair)* "}"` can't be removed.

Every shrink candidate goes through the same validity check, so shrinking only
produces valid inputs.

## Known limitations

- **Lookahead past the end of a sequence** (e.g. `keyword = "if" ~identPart`,
  or ES5's `&"}"` for automatic semicolon insertion) can't be checked locally.
  The validity filter discards the bad cases (roughly 5% of raw ES5 derivations).
- **PEG-specific mismatches** between a derivation and what the parser does
  (ordered choice, greedy repetition) are also left to the filter.
- Works with v17 grammars (`ohm-js-legacy`). v18 grammars from
  `@ohm-js/compiler/compat` have the same `rules` structure and should work,
  but haven't been tested yet.
- No coverage guidance: generation doesn't try to exercise every rule or
  alternative.
