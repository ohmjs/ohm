# Parser conformance experiments

## Which checks find bugs?

We introduced 18 bugs, one at a time, into a hand-written ES5 parser and
compared it with [the ES5 grammar](../../examples/ecmascript/src/es5.ohm).
The table counts bugs detected. Each random run used 500 inputs. The ranges
show the lowest and highest counts across seeds 1 through 5.

| Inputs | Acceptance only | Acceptance + node types and positions |
| --- | ---: | ---: |
| Generated examples (about 9,770) | 14 | 17 |
| Random inputs | 4–7 | 7–10 |
| Random inputs without context sampling, boundary bias, or subtree hoisting | 2–4 | 3–6 |

The examples caught more bugs in this experiment, but there were also many
more examples than random inputs. The results don't measure bugs found per
input or per second. Comparing structure caught errors that leave acceptance
unchanged, such as parsing the comma operator as right-associative.

The simpler generator started at the grammar's start rule and kept the same
depth budget, validity checks, and random mutations. We increased Node's
stack size to 2 MB for that run after Ohm exceeded the default stack.
The number of deep examples varies with the available stack.

## Does subtree hoisting help?

We also disabled only subtree hoisting. Both versions found the same 12 bugs
across the five seeds when comparing structure. For each bug, we compared the
shrunk inputs from the first seed that found it. Hoisting shortened two
counterexamples from 33 to 16 and from 42 to 30 UTF-16 code units. The other
ten had the same lengths.

The [original parser and mutation runner](https://github.com/ohmjs/ohm/tree/a467cc8816a3c5a40230c7ee443d1669b2be7062/packages/fast-check/experiments/es5-parser)
predate this package's API. For these comparisons we adapted the runner to
sample `conformanceInputs` and compare the sorted lists of node types and
source spans from the original experiment. The runner is outside this package.

## Did sharing the grammar analysis change the inputs?

We compared `fc.sample(conformanceInputs(grammar), {seed, numRuns: 3000})`
before (`ef3850c`) and after the refactor. The samples matched exactly,
including order and duplicates, for ES5 and ES5Lax (seeds 1 and 2) and JSON
(seeds 1, 2, and 3). That's 21,000 random inputs in total.

On Node 25.6.1 with a 2 MB stack, building the arbitrary and generating 3,000
ES5 inputs took 3.62 and 3.68 seconds before, and 3.14 and 3.02 seconds after.
We reused the grammar for the second seed and reversed the order of the two
versions. These timings exclude running the parser under test.

## Does Acorn agree with the ES5 reference?

[The ES5 reference](examples/es5-estree.ts) uses `ES5Lax`, which applies the
reserved word rules for non-strict code. [The comparison script](examples/es5-vs-acorn.ts)
parses each input with Acorn in ES5 script mode. When both parsers accept an
input, it compares the trees, including source offsets and literal text.
It removes Acorn's `sourceType` and boolean `expression` fields and converts
regular expression values and non-finite numbers to `null` for JSON.

Run `node --stack-size=2048 examples/es5-vs-acorn.ts [seed] [numRuns]` from this package.
The defaults are seed 0 and 1,000 random inputs. The script reports matching
trees, inputs both parsers reject, and skipped disagreements separately.

With Node 25.6.1 and Acorn 8.15.0, four runs of 3,000 random inputs each
gave the following results. Each run also included the generated examples,
the hand-written cases, and Underscore.js. The deepest examples can vary
with the available stack.

| Seed | Matching ASTs | Both rejected | Skipped disagreements |
| --- | ---: | ---: | ---: |
| 1 | 7,187 | 4,236 | 775 |
| 2 | 7,221 | 4,212 | 776 |
| 3 | 7,254 | 4,176 | 734 |
| 4 | 7,256 | 4,163 | 774 |

### Which disagreements does the script skip?

Only disagreements about acceptance can be skipped. The script uses Acorn's
error messages and patterns in the input to recognize these cases:

- Acorn checks early errors such as `return` outside a function. It also checks
  regular expression syntax and flags.
- Acorn accepts `08`, `"\8"`, and `"\68"` in non-strict code. The grammar
  rejects them. Acorn reads `"\68"` as the escape `\6` followed by `8`.
- ES5 allows `for (var a = 1 in b);`, but Acorn rejects it.
- The grammar can insert a semicolon before a slash that JavaScript treats as
  division. For example, it accepts `a` followed by `/)/` on the next line.
- The grammar accepts an identifier immediately after a number, as in `3in a`.
- The grammar accepts some letters outside the Basic Multilingual Plane in
  identifiers. The parsers also use different Unicode tables.

These checks are approximate. Other differences still fail the comparison.
For example, `ES5Lax` doesn't enforce strict mode after `"use strict"`.
Acorn 8.15.0 and the reference also round `0x200000000000011` differently.
The reference uses JavaScript's `Number` conversion for hexadecimal literals.

## Other checks

An earlier comparison of the ES5 grammar with Acorn, excluding early errors,
revealed the grammar bugs fixed in [#626](https://github.com/ohmjs/ohm/pull/626).
The original cross-language experiment checked a Go JSON parser against
2,955 inputs using `commandParser` and UTF-8 byte offsets.

## Background

The example generator draws on two ideas:

- Trying alternatives in different contexts: Ralf Lämmel, “Grammar Testing”
  (FASE, 2001).
- Generating inputs that violate grammar constraints: Offutt, Ammann, and Liu,
  “Mutation Testing Implements Grammar-Based Testing” (2006).
