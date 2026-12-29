import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {applicationsFinder} from '../src/examples.ts';
import {grammarArbitraryWith} from '../src/generator.ts';
import {nearMissArbitrary} from '../src/nearMiss.ts';
import {arith} from './fixtures/arith.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf-8');

const json = ohm.grammar(read('../../lang-json/json.ohm'));
const csv = ohm.grammar(read('../../../examples/csv/csv.ohm'));
const es5 = ohm.grammars(read('../../../examples/ecmascript/src/es5.ohm')).ES5;

const accepts = (g: any, startRule?: string) => (s: string) =>
  g.match(s, startRule ?? g.defaultStartRule).succeeded();

function rawValidity(g: any, numRuns = 200) {
  const samples = fc.sample(grammarArbitraryWith(g, {validOnly: false}), {numRuns, seed: 1});
  return samples.filter(accepts(g)).length / samples.length;
}

test('generated strings are accepted by the grammar', () => {
  for (const g of [arith, json, csv, ohm.ohmGrammar, es5] as any[]) {
    const ok = accepts(g);
    for (const s of fc.sample(grammarArbitraryWith(g), {numRuns: 50, seed: 42})) {
      assert.ok(ok(s), `${g.name}: ${JSON.stringify(s)}`);
    }
  }
});

test('most raw derivations are valid, even without filtering', () => {
  // Lookaheads aren't satisfied during generation (e.g. `~("\"" | "\\") any` in
  // JSON, `~keyword` in arith), but they rarely matter.
  assert.ok(rawValidity(arith) > 0.95);
  assert.ok(rawValidity(json) > 0.95);
  assert.ok(rawValidity(csv) > 0.95);
  assert.ok(rawValidity(es5) > 0.85);
});

test('case-insensitive terminals and parameterized rules', () => {
  const g = ohm.grammar(`
    G {
      Start = ListOf<Item, ","> caseInsensitive<"end">
      Item = Pair<digit, letter>
      Pair<a, b> = "<" a b ">"
    }
  `);
  const samples = fc.sample(grammarArbitraryWith(g as any), {numRuns: 100, seed: 1});
  const ok = accepts(g);
  assert.ok(samples.every(ok));
  // We should see a variety of casings, and lists of different lengths.
  const endings = new Set(samples.map(s => s.trim().slice(-3)));
  assert.ok(endings.size > 3, [...endings].join());
  assert.ok(samples.some(s => s.includes(',')));
  assert.ok(samples.some(s => !s.includes('<')));
});

test('overrides', () => {
  const samples = fc.sample(
    grammarArbitraryWith(arith as any, {
      overrides: {
        ident: fc.constantFrom('x', 'y'),
        number: fc.constantFrom('1', '2.5'),
        spaces: fc.constant(''),
      },
    }),
    {numRuns: 100, seed: 1}
  );
  for (const s of samples) {
    assert.match(s, /^(?:[xy()+\-*/=]|1|2\.5|let |in )+$/);
  }
});

test('grammars that override `spaces`', () => {
  const samples = (spaces: string) => {
    const g = ohm.grammar(`
      G {
        Start = Item+
        Item = "-" word eol
        word = letter+
        eol = newline | end
        newline = "\\n"
        comment = "#" (~newline any)* newline
        ${spaces}
      }
    `);
    const ans = fc.sample(grammarArbitraryWith(g as any, {boundary: true}), {
      numRuns: 200,
      seed: 1,
    });
    assert.ok(ans.every(accepts(g)));
    return ans;
  };
  assert.ok(samples('spaces := (~newline space)*').some(s => s.includes('- ')));
  assert.ok(samples('spaces := " "*').some(s => s.includes('- ')));
  assert.ok(samples('spaces := (" " | comment)*').some(s => s.includes('#')));
  // No plain spaces: only what the grammar allows.
  assert.ok(samples('spaces := "_"*').some(s => s.includes('-_')));
  assert.ok(samples('spaces := ""').every(s => /^(-\p{L}+\n?)+$/u.test(s)));
});

