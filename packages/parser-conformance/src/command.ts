import {spawnSync} from 'node:child_process';

import {jsonLine} from './compare.ts';

/** A parser under test. It returns null to reject an input. */
export interface Parser {
  (input: string): unknown;
  /**
   * Parses many inputs at once. For each one, returns a function that
   * returns the result (or throws, if the parser crashed).
   */
  batch?: (inputs: string[]) => (() => unknown)[];
}

/** Returns a version of `parse` that has already run on `inputs`, if it supports batches. */
export function runAll(parse: Parser, inputs: string[]): (input: string) => unknown {
  if (!parse.batch) return parse;
  const results = parse.batch(inputs);
  const byInput = new Map(inputs.map((s, i) => [s, results[i]]));
  return input => (byInput.get(input) ?? (() => parse(input)))();
}

export interface CommandOptions {
  /**
   * How long the command may run, in milliseconds, before it's considered to
   * hang. It gets up to 1000 inputs at a time. Default: 10,000.
   */
  timeout?: number;
}

const BATCH_SIZE = 1000;

/**
 * Wraps a parser that's a separate program, in any language, so that it can be
 * checked with `assertConformance` and `assertCorpus`.
 *
 * The program must read inputs from stdin, one per line, each encoded as a JSON
 * string. For each one, it must write its result to stdout, as JSON on a single
 * line: null to reject the input, or else its AST, or if only acceptance is
 * checked, `true`. It should exit at the end of its input, with status 0.
 */
export function commandParser(
  command: string,
  args: string[] = [],
  opts: CommandOptions = {}
): Parser {
  const timeout = opts.timeout ?? 10_000;

  // Runs the program, and returns the lines of its output, and what went wrong (if anything).
  const run = (inputs: string[]): {lines: string[]; error?: string} => {
    const r = spawnSync(command, args, {
      input: inputs.map(s => `${jsonLine(s)}\n`).join(''),
      encoding: 'utf-8',
      maxBuffer: 2 ** 30,
      timeout,
      killSignal: 'SIGKILL',
    });
    const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
    // The program may exit without reading all of its input (EPIPE), e.g. if it crashes.
    if (r.error && code !== 'ETIMEDOUT' && code !== 'EPIPE') throw r.error;
    // Without a line terminator, the last line may be incomplete.
    const lines = r.stdout.split('\n').slice(0, -1);
    if (lines.length > inputs.length) {
      throw new Error(
        `${command} wrote ${lines.length} lines of output for ${inputs.length} inputs`
      );
    }
    if (code === 'ETIMEDOUT') {
      if (lines.length === inputs.length)
        throw new Error(`${command} did not exit after ${timeout} ms`);
      return {lines, error: `no result after ${timeout} ms`};
    }
    if (r.signal || r.status !== 0) {
      const how = r.signal ? `was killed by ${r.signal}` : `exited with status ${r.status}`;
      // Some runtimes print the error before the stack trace, others after it.
      const err = r.stderr.trim().split('\n');
      if (err.length > 6) err.splice(3, err.length - 6, '...');
      const stderr = err.join('\n');
      const error = `${command} ${how}${stderr && `: ${stderr}`}`;
      if (lines.length === inputs.length) throw new Error(error);
      return {lines, error};
    }
    if (lines.length < inputs.length) {
      throw new Error(
        `${command} wrote only ${lines.length} lines of output for ${inputs.length} inputs`
      );
    }
    return {lines};
  };

  const resultOf = (line: string) => () => {
    try {
      return JSON.parse(line);
    } catch {
      throw new Error(`${command} wrote a line that isn't JSON: ${line.slice(0, 100)}`);
    }
  };

  const batch = (inputs: string[]): (() => unknown)[] => {
    const results: (() => unknown)[] = [];
    while (results.length < inputs.length) {
      const first = results.length;
      const {lines, error} = run(inputs.slice(first, first + BATCH_SIZE));
      results.push(...lines.map(resultOf));
      // If it crashed, some of its output may have been lost (in a buffer). So
      // go on one input at a time, until we get to the one that's responsible.
      const end = Math.min(first + BATCH_SIZE, inputs.length);
      for (let failed = !error; !failed && results.length < end; ) {
        const single = run([inputs[results.length]]);
        failed = !!single.error;
        results.push(
          single.error
            ? () => {
                throw new Error(single.error);
              }
            : resultOf(single.lines[0])
        );
      }
    }
    return results;
  };

  return Object.assign((input: string) => batch([input])[0](), {batch});
}
