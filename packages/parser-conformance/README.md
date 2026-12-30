# @ohm-js/parser-conformance (private prototype)

Use an [Ohm](https://ohmjs.org) grammar to test another parser for the same
language. This package generates inputs from the grammar and checks that both
parsers accept and reject the same inputs. You can also use Ohm semantics to
check that they produce the same AST.

Generation requires Ohm v17 (`ohm-js-legacy` in this repository). Random testing
uses [fast-check](https://fast-check.dev).

## Getting started

```ts
import * as ohm from 'ohm-js-legacy';
import {assertConformance} from '@ohm-js/parser-conformance';

const g = ohm.grammar(source);

test('my parser agrees with the grammar', () => {
  assertConformance(g, myParser);
});
```

By default, `assertConformance` checks only whether the parser accepts or
rejects each input. Return `true` or a parse result to accept and `null` to
reject. Returning `false` or `undefined` fails this check.

Exceptions count as failures, even on invalid input. If your parser throws on
invalid input, wrap it so that it returns `null` for syntax errors. Let other
exceptions propagate:

```ts
const parse = input => {
  try {
    return acorn.parse(input, {ecmaVersion: 5});
  } catch (e) {
    if (e instanceof SyntaxError) return null;
    throw e;
  }
};
```

## Comparing ASTs

Two parsers can accept `1 + 2 * 3` and disagree about which operation comes
first. To catch errors like this, define an Ohm operation that produces the
expected AST:

```ts
const semantics = g.createSemantics().addOperation('toAST', {/* ... */});

assertConformance(g, myParser, {
  toAST: match => semantics(match).toAST(),
});
```

If the parser disagrees with the grammar, the error shows the input and the
first differences:

```
Parser disagrees with the grammar on "[1, \"2\"]"
  at elements[1].type: expected "String", got "Number"
```

See [the arithmetic parser tests](test/reference-model.test.ts) for a complete
example with deliberately introduced bugs.

You choose the shape of the AST. To support parsers written in other languages,
it must be representable as JSON. The top-level value can't be `null`, which
means rejection. Nested `null` values are fine.

- Object properties can appear in any order. An `undefined` property counts as
  missing. A property with the value `null` counts as present.
- For literals, consider keeping the source text, e.g.
  `{"type":"Number","raw":"1e400"}`. This avoids values that can't round-trip
  through JSON, such as `Infinity`, `-0`, and `RegExp` objects.
- To compare just the constructs you care about, have both sides return a list
  of objects like `{type, start, end}`.
- Ohm counts source offsets in UTF-16 code units. If your parser counts UTF-8
  bytes, set `offsetUnit: 'utf8'`. This converts every integer property named
  `start` or `end` in the **expected** AST. Array elements aren't converted.

### Example: JavaScript and ESTree

A standard AST lets you check the reference itself against an independent
parser. For example, [the ES5 semantics](examples/es5-estree.ts) produce
[ESTree](https://github.com/estree/estree) nodes with source offsets:

```ts
import {es5, toESTree} from './examples/es5-estree.ts';

assertConformance(es5, myParser, {toAST: toESTree});
```

To compare the reference with [Acorn](https://github.com/acornjs/acorn),
run this from `packages/parser-conformance`:

```sh
node --stack-size=2048 examples/es5-vs-acorn.ts 1 3000
```

This runs 3,000 random inputs with seed 1. The larger stack lets Ohm parse
deeply nested examples. The script also checks generated examples,
hand-written cases, and Underscore.js. See
[the experiment notes](EXPERIMENTS.md#does-acorn-agree-with-the-es5-reference)
for how it handles differences between the parsers.

[`examples/es5-estree-v18.ts`](examples/es5-estree-v18.ts) is the same ESTree
operation ported to the v18 CST and operation API. The migration test compares
it with the v17 reference on the same corpus.

## Testing parsers written in other languages

`commandParser` wraps a separate program for use with `assertConformance`
or `assertCorpus`:

```ts
assertConformance(g, commandParser('./my-parser', ['--json']), {
  toAST: match => semantics(match).toAST(),
  offsetUnit: 'utf8',
});
```

Read one JSON string per line from stdin. For each input, write one line of
JSON to stdout: `null` for rejection, `true` for acceptance, or the AST when
comparing trees. End each line with a newline and exit with status 0 at EOF.

The program gets up to 1,000 inputs per batch. If it crashes or times out,
the wrapper retries inputs one at a time, starting with the last input that
got a result. A parser can crash while cleaning up after writing that result.
Flushing each line reduces retries if the program loses buffered output.

The check compares results even if the command exits unsuccessfully. It reports
the exit alongside any disagreements. If the failure doesn't recur on a single
input, the report identifies it as a batch failure.

## Saving and reusing a corpus

You can generate inputs and expected results once, then reuse them without
running Ohm:

```ts
const corpus = buildCorpus(g, {
  toAST: match => semantics(match).toAST(),
  offsetUnit: 'utf8',
  numRuns: 5000,
});
fs.writeFileSync('corpus.jsonl', formatCorpus(corpus));
```

In a separate test:

```ts
const corpus = parseCorpus(fs.readFileSync('corpus.jsonl', 'utf8'));
assertCorpus(corpus, commandParser('./my-parser'));
```

You can also read the file directly in another language. The first line is a
header. Each remaining line is `[input, expected]`:

```jsonl
{"format":"ohm-conformance-corpus","version":1,"comparison":"ast","offsetUnit":"utf8"}
["1",{"type":"Number","start":0,"end":1,"raw":"1"}]
["[1",null]
```

For `"comparison":"acceptance"`, the expected result is `true` or `null`.
Corpora omit inputs with unpaired surrogates.

With a fixed seed, corpus generation is mostly reproducible. The deepest
examples can vary with the available call stack. Run `assertConformance`
with fresh seeds as well to test combinations outside the saved corpus.

## API

`assertConformance`, `conformanceProperty`, and `buildCorpus` share these options:

- `startRule`: the rule to test. Defaults to the grammar's start rule.
- `toAST`: a function that converts a successful Ohm match to the expected AST.
  Omit it to check acceptance only.
- `offsetUnit`: the unit for source offsets, `'utf16'` (default) or `'utf8'`.

### `assertConformance(grammar, parse, options?)`

Checks your `examples` (an array of `[input]` tuples), then the generated
examples, then random inputs. Throws on the first disagreement. Accepts
fast-check parameters such as `seed` and `numRuns` (default 100). Set
`numRuns: 0` to check only examples.

### `conformanceProperty(grammar, parse, options?)`

Returns a fast-check property for random inputs only. Pass it to `fc.assert`
or use it with `@fast-check/vitest`.

### `buildCorpus(grammar, options?)`

Returns a corpus with duplicate inputs removed. Add your own `inputs` (an array
of strings), such as real programs or previous failures. Random generation
defaults to `numRuns: 1000` and `seed: 0`.

`formatCorpus(corpus)` and `parseCorpus(text)` convert between a corpus and
JSON Lines.

### `assertCorpus(corpus, parse, options?)`

Checks every input and reports the shortest example of each kind of failure.
`maxFailures` limits the number of kinds shown (default 10).

### `commandParser(command, args?, options?)`

Returns a parser that runs an external program. `timeout` limits each batch
in milliseconds (default 10,000).

### `grammarArbitrary(grammar, options?)`

Returns an `fc.Arbitrary<string>` that generates valid inputs. The only option
is `startRule`.

## How input generation works

**Examples.** The generator looks for a short input in which Ohm actually
applies the rule of interest. For example, in JavaScript, `{ }` on its own
is a block. To exercise the object literal rule, the generator can use
`( { } )`. If a context doesn't work, it tries moving an enclosing rule to
another context.

It then varies one thing at a time: an alternative, a repetition count, a
keyword, or the whitespace between tokens. It also tries to violate constraints
such as `e+` and `~e`, and tests long runs, deep nesting, escape sequences,
and non-ASCII characters. Ohm decides which inputs are valid. The examples
and contexts are cached per grammar and start rule.

**Random inputs.** The generator maps choices, repetitions, and sequences to
fast-check's `oneof`, `array`, and `tuple`. It computes the minimum depth
needed for each rule and chooses alternatives that fit the remaining depth
budget. A rule that simply forwards to another rule, such as `AddExp = MulExp`,
doesn't use up a level.

To reach rarely used rules, the generator sometimes picks an alternative
directly and puts it in a short context. It also tries adjacent tokens (`a+1`)
and identifiers that resemble keywords (`in2`). Ohm checks each candidate
because lookahead, ordered choice, and greedy repetition can make it invalid.
For conformance checks, the generator also mutates some valid inputs to test
rejection.

**Shrinking.** When a random input fails, fast-check tries simpler derivations.
It can remove repeated elements, drop whitespace, or replace a subtree with
a compatible descendant. For example, a bug in string parsing might first
appear inside a nested array and shrink to a single quoted string.

See [Experiments](EXPERIMENTS.md) for the ES5 results and references.

## Limitations

- Grammar-based generation requires Ohm v17. `assertCorpus` needs no grammar.
- Coverage is approximate. The generator can miss alternatives in lexical
  contexts and limits how many ranges, token variants, and offsets it tries.
- Random generation samples large character classes and favors ASCII. Test
  Unicode classification separately if it matters to your parser.
- If lookahead rules exclude most candidates, generation can fail after
  200 attempts to produce a valid input.
- Fixed examples don't shrink. The generated examples run shortest first.
- A parser that hangs in the same process will hang the test. Use
  `commandParser` to enforce a timeout.