test('startRule', () => {
  const samples = fc.sample(grammarArbitraryWith(arith as any, {startRule: 'number'}), {
    numRuns: 50,
    seed: 1,
  });
  for (const s of samples) assert.match(s, /^\d+(\.\d+)?$/);
});

test('generation is deterministic for a given seed', () => {
  const a = fc.sample(grammarArbitraryWith(es5 as any), {numRuns: 20, seed: 7});
  const b = fc.sample(grammarArbitraryWith(es5 as any), {numRuns: 20, seed: 7});
  assert.deepEqual(a, b);
});

test('terminates, with bounded size, on highly recursive grammars', () => {
  const g = ohm.grammar(`
    G {
      E = E E -- two
        | "(" E+ ")" -- many
        | "x"
    }
  `);
  for (const extraDepth of [0, 4, 8]) {
    const samples = fc.sample(grammarArbitraryWith(g as any, {extraDepth}), {
      numRuns: 100,
      seed: 1,
    });
    const maxLen = Math.max(...samples.map(s => s.length));
    assert.ok(maxLen < 20_000, `extraDepth ${extraDepth}: max length ${maxLen}`);
    if (extraDepth === 0) assert.ok(samples.every(s => s.trim() === 'x'));
  }
});

test('an error is thrown for rules without a finite derivation', () => {
  const g = ohm.grammar('G { Start = "a" Start }');
  assert.throws(() => grammarArbitraryWith(g as any), /no finite derivation/);
});

test('shrinking: removes spaces, and simplifies to the first alternative', () => {
  const out = fc.check(
    fc.property(grammarArbitraryWith(arith as any), s => !s.includes('*')),
    {seed: 1}
  );
  assert.ok(out.failed);
  assert.equal(out.counterexample![0], '0*0');
});

test('shrinking: hoists nested subtrees', () => {
  // JSON.parse disagrees with the grammar about control characters in strings.
  // The minimal counterexample is a bare string, which can only be reached by
  // replacing the enclosing structure with a nested String node.
  const jsonParseAccepts = (s: string) => {
    try {
      JSON.parse(s);
      return true;
    } catch {
      return false;
    }
  };
  for (const seed of [1, 2, 3, 4, 5]) {
    const out = fc.check(fc.property(grammarArbitraryWith(json as any), jsonParseAccepts), {
      seed,
    });
    assert.ok(out.failed);
    assert.match(out.counterexample![0], /^"[\x00-\x1f]"$/);
  }
});

test('nearMissArbitrary produces mostly-invalid inputs', () => {
  const ok = accepts(arith);
  const samples = fc.sample(nearMissArbitrary(arith as any), {numRuns: 300, seed: 1});
  const invalid = samples.filter(s => !ok(s)).length;
  assert.ok(invalid / samples.length > 0.5, `${invalid} / ${samples.length}`);
  assert.ok(invalid < samples.length);
});

test('every alternative has a fair chance of coming up', () => {
  const rules = (opts: object) => {
    const inputs = fc.sample(grammarArbitraryWith(es5, opts), {numRuns: 300, seed: 1});
    const parse = applicationsFinder(es5 as any, 'Program')!;
    return new Set(inputs.flatMap(s => parse(s)!.map(a => a.rule)));
  };
  const [random, inContext] = [rules({}), rules({inContext: true})];
  assert.ok(inContext.size > random.size * 1.3, `${inContext.size} vs ${random.size}`);
});

test('boundary: generates identifiers that start with keywords, and glued tokens', () => {
  const samples = fc.sample(grammarArbitraryWith(arith as any, {boundary: true}), {
    numRuns: 300,
    seed: 1,
  });
  const ok = (s: string) => arith.match(s).succeeded();
  assert.ok(samples.every(ok));
  assert.ok(
    samples.some(s => /(^|[^\p{L}])(let|in)[\p{L}\d]/u.test(s.replace(/let \S+ =|in /g, '')))
  );
  assert.ok(samples.some(s => /\d[+*/-]\d/.test(s)));
});
