import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {assertConformance, assertCorpus, buildCorpus, commandParser} from '../index.ts';
import {json, toAST} from './fixtures/json.ts';

const g = json as any;
const jsonCommand = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures/jsonCommand.ts'
);

function messageOf(f: () => void): string {
  try {
    f();
  } catch (e) {
    return (e as Error).message;
  }
  return '';
}

test('commandParser', () => {
  const command = (...args: string[]) =>
    commandParser(process.execPath, [jsonCommand, ...args]);
  const corpus = buildCorpus(g, {toAST, numRuns: 100, inputs: ['tooe']});
  assertCorpus(corpus, command());
  assertConformance(g, command(), {toAST, numRuns: 3, seed: 1});
  assert.match(
    messageOf(() => assertCorpus(corpus, command('keywordHash'))),
    /accepts an input that the grammar rejects/
  );
});

test('commandParser: a command must exit successfully after its last result', () => {
  const parse = commandParser(process.execPath, [
    '-e',
    'console.log(true); process.exitCode = 1',
  ]);
  assert.throws(() => parse('1'), /exited with status 1/);
});

test('commandParser: crashes, hangs, and protocol errors', () => {
  const inputs = ['1', '[2]', '[null]', '[4]'];
  const corpus = buildCorpus(g, {toAST, numRuns: 0, inputs});
  corpus.entries.length = inputs.length;
  const run = (mode: string, timeout?: number) =>
    messageOf(() =>
      assertCorpus(corpus, commandParser(process.execPath, [jsonCommand, mode], {timeout}))
    );
  // It's blamed on the right input, even though all of the output was lost.
  assert.match(
    run('crash'),
    /fails on 1 of 4 .*\n\nParser threw on "\[null\]".*was killed by SIGKILL/s
  );
  assert.match(
    run('hang', 2000),
    /fails on 1 of 4 .*\n\nParser threw on "\[null\]".*no result after/s
  );
  assert.match(run('truncated'), /wrote only 3 lines of output for 4 inputs/);
  assert.throws(() => assertCorpus(corpus, commandParser('/no/such/parser')), /ENOENT/);
});
