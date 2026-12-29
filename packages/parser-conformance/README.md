# @ohm-js/parser-conformance (prototype)

Use an [Ohm](https://ohmjs.org) grammar as an **executable specification**:
the reference model that another implementation of the language, such as a
fast, hand-written parser, is tested against. Built on
[fast-check](https://fast-check.dev).

```ts
import * as ohm from 'ohm-js-legacy';
import {assertConformance} from '@ohm-js/parser-conformance';

const g = ohm.grammar(source);

test('my parser accepts exactly the language of the grammar', () => {
  // `myParser` returns null for invalid inputs.
  assertConformance(g, input => myParser(input));
});
```

That checks acceptance: `myParser` must reject exactly the inputs the grammar
rejects. To also check what it produces, define the AST with an ordinary Ohm
operation. The grammar and its semantics are then the _reference
implementation_, and `myParser` must produce the same AST:

```ts
const semantics = g.createSemantics().addOperation('toAST', {/* ... */});

assertConformance(g, input => myParser(input), {
  toAST: match => semantics(match).toAST(),
});
```

When it fails, you get a small counterexample, and what's different:

```
Parser disagrees with the grammar on "[1, \"2\"]"
  at elements[1].type: expected "String", got "Number"
```

The parser can be written [in any language](#parsers-in-other-languages). To
check it without running Ohm every time, save a [corpus](#corpora).

See `test/reference-model.test.ts` for a complete example, with planted bugs
in a hand-written parser.

## ASTs

The AST can have any shape, but it must be a JSON value, so that it means the
same thing in every language. Anything that JSON can't represent (`-0`, a
`RegExp`, a `Map`, etc.) is an error. For literals, the source text is usually
the best choice: `{"type": "Number", "raw": "1e400"}`.

- Properties can be in any order. In JavaScript, a property that's undefined is
  the same as a missing one, but null isn't.
- The AST itself can't be null, since that means the input is rejected.
- For positions, use integer properties called `start` and `end`. In Ohm (and
  JavaScript), they count UTF-16 code units. If your parser works with bytes, use
  `offsetUnit: 'utf8'`, which converts the reference's positions to byte offsets.

## Parsers in other languages

`commandParser` wraps a parser that's a separate program, for use with
`assertConformance` and `assertCorpus`:

```ts
assertConformance(g, commandParser('./my-parser', ['--json']), {
  toAST,
  offsetUnit: 'utf8',
});
```

The program must read inputs from stdin, one per line, each encoded as a JSON
string. For each one, it must write its AST as JSON, on a single line; or null to
reject the input. If it crashes, or takes longer than the `timeout` option (default
10 seconds, for up to 1000 inputs), that's a failure of the input responsible.

Flush the output after each line, if you can. Otherwise, the results that were in a
buffer are lost in a crash, and those inputs have to be tried again one by one.

## Corpora

Ohm is a lot slower than the parsers you'd check against it, so you can do its part
ahead of time, and save the results:

```ts
const corpus = buildCorpus(g, {toAST, offsetUnit: 'utf8', numRuns: 5000});
fs.writeFileSync('corpus.jsonl', formatCorpus(corpus));
```

Then, checking a parser doesn't involve Ohm:

```ts
const corpus = parseCorpus(fs.readFileSync('corpus.jsonl', 'utf-8'));
assertCorpus(corpus, commandParser('./my-parser'));
```

`assertCorpus` checks every input, and reports the shortest one for each kind of
failure, rather than stopping at the first. For ES5, building a corpus of about
10,000 inputs takes 30 seconds or so, and checking it takes less than one.

The file is easy to use directly from another language's own tests, too. Each line
is JSON. The first one describes the rest:

```
{"format":"ohm-conformance-corpus","version":1,"comparison":"ast","offsetUnit":"utf8"}
["1",{"type":"Number","start":0,"end":1,"raw":"1"}]
["[1",null]
```

Building a corpus is deterministic, except that a few of the most deeply nested inputs
may come and go, depending on how much of the stack Ohm needs. A parser can still be wrong in ways that a fixed set of inputs doesn't
show (especially if it was written to pass them), so also run `assertConformance`,
with a different seed each time (the default).

## Spans

If you don't want to define an AST, you can compare **spans** instead. Have the
parser return them, and list the labels to compare:

```ts
assertConformance(g, input => mySpans(myParser(input)), {
  observe: ['AddExp_plus', 'AddExp_minus', 'MulExp_times'],
});
```

```
Parser disagrees with the grammar on "a-b-c"
  missing  AddExp_minus  0-3  "a-b"
  extra    AddExp_minus  2-5  "b-c"
```

Spans are a weaker check than an AST, because they don't say anything about tokens:
`x+1` and `1+x` have the same ones.

See `test/reference-model.test.ts` for a complete example, with planted bugs in a
hand-written parser.

A span is `[label, start, end]`: a syntactic construct, and the part of the
input it covers. The label is a rule name, or a case name like `AddExp_plus`
for an inline `-- plus` alternative. Spans are what the parser and the grammar
must agree on, so they're independent of how either one represents its tree.

The grammar produces a span for every application of a syntactic rule
(uppercase), except:

- **pass-throughs**: an application whose only child is another one, like
  `AddExp = MulExp`. So `AddExp_plus` only appears where there's a `+`.
- anything **inside a token** (an application of a lexical rule), or **inside
  a lookahead**.

A span runs from its first token to its last one, not counting tokens that are
only whitespace (as defined by the grammar's `spaces` rule). E.g. in
JavaScript, the line break that ends a statement isn't part of it, but a `;`
is. This matches what most parsers record, including ESTree parsers like acorn.

Only the observed labels are compared, as multisets: the parser can represent
anything else however it likes, and doesn't need nodes for the grammar's
helper rules. To check the parser against ESTree, map node types to labels in
a walk over the AST, e.g. a `BinaryExpression` with operator `-` to
`AddExp_minus`. (An n-ary node like `SequenceExpression` becomes nested spans,
since the grammar nests it.)

## API

### `assertConformance(grammar, parse, options?)`

Checks `parse` against the grammar, and throws on the first disagreement. On
every input, `parse` must return null if and only if the grammar rejects it.
With `toAST` or `observe`, it must also return the same AST or spans as the
reference when it accepts an input.

It checks two kinds of input:

1. **Examples**: a deterministic set (computed once per grammar, and cached).
   Short inputs that vary one place in the grammar at a time:
   - every alternative of a rule, everywhere that it's used
   - inputs at the boundary of the language: zero repetitions of each `e+`, the
     excluded word of each `~e`, line breaks and comments between tokens, and
     keywords in place of identifiers
   - stress inputs, aimed at mistakes in optimised parsers: long runs, escapes at
     every offset in a string, deep nesting, wide characters, and near misses of
     keywords
2. **Random inputs**: valid inputs (see `grammarArbitrary`), and near misses
   (valid inputs with a few small mutations, which are mostly invalid).

The examples are the more effective of the two at finding bugs; random inputs
find the ones that need combinations, like operator precedence.

Options:

- `startRule`: defaults to the grammar's default start rule.
- `toAST`: turns a match into the AST that the parser must produce (see
  [ASTs](#asts)).
- `offsetUnit`: what positions count, `'utf16'` (the default) or `'utf8'`.
- `observe`: the labels whose spans to compare (default: none). An unknown
  label, or a lexical rule, is an error.
- Any of fast-check's parameters, e.g. `numRuns` (the number of random inputs;
  default 100) or `seed`.

Throwing from `parse`, or returning false or undefined, counts as a failure;
return null to reject an input.

### `conformanceProperty(grammar, parse, options?)`

The same check as a fast-check property, with random inputs only. For use with
your own fast-check setup (`fc.assert`, `@fast-check/vitest`, etc.).

### `buildCorpus(grammar, options?)`

Returns a [corpus](#corpora) with the inputs that `assertConformance` would use, and
the expected results. Takes `startRule`, `toAST`, `offsetUnit`, and `observe`, as
above, and:

- `numRuns`: the number of random inputs, in addition to the examples (default
  1000).
- `seed`: for the random inputs (default 0).
- `inputs`: your own inputs to add, e.g. real programs, or earlier failures.

`formatCorpus(corpus)` and `parseCorpus(text)` convert it to and from JSON Lines.

### `assertCorpus(corpus, parse, options?)`

Checks `parse` against every input in a corpus. The error shows up to `maxFailures`
(default 10) kinds of failure.

### `commandParser(command, args?, options?)`

Returns a `parse` function that runs a separate program (see
[above](#parsers-in-other-languages)). The only option is `timeout`, in
milliseconds.

### `referenceSpans(grammar, options?)`

Returns `(input) => Span[] | null`: the grammar's spans for an input, or null
if it doesn't match. Useful to see what the grammar expects while writing a
parser, or an adapter from its AST to spans.

```ts
referenceSpans(arith)('1 - 2 - 3');
// [['AddExp_minus', 0, 9], ['AddExp_minus', 0, 5]]
```

### `grammarArbitrary(grammar, options?)`

An `fc.Arbitrary<string>` of valid inputs, for testing anything that consumes
the language. Generation is **coverage-guided**: half the inputs are each
built to exercise one specific alternative, picked uniformly from all of the
alternatives reachable from the start rule. It's also biased toward
**boundary cases**: it sometimes glues tokens together (`a+1`), and generates
tokens that start with an excluded word (`letter`, `in2`) or are a prefix of
one (`le`).

Inputs shrink using the grammar (see below), so counterexamples come out as a
handful of tokens.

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
reaching interesting structure.

**Targeted generation.** For each target (an alternative of a choice), a
second fixpoint analysis computes the min height of a derivation _that
includes the target_. Generation then follows a feasible path to the target,
choosing randomly among the options that can reach it.

**Lookahead.** Lookaheads (`~e`, `&e`) don't consume input, so generation
ignores them and leaves them to a final validity check. For typical grammars,
more than 90% of raw derivations are valid.

**Shrinking.** Values are derivation trees, not flat strings, so shrinking
works at the level of the grammar: alternatives shrink toward the first
(simplest) one, repetitions drop elements, whitespace shrinks to `""`, and a
node can be replaced by a descendant that could appear in its place (e.g.
`{"":{},"\n":{}}` shrinks to `"\n"`). Every shrink candidate goes through the
validity check.

**Examples.** These don't use the random generator. A single walk over the grammar
keeps track of a short context for each place in it: what goes before and after, to
make a complete input. Then it varies what's in that place. It uses the shortest
context where a rule is really used: in JavaScript, `{ }` on its own is a block, so for
an object literal, it uses `( { } )`.

Trying every alternative of a rule in each place it's used is _context-dependent branch
coverage_ (Lämmel, "Grammar testing", FASE 2001), and violating the constraints in
the grammar is a form of grammar-based mutation testing (Offutt, Ammann & Liu,
2006). There are about 9,770 examples for ES5, which take about 8 seconds to generate.

## Case studies

**A hand-written ES5 parser**, checked against
`examples/ecmascript/src/es5.ohm` (observing every syntactic rule), with 18
realistic bugs planted one at a time to measure how good the checks are:

| Check                    | Acceptance only | With spans |
| ------------------------ | --------------- | ---------- |
| Examples (9,769 inputs)  | 14              | 17         |
| Random inputs (500 runs) | 3–6             | 5–9        |

(The random inputs were tried with five seeds.) The examples do most of the work.
Spans add the bugs that accept exactly the right inputs, like right-associative
commas.

**The ES5 grammar vs. acorn**: checking that they accept and reject the same
inputs, apart from early errors (which a context-free grammar isn't expected to
catch), found the bugs fixed in ohmjs/ohm#626.

## Known limitations

- It only works with Ohm v17 (`ohm-js-legacy` in this repo, `ohm-js` on npm). With a
  v18 grammar, everything that takes a grammar fails, including `grammarArbitrary`.
  `assertCorpus` doesn't need a grammar, so it can check a corpus built with v17.
- PEG-specific behavior that generation ignores (lookahead, ordered choice,
  greedy repetition) is left to the validity check. It discards about 7% of
  raw ES5 derivations, and about half for Ohm's own grammar.
- Random generation only uses the characters the grammar mentions (and a few
  others), so it won't find bugs in big character classes, like Unicode
  letters. Check those exhaustively.
