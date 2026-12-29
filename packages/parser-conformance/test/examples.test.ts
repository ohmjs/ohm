import assert from 'node:assert/strict';
import test from 'node:test';

import * as ohm from 'ohm-js-legacy';

import {assertConformance} from '../index.ts';
import {applicationsFinder, grammarExamples} from '../src/examples.ts';
import {arith} from './fixtures/arith.ts';
import {fastJson, JSON_BUGS} from './fixtures/fastJson.ts';
import type {JsonBug} from './fixtures/fastJson.ts';
import {json, toAST} from './fixtures/json.ts';

/** The alternatives with a name (`-- name`) in the grammar's own syntactic rules. */
const alternatives = (g: any) => Object.keys(g.rules).filter(r => /^[A-Z].*_/.test(r));

test('grammarExamples: covers named alternatives in the arithmetic and JSON grammars', () => {
  for (const g of [arith, json] as any[]) {
    const examples = grammarExamples(g);
    const parse = applicationsFinder(g, g.defaultStartRule)!;
    const covered = new Set(examples.flatMap(s => parse(s) ?? []).map(a => a.rule));
    assert.deepEqual(
      alternatives(g).filter(r => !covered.has(r)),
      []
    );
  }
});

test('grammarExamples: tries alternatives in different syntactic contexts', () => {
  const g = ohm.grammar(`
    G {
      Start = Stmt+
      Stmt = Block | "x" sc -- simple
      Block = "{" Stmt* "}"
      sc = ";" | &"}"
    }
  `);
  const examples = grammarExamples(g as any);
  assert.ok(examples.includes('x ;') || examples.includes('x;'), JSON.stringify(examples));
  assert.ok(
    examples.some(s => /^{ ?x ?}$/.test(s) && g.match(s).succeeded()),
    JSON.stringify(examples)
  );
});

test('grammarExamples: finds a context where each rule is really used', () => {
  // Like in JavaScript: `{ }` is a block, unless it's e.g. in parentheses. And the
  // first place where `Exp` appears is an unusual one.
  const g = ohm.grammar(`
    G {
      Start = Block | Long | Exp
      Long = "assign" Exp "to" Exp
      Block = "{" "}"
      Exp = "(" Exp ")" -- paren
          | Object
          | "x"
      Object = "{" ListOf<Pair, ","> "}"
      Pair = "a" ":" Exp
    }
  `);
  const examples = grammarExamples(g as any);
  const valid = examples.filter(s => g.match(s).succeeded());
  assert.ok(valid.includes('( { a : x , a : x } )') || valid.includes('{ a : x , a : x }'));
  // Contexts are short.
  assert.ok(valid.includes('( x )'));
  // `{ }` as an object.
  const parse = applicationsFinder(g as any, 'Start')!;
  assert.ok(
    valid.some(s => parse(s)!.some(a => a.rule === 'Object' && a.end - a.start === 3))
  );
});

test('grammarExamples: zero repetitions, violated lookaheads, and line breaks', () => {
  const g = ohm.grammar(`
    G {
      Start = Item*
      Item = number | name
      number = digit+ ("e" digit+)?
      name = ~"if" letter+
    }
  `);
  const inputs = grammarExamples(g as any);
  assert.ok(
    inputs.some(s => /^\d+e$/.test(s)),
    'an exponent with no digits'
  );
  assert.ok(inputs.includes('if'), 'the excluded word');
  assert.ok(
    inputs.some(s => s.includes('\n')),
    'a line break'
  );
});

test('grammarExamples: grammars that override `spaces`', () => {
  for (const spaces of ['(~"\\n" space)*', '" "*', '"_"*', '""']) {
    const g = ohm.grammar(`G { Start = ("a" | "b") "c"+  spaces := ${spaces} }`);
    const valid = grammarExamples(g as any).filter(s => g.match(s).succeeded());
    for (const c of ['a', 'b'])
      assert.ok(
        valid.some(s => s.startsWith(c)),
        `${spaces}: ${c}`
      );
  }
});

test('grammarExamples: stress inputs', () => {
  const inputs = grammarExamples(json as any);
  const has = (re: RegExp) =>
    assert.ok(
      inputs.some(s => re.test(s)),
      String(re)
    );
  has(/"a{64}"/); // Lengths.
  for (let n = 0; n < 16; n++) has(new RegExp(`"a{${n}}\\\\n"`)); // Offsets.
  // The maximum depth depends on how much stack Ohm has during the first walk.
  has(/^(\[ ?){33}/);
  has(/"\u20AC"/); // Wide characters.
  has(/^trux$/);
  has(/\\u\w*g/);
  has(/^ {64}\d$/);
  const valid = inputs.filter(s => json.match(s).succeeded());
  assert.ok(valid.length > inputs.length * 0.8, `${valid.length} of ${inputs.length}`);
});

test('grammarExamples: leaves out inputs that are too deep for Ohm, with a margin', () => {
  // Control the stack limit so we can test the deepest cases on any runtime.
  const withLimit = (limit: number) => {
    const tooDeep = new RegExp(`^(?:\\[ ?){${limit + 1}}`);
    const g: any = Object.create(json, {
      createSemantics: {value: undefined}, // It wouldn't work with our `match`.
      match: {
        value: (s: string, startRule: string) => {
          if (tooDeep.test(s)) throw new RangeError('Maximum call stack size exceeded');
          if (/^(?:\[ ?){33}/.test(s)) {
            return {succeeded: () => true};
          }
          return json.match(s, startRule);
        },
      },
    });
    return grammarExamples(g);
  };
  assert.ok(withLimit(400).some(s => /^(\[ ?){129}/.test(s)));
  const inputs = withLimit(149);
  assert.ok(inputs.some(s => /^(\[ ?){33}/.test(s)));
  assert.ok(!inputs.some(s => /^(\[ ?){65}/.test(s)));
});

test('assertConformance: the examples alone catch bugs in optimisations', () => {
  const passes = (bug: JsonBug) => {
    try {
      assertConformance(json as any, s => fastJson(s, bug), {toAST, numRuns: 0});
      return true;
    } catch {
      return false;
    }
  };
  const missed = JSON_BUGS.filter(passes);
  // This one needs a string whose contents look like a number.
  assert.deepEqual(missed, ['internedNumbers']);
  assert.throws(() =>
    assertConformance(json as any, s => fastJson(s, 'internedNumbers'), {
      toAST,
      seed: 1,
      numRuns: 3000,
    })
  );
});
