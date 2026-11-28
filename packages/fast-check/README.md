# @ohm-js/fast-check (prototype)

Generate random inputs from an [Ohm](https://ohmjs.org) grammar, as
[fast-check](https://fast-check.dev) arbitraries.

The goal is to make an Ohm grammar usable as an **executable specification**:
the reference model that another implementation of the language (e.g., a fast,
hand-written parser) is tested against.

```ts
import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';
import {conformanceProperty} from '@ohm-js/fast-check';

const g = ohm.grammar(source);

// `myParser` must return the grammar's canonical tree for every input that
// the grammar accepts, and `null` for every input that it rejects.
fc.assert(conformanceProperty(g, input => myParser(input)));
```

When it fails, you get a minimal counterexample and both trees:

```
Parser disagrees with the grammar on "-0*0"
  expected: (MulExp_times (PriExp_neg (number "0")) (number "0"))
  actual:   (PriExp_neg (MulExp_times (number "0") (number "0")))
```

See `test/reference-model.test.ts` for a complete example, with planted bugs in
a hand-written parser.

## API

### `conformanceProperty(grammar, parse, options?)`

A fast-check property that checks `parse` against the grammar on a mix of:

- valid inputs, coverage-guided and boundary-biased (see below), and
- near misses: valid inputs with a few mutations, which are mostly invalid.

`parse` must return the canonical tree (see `referenceParser`), or `null` if
the input is invalid. It takes the options of `grammarArbitrary`,
`nearMissArbitrary` and `referenceParser`, plus `nearMisses: false` to
generate only valid inputs.

### `referenceParser(grammar, options?)`

Returns `(input) => Tree | null`, which parses with the grammar and returns a
**canonical tree**. This format is the contract between the grammar and
another parser:

- A node is `[ruleName, ...children]`, e.g. `["AddExp_plus", left, right]`.
- A token (a lexical rule applied from a syntactic rule) is `[ruleName, text]`.
- Unit productions are transparent: `Exp = AddExp` gives no `Exp` node.
- Anything fully determined by the grammar is omitted: punctuation, and
  constant tokens like `let = "let" ~alnum`. A terminal is kept only where it
  carries information: inside a choice (`("+" | "-")`), or in a repetition
  that has no nonterminal to imply its count (`"-"*`).
- `ListOf<elem, sep>` gives `["ListOf", ...elems]`.

Options: `inline` (rules to replace with their children, e.g. a parenthesized
expression), `keep` (rules to always keep), `tokens` (syntactic rules to treat
as tokens), `terminals` (`true`, `false`, or `'auto'`).

### `grammarArbitrary(grammar, options?)`

Returns an `fc.Arbitrary<string>` of strings in the grammar's language.

- `startRule`: defaults to the grammar's default start rule.
- `extraDepth` (default 8): how much structural nesting to allow beyond the
  minimum needed to derive the start rule.
- `maxIterations` (default 4): max repetitions for `*` and `+`.
- `overrides`: `{ruleName: fc.Arbitrary<string>}`. Use custom arbitraries for
  specific rules, e.g. a small pool of identifiers. Overriding `spaces`
  controls what goes between tokens in syntactic rules.
- `validOnly` (default `true`): check each string against the grammar and
  discard non-matches. Can also be a custom predicate, or `false`.
- `targeted` (default `false`): coverage-guided generation. Half the inputs
  are each built to exercise one specific alternative, picked uniformly from
  all alternatives reachable from the start rule.
- `boundary` (default `false`): boundary-biased generation. Sometimes glues
  tokens together with no whitespace (`a+1`). For lexical rules with negative
  lookahead (`ident = ~keyword ...`), it also generates tokens that start
  with an excluded word (`letter`, `in2`) or are a prefix of one (`le`).
- `coverage`: a `Coverage` object to record which alternatives were exercised.
- `depthSize`: passed to fast-check, controls how quickly generation biases
  toward simple alternatives as it goes deeper.

### `nearMissArbitrary(grammar, options?)`

Valid inputs with 1–2 grammar-aware mutations: deleting characters, or
inserting or replacing characters using the grammar's own terminals
(`extraAlphabet` adds more).

### `Coverage`

```ts
const coverage = new Coverage();
fc.assert(fc.property(grammarArbitrary(g, {targeted: true, coverage}), ...));
console.log(coverage.format());
// Covered 363/364 alternatives (99.7%)
//   not covered: RelationalExpression<noIn> → RelationalExpression_inExp
```

An alternative that's never covered, even with targeted generation, is often
**dead**: PEG ordered choice means it can never match (e.g. `"a" | "ab"`).
Built-in rules are excluded by default (`summary({includeBuiltIns: true})`).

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

**Targeted generation.** For each target (an alternative of a choice), a
second fixpoint analysis computes the min height of a derivation *that includes
the target*. Generation then follows a feasible path to the target, choosing
randomly among the options that can reach it, and generates everything off
that path normally.

**Lookahead.** For `~e rest` and `&e rest` inside a sequence, the text
generated for `rest` is filtered with a small PEG interpreter that checks
whether `e` matches a prefix. That handles idioms like `~"\"" any` and
`~keyword ident`. Anything it can't resolve is left to the final validity
check.

**Shrinking.** Values are derivation trees, not flat strings, so shrinking works
at the level of the grammar:

- Alternatives shrink toward the first (simplest) alternative.
- Repetitions shrink by dropping elements.
- Inter-token whitespace shrinks to `""`.
- **Hoisting**: a node can be replaced by a descendant that could appear in
  its place, either an application of the same rule or one reachable through
  unit productions (`Value ⇒ String`). This removes whole layers of nesting in
  one step. For example, `{"":{},"\n":{}}` shrinks to `"\n"`, even though the
  first element of `"{" Pair ("," Pair)* "}"` can't be removed.
- Near misses can shrink away their mutations entirely.

Every shrink candidate goes through the same validity check, so shrinking only
produces valid inputs.

## Case study: the ES5 grammar

`scripts/es5-vs-acorn.ts` fuzzes `examples/ecmascript/src/es5.ohm` against
acorn (in ES5 mode). It ignores early errors, which a context-free grammar
isn't expected to catch. `scripts/es5-charclasses.ts` checks the grammar's
character classes exhaustively, over every BMP code point. Random generation
can't find characters *missing* from a class, because it only generates
characters the grammar mentions.

## Known limitations

- **Lookahead past the end of a sequence** (e.g. `keyword = "if" ~identPart`,
  or ES5's `&"}"` for automatic semicolon insertion) can't be checked locally.
  The validity filter discards the bad cases (roughly 5% of raw ES5 derivations).
- **PEG-specific mismatches** between a derivation and what the parser does
  (ordered choice, greedy repetition) are also left to the filter.
- `referenceParser` needs a v17 grammar (`ohm-js-legacy`). Generation should
  also work with v18 grammars from `@ohm-js/compiler/compat`, since they have
  the same `rules` structure, but that's untested.
- Coverage is measured on generated derivations (what the generator intended),
  which occasionally differs from how the grammar actually parses the input.
