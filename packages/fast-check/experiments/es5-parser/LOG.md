# Experiment: a hand-written ES5 parser, checked against the Ohm grammar

The question: does this package work as a *reference model* for building a
fast, hand-written parser? We wrote `parser.ts`, a recursive-descent parser for
`examples/ecmascript/src/es5.ohm` that produces the package's canonical trees,
and checked it with the package (`check.ts`). Then we measured how good the
checks are at catching realistic bugs, by planting them (`mutants.ts`).

```
node experiments/es5-parser/check.ts [numRuns] [numSeeds]
node experiments/es5-parser/mutants.ts [numRuns]
```

## Results

The parser agrees with the grammar on everything we tried:

- the covering suite (185 inputs) and the boundary suite (~8,200 inputs);
- 21,000 random conformance runs (valid inputs and near misses);
- all of underscore.js 1.0 (25 KB), which it parses in about 15 ms, vs. about
  700 ms for Ohm (v17);
- 3,000 corpus mutations of underscore's statements.

It took one pass to write: nothing in the checks forced a fix. That's less a
sign of a good parser than of a careful transcription of the grammar, and it
raised the real question: *would the checks have caught it if it were wrong?*

## How good are the checks?

`mutants.ts` plants 18 realistic bugs, one at a time, e.g. forgetting that a
multi-line comment containing a line break ends a statement, or that `let` is
reserved in strict mode. Which checks catch each one:

| Check | Before | After |
|---|---|---|
| Covering suite | 5 | 5 |
| Random conformance (500 runs) | 5 | 5 |
| Corpus mutation (500 runs) | 3 | 3 |
| underscore.js | 2 | 2 |
| Boundary suite | (didn't exist) | **17** |
| **Any of them** | **7** | **17** |

The ones that slipped through at first fell into two groups:

1. **Being too permissive**, e.g. accepting `"\8"`, `0e+`, `let` as an
   identifier, or a line break before `++`. Catching these needs invalid inputs
   right at the edge of the language, and near misses (random character edits)
   almost never land there.
2. **Rare valid inputs**, e.g. `{get: 1}`, a label followed by a line break, or
   a multi-line comment as a statement separator. Random generation rarely
   produces them, and the covering suite only uses single spaces.

That's what `boundarySuite` is for. It's built from the covering suite, with:

- **mutated constraints**: zero repetitions for every `e+`, and `e` in place
  of what follows for every `~e` (grammar-based mutation testing);
- **whitespace variants**: each space replaced by a line break, a comment
  containing a line break, or nothing, and a line break inserted at each token
  boundary;
- **word substitutions**: each word in the grammar (e.g. `get`, `let`)
  substituted for a token of each lexical rule, in each context;
- **rejected derivations**: the covering suite's attempts at alternatives it
  couldn't make valid (e.g. `for (a in b;;)`).

The one remaining miss needs `in` on the right of `?:` inside a `for`
initializer.

The checks are complementary. On the arithmetic grammar in the tests, the two
suites catch the boundary bugs (leading zeros, keyword prefixes, trailing
input) immediately and deterministically, but not the structural ones (wrong
associativity or precedence), which need combinations of operators; random
generation finds those in a few runs.

## Problems found in the package

- **`referenceParser` included the contents of lookaheads.** For
  `Program = &(Directive*) SourceElement*`, the tree for `"use strict"; x`
  had the directive twice. Fixed: anything inside `&e` is omitted.
- **Empty nodes could be out of order.** In `[1,,2]`, the elision came after
  both commas. Fixed: ties in source position are broken by end position.
- **A latent bug in targeted generation**: generating extra elements of a
  repetition that didn't fit the depth budget (only triggered by mutation
  targets so far). Fixed.
- **Canonical trees expose the grammar's helper rules.** The parser has to
  reproduce, character for character, the tokens of `sc` (automatic semicolon
  insertion), including any whitespace or comments before the `;`, and of
  `spacesNoNL`; and empty tokens like `withIn` and `EmptyListOf`. That's
  doable (see `parser.ts`), but it couples the parser to how the grammar
  happens to be written. A way to omit chosen rules from the tree, or to use
  your own semantics to build it, would help.
- **Canonical trees have no source positions**, so they can't be used to cut
  a file into pieces (we used acorn to find statements for the corpus).
- **Failures on big inputs are hard to read**: the error shows two complete
  S-expressions. Pointing at the first difference would help.

## What helped

- The covering suite as a fast, deterministic first gate: a planted typo in
  an operator name fails immediately with a 20-character input.
- Shrinking: failures from random runs and corpus mutations come out as a
  handful of tokens.
- The trees themselves: comparing structure, not just accept/reject, catches
  precedence and associativity bugs that accept the right inputs.
