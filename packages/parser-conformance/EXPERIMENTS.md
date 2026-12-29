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

[`examples/es5-estree.ts`](examples/es5-estree.ts) defines Ohm semantics that produce
an ESTree AST. [`examples/es5-vs-acorn.ts`](examples/es5-vs-acorn.ts) compares them
with Acorn, to find mistakes in the reference itself. Both produced the same AST for
every input that both accept, including files from 168 npm packages.

They disagree about whether to accept some inputs, which the comparison skips:

- Early errors, like `return` outside a function, which we don't expect the grammar to
  catch.
- Acorn accepts `08` and `"\8"`, like JavaScript engines do, but ES5 doesn't.
- `for (var a = 1 in b);` is valid in ES5, but Acorn rejects it.
- The grammar accepts a regular expression on a new line after an expression, where
  JavaScript would treat its first `/` as division. E.g. `a`, then `/)/`.
- The grammar accepts an identifier character right after a number, as in `3in a`.
- The grammar accepts letters outside the BMP in identifiers, which ES5 doesn't.
  A few other differences come from the version of Unicode.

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
