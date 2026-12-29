import test from 'ava';
import fs from 'fs';
import {dirname, join} from 'path';
import requireFromString from 'require-from-string';
import {fileURLToPath, pathToFileURL} from 'url';

import generateBundlesCommand from './index.js';

const generateBundles = generateBundlesCommand.action;

const __dirname = dirname(fileURLToPath(import.meta.url));
const baseOpts = {cwd: `${__dirname}/testdata`, dryRun: true};

test('basic', t => {
  let plan = generateBundles(['**/*.ohm'], baseOpts);
  t.deepEqual(Object.keys(plan.filesToWrite), [
    'arithmetic.ohm-bundle.js',
    'e/f/g.ohm-bundle.js',
  ]);

  plan = generateBundles(['**/*.ohm'], {...baseOpts, withTypes: true});
  t.deepEqual(Object.keys(plan.filesToWrite), [
    'arithmetic.ohm-bundle.js',
    'arithmetic.ohm-bundle.d.ts',
    'e/f/g.ohm-bundle.js',
    'e/f/g.ohm-bundle.d.ts',
  ]);

  const gDecl = plan.filesToWrite['e/f/g.ohm-bundle.d.ts'];

  // Check that the declaration looks vaguely correct.
  t.true(gDecl.includes('export interface GGrammar'));
  t.true(gDecl.includes('export interface GSemantics'));

  plan = generateBundles(['*.ohm'], {...baseOpts, withTypes: true});
  t.deepEqual(Object.keys(plan.filesToWrite), [
    'arithmetic.ohm-bundle.js',
    'arithmetic.ohm-bundle.d.ts',
  ]);

  const arithmeticDecl = plan.filesToWrite['arithmetic.ohm-bundle.d.ts'];

  t.true(arithmeticDecl.includes('export interface ArithmeticGrammar'));
  t.true(arithmeticDecl.includes('export interface ArithmeticSemantics'));
  t.true(arithmeticDecl.includes('PriExp?'));
});

test('arithmetic grammar with no types', t => {
  const {filesToWrite} = generateBundles(['arithmetic.ohm'], baseOpts);
  t.deepEqual(Object.keys(filesToWrite), ['arithmetic.ohm-bundle.js']);
  t.snapshot(filesToWrite['arithmetic.ohm-bundle.js']);

  const g = requireFromString(filesToWrite['arithmetic.ohm-bundle.js']);
  t.true(g.match('1+2').succeeded());
});

test('arithmetic grammar with types', t => {
  const {filesToWrite} = generateBundles(['arithmetic.ohm'], {...baseOpts, withTypes: true});
  t.deepEqual(Object.keys(filesToWrite), [
    'arithmetic.ohm-bundle.js',
    'arithmetic.ohm-bundle.d.ts',
  ]);
  t.snapshot(filesToWrite['arithmetic.ohm-bundle.d.ts']);
});

test('multiple grammars', t => {
  const {filesToWrite} = generateBundles(['e/f/g.ohm'], baseOpts);
  t.deepEqual(Object.keys(filesToWrite), ['e/f/g.ohm-bundle.js']);

  const ns = requireFromString(filesToWrite['e/f/g.ohm-bundle.js']);
  t.true(ns.G.match('G').succeeded());
  t.true(ns.G2.match('G2').succeeded());
});

for (const [pattern, selectGrammar, input] of [
  ['arithmetic.ohm', grammar => grammar, '1+2'],
  ['e/f/g.ohm', grammars => grammars.G2, 'G2'],
]) {
  test(`CommonJS bundle preserves a caller's result binding: ${pattern}`, t => {
    const {filesToWrite} = generateBundles([pattern], baseOpts);
    const source = `const result = 'caller';\n${filesToWrite[`${pattern}-bundle.js`]}\n` +
      "if (result !== 'caller') throw new Error('caller binding changed');";
    const grammar = selectGrammar(requireFromString(source));

    t.true(grammar.match(input).succeeded());
    t.false(grammar.match('not in the grammar').succeeded());
  });

  test(`ES module bundle preserves a caller's result binding: ${pattern}`, async t => {
    const {filesToWrite} = generateBundles([pattern], {...baseOpts, esm: true});
    const directory = fs.mkdtempSync(join(__dirname, 'generated-'));
    const filename = join(directory, 'bundle.mjs');
    fs.writeFileSync(filename,
      `const result = 'caller';\n${filesToWrite[`${pattern}-bundle.js`]}\n` +
      'export const callerResult = result;');

    try {
      const module = await import(pathToFileURL(filename).href);
      const grammar = selectGrammar(module.default);

      t.is(module.callerResult, 'caller');
      t.true(grammar.match(input).succeeded());
      t.false(grammar.match('not in the grammar').succeeded());
    } finally {
      fs.rmSync(directory, {recursive: true, force: true});
    }
  });
}
