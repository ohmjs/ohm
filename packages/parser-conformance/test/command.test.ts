import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import fc from 'fast-check';
import * as ohm from 'ohm-js-legacy';

import {
  assertConformance,
  assertCorpus,
  buildCorpus,
  commandParser,
  conformanceProperty,
} from '../index.ts';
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

test('commandParser: checks each occurrence of a repeated input', () => {
  const grammar = ohm.grammar('G { s = "1" }');
  const corpus = buildCorpus(grammar, {numRuns: 0});
  corpus.entries.push(...corpus.entries);
  for (const results of [
    [null, true],
    [true, null],
  ]) {
    const parse = commandParser(process.execPath, [
      '-e',
      results.map(value => `console.log(${value})`).join(';'),
    ]);
    assert.throws(() => assertCorpus(corpus, parse), /fails on 1 of 2 inputs/);
    assert.throws(
      () => assertConformance(grammar, parse, {examples: [['1']], numRuns: 0}),
      /Parser rejects an input that the grammar accepts: "1"/
    );
  }
});

test('commandParser: a command must exit successfully after its last result', () => {
  const parse = commandParser(process.execPath, [
    '-e',
    'console.log(true); process.exitCode = 1',
  ]);
  assert.throws(() => parse('1'), /exited with status 1/);
});

function checkCommand(inputs: string[], mode: string, timeout?: number) {
  const corpus = buildCorpus(g, {toAST, numRuns: 0, inputs});
  corpus.entries.length = inputs.length;
  return messageOf(() =>
    assertCorpus(corpus, commandParser(process.execPath, [jsonCommand, mode], {timeout}))
  );
}

test('commandParser: crashes after the last result', () => {
  const message = checkCommand(['1', '[null]'], 'crashAfter');
  assert.match(message, /"\[null\]"/);
  assert.match(message, /SIGKILL/);
});

test('commandParser: crashes after an intermediate result', () => {
  const inputs = ['1', '[null]', '[2]'];
  const corpus = buildCorpus(g, {toAST, numRuns: 0, inputs});
  corpus.entries.length = inputs.length;
  corpus.entries[2].expected = null;
  const parse = commandParser(process.execPath, [jsonCommand, 'crashAfter']);
  const message = messageOf(() => assertCorpus(corpus, parse));
  assert.match(message, /"\[null\]"/);
  assert.match(message, /SIGKILL/);
  assert.match(message, /Parser accepts an input that the grammar rejects: "\[2\]"/);
});

test('commandParser: preserves wrong results alongside exit errors', () => {
  for (const inputs of [['[1]'], ['[1]', '2']]) {
    const message = checkCommand(inputs, 'wrongExit');
    assert.match(message, /Parser rejects an input that the grammar accepts: "\[1\]"/);
    assert.match(message, /exited with status 1/);
  }
  const command = commandParser(process.execPath, [jsonCommand, 'wrongExit']);
  const message = messageOf(() =>
    assertConformance(g, command, {toAST, examples: [['[1]']], numRuns: 0})
  );
  assert.match(message, /Parser rejects an input that the grammar accepts: "\[1\]"/);
  assert.match(message, /exited with status 1/);
  const result = fc.check(conformanceProperty(g, command, {toAST}), {
    examples: [['[1]']],
    numRuns: 1,
  });
  assert.match(
    String(result.errorInstance),
    /Parser rejects .*"\[1\]".*exited with status 1/s
  );
});

test('commandParser: a batch failure still counts if the retry succeeds', () => {
  const message = checkCommand(['1', '2'], 'batchExit');
  assert.match(message, /in a batch after writing a result for "2": .*exited with status 1/);
  assert.match(message, /Individual retries passed/);
});

test('commandParser: crashes, hangs, and protocol errors', () => {
  const inputs = ['1', '[2]', '[null]', '[4]'];
  const run = (mode: string, timeout?: number) => checkCommand(inputs, mode, timeout);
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
  assert.throws(() => commandParser('/no/such/parser')('1'), /ENOENT/);
});
