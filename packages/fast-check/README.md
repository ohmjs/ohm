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
  expected: (MulExp_times (PriExp_neg "-" (number "0")) "*" (number "0"))
  actual:   (PriExp_neg "-" (MulExp_times (number "0") "*" (number "0")))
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
another parser. It's Ohm's parse tree, simplified in three ways:

- A token (an application of a lexical rule) is `[ruleName, text]`.
- Unit productions are omitted: `Exp = AddExp` gives no `Exp` node.
- Iterations (`*`, `+`, `?`) are flattened into their parent.

So a node is `[ruleName, ...children]`, with children (nodes, tokens and
terminals) in source order. For example, `1 + x` gives
`["AddExp_plus", ["number", "1"], "+", ["ident", "x"]]`.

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
  discard non-matches.
- `targeted` (default `false`): coverage-guided generation. Half the inputs
  are each built to exercise one specific alternative, picked uniformly from
  all alternatives reachable from the start rule.
- `boundary` (default `false`): boundary-biased generation. Sometimes glues
  tokens together with no whitespace (`a+1`). For lexical rules with negative
  lookahead (`ident = ~keyword ...`), it also generates tokens that start
  with an excluded word (`letter`, `in2`) or are a prefix of one (`le`).
- `coverage`: a `Coverage` object to record which alternatives were exercised.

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

### `coveringSuite(grammar, options?)`

Returns `{examples, uncovered}`: a small, deterministic set of short, valid
inputs that together exercise every alternative reachable from the start
rule, in the spirit of Purdom's sentence generator (Purdom, "A sentence
generator for testing parsers", BIT 1972). `uncovered` lists the alternatives
it couldn't produce a valid input for, which are often dead.

It handles the deepest alternatives first, since their derivations cover
many others along the way. For each alternative not yet covered, it generates
derivations that include it, as shallow as possible, and keeps the shortest
valid one. Useful as a regression corpus, or as examples of the language:

| Grammar | Examples | Total size |
|---|---|---|
| arith (tests) | 7 | 48 chars |
| JSON | 24 | 99 chars |
| Ohm's own grammar | 12 | 730 chars |
| ES5 | 185 | 4.5 KB |

Minimal derivations naturally hit edge cases like empty repetitions: on the ES5
grammar from before ohmjs/ohm#626, the suite alone finds the exponent bug
(`0e+` was accepted).

### `boundarySuite(grammar, options?)`

Returns short inputs right at the boundary of the language, where
hand-written parsers tend to go wrong. Most are invalid; the valid ones are
unusual. It's built from the covering suite, with:

- **mutated constraints**: zero repetitions for every `e+`, and `e` in place
  of what follows for every `~e` (grammar-based mutation testing, e.g.
  Offutt, Ammann & Liu 2006);
- **whitespace variants**: a space replaced by a line break, a comment with
  a line break, or nothing; and line breaks at token boundaries;
- **word substitutions**: each word in the grammar (e.g. a keyword)
  substituted for a token of each lexical rule, in each context;
- **rejected derivations** for alternatives the covering suite couldn't make
  valid.

In an experiment with a hand-written ES5 parser (`experiments/es5-parser`),
the boundary suite (about 8,200 inputs) caught 17 of 18 planted bugs; all the
other checks together caught 7. See `experiments/es5-parser/LOG.md`.

### `corpusMutationArbitrary(grammar, corpus, options?)`

Generates inputs by mutating a corpus of existing valid inputs, in the style
of LangFuzz (Holler et al., "Fuzzing with Code Fragments", USENIX Security
2012). It parses each input, then replaces a few subtrees with fragments of
the same rule, taken from elsewhere in the corpus or freshly generated.

Since the results have no derivation tree, they shrink by re-parsing. A
failing input is parsed, and the shrinker tries smaller inputs derived from
its parse tree:

- replacing a node with a descendant that can take its place;
- replacing a node with the shortest known fragment of the same rule;
- deleting an element of a repetition;
- collapsing whitespace.

This is in the spirit of Perses (Sun et al., ICSE 2018) and Hierarchical Delta
Debugging (Misherghi & Su, ICSE 2006). In the tests, corpus inputs of 25-80
characters shrink to counterexamples like `1 - 1 - 1` and `-4 * y`.

Use many small inputs rather than a few big ones: every check parses the whole
input. For ES5, the statements of underscore.js (450 inputs, about 100 chars
each) work far better than the whole 25 KB file.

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

**Lookahead.** Lookaheads (`~e`, `&e`) don't consume input, so generation
ignores them and leaves them to the final validity check. That's rarely an
issue in practice: for typical grammars, more than 90% of raw derivations are
valid (100% for most small grammars).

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
isn't expected to catch. It found the bugs fixed in ohmjs/ohm#626. (Some of
those were missing characters in the grammar's Unicode character classes,
which random generation can't find, since it only generates characters the
grammar mentions. Those were found by an exhaustive check over every code point.)

## Known limitations

- **Lookahead and other PEG-specific mismatches** between a derivation and
  what the parser does (ordered choice, greedy repetition) are left to the
  validity filter. It discards about 7% of raw ES5 derivations, and about half
  for Ohm's own grammar (comments are the main culprit).
- `referenceParser` needs a v17 grammar (`ohm-js-legacy`). Generation should
  also work with v18 grammars from `@ohm-js/compiler/compat`, since they have
  the same `rules` structure, but that's untested.
- Coverage is measured on generated derivations (what the generator intended),
  which occasionally differs from how the grammar actually parses the input.
