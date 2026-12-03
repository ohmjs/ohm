# Experiment: a hand-written ES5 parser, checked against the Ohm grammar

The question: does this package work as a *reference model* for building a
fast, hand-written parser? We wrote `parser.ts`, a recursive-descent parser for
`examples/ecmascript/src/es5.ohm`, and checked it with the package
(`check.ts`). Then we measured how good the checks are at catching realistic
bugs, by planting them (`mutants.ts`).

```
node experiments/es5-parser/check.ts [numRuns] [numSeeds]
node experiments/es5-parser/mutants.ts [numRuns]
```

`parser.ts` was written against an earlier version of the package, which
compared whole parse trees, so it builds a tree that mirrors the grammar's,
tokens and all. `spans.ts` converts that tree to spans, by finding each token
in the source. It observes every syntactic rule.

## Results

The parser agrees with the grammar on everything we tried:

- the examples (8,374 inputs: 185 that cover every alternative, and the
  boundary inputs);
- 3,000 random conformance runs (valid inputs and near misses);
- all of underscore.js 1.0 (25 KB, 2,269 spans), which it parses in about
  25 ms, vs. about 500 ms for Ohm (v17).

It took one pass to write: nothing in the checks forced a fix. That's less a
sign of a good parser than of a careful transcription of the grammar, and it
raised the real question: *would the checks have caught it if it were wrong?*

## How good are the checks?

`mutants.ts` plants 18 realistic bugs, one at a time, e.g. forgetting that a
multi-line comment containing a line break ends a statement, or that `let` is
reserved in strict mode. How many each check catches, comparing only
acceptance, or also spans:

| Check | Acceptance | Spans |
|---|---|---|
| Examples (8,374 inputs) | 14 | **17** |
| Random inputs (500 runs) | 3 | 5 |
| underscore.js | | 2 |
| **Any of them** | **14** | **17** |

The examples do most of the work. Before the boundary inputs existed (when
the examples only covered every alternative), all of the checks together
caught 7. The bugs that slipped through then fell into two groups:

1. **Being too permissive**, e.g. accepting `"\8"`, `0e+`, `let` as an
   identifier, or a line break before `++`. Catching these needs invalid inputs
   right at the edge of the language, and near misses (random character edits)
   almost never land there.
2. **Rare valid inputs**, e.g. `{get: 1}`, a label followed by a line break, or
   a multi-line comment as a statement separator. Random generation rarely
   produces them, and the covering inputs only use single spaces.

The boundary inputs are built from the covering inputs, with:

- **mutated constraints**: zero repetitions for every `e+`, and `e` in place
  of what follows for every `~e` (grammar-based mutation testing);
- **whitespace variants**: each space replaced by a line break, a comment
  containing a line break, or nothing, and a line break inserted at each token
  boundary;
- **word substitutions**: each word in the grammar (e.g. `get`, `let`)
  substituted for a token of each lexical rule, in each context;
- **rejected derivations**: attempts at alternatives that couldn't be made
  valid (e.g. `for (a in b;;)`).

Spans add three bugs that accept exactly the right inputs: right-associative
commas, swapping the names of `!=` and `!==`, and `return` followed by a line
break being parsed as `return x` (both parses are valid). The one remaining
miss needs `in` on the right of `?:` inside a `for` initializer.

The checks are complementary. On the arithmetic grammar in the tests, the
examples catch the boundary bugs (leading zeros, keyword prefixes, trailing
input) immediately and deterministically, but not the structural ones (wrong
associativity or precedence), which need combinations of operators; random
generation finds those in a few runs.

## Problems found in the package

- **The first version compared whole parse trees** (Ohm's, simplified), and
  they exposed the grammar's helper rules. The parser had to reproduce,
  character for character, the tokens of `sc` (automatic semicolon
  insertion), including any whitespace or comments before the `;`, and of
  `spacesNoNL`; and empty nodes like `EmptyListOf`. The trees also had no
  source positions, and failures on big inputs showed two complete
  S-expressions. That led to spans: the parser reports only the constructs
  it chooses to, with positions, and a failure lists the spans that differ.
  The tree builder also had two bugs that spans can't have (the contents of
  lookaheads were included, and empty nodes could be out of order).
- **fast-check counts `examples` toward `numRuns`**, and drops the rest. So
  passing the 8,374 examples to `fc.assert` would have checked only the first
  100, and no random inputs. `assertConformance` runs them separately.
- **Failing examples don't shrink**, since they don't come from a derivation.
  They're mostly short, but some are 100+ characters (see `mutants.ts`'s
  output). Shrinking by re-parsing would fix this.
- **A latent bug in targeted generation**: generating extra elements of a
  repetition that didn't fit the depth budget (only triggered by mutation
  targets so far). Fixed.

## What helped

- The examples as a deterministic first gate: most planted bugs fail on the
  examples, without depending on a random seed.
- Shrinking: failures from random runs come out as a handful of tokens.
- Spans: comparing structure, not just accept/reject, catches precedence and
  associativity bugs that accept the right inputs.
