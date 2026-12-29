import {spawnSync} from 'node:child_process';

import {jsonLine, show} from './compare.ts';

/** A parser under test. It returns null to reject an input. */
export interface Parser {
  (input: string): unknown;
  /**
   * Parses many inputs at once. For each one, returns a function that
   * returns the result (or throws if there was none). Use `reportExit` for
   * command failures that don't invalidate a result.
   */
  batch?: (inputs: string[], reportExit?: (message: string) => void) => (() => unknown)[];
}

/** Check all available results before reporting any additional command failures. */
export function checkBatch(
  parse: Parser,
  inputs: string[],
  check: (run: Parser) => void
): void {
  if (!parse.batch) return check(parse);
  const exits = new Set<string>();
  const results = parse.batch(inputs, message => exits.add(message));
  // Replay results in order: identical inputs can have different results.
  // If fast-check starts shrinking, run the new inputs individually.
  let next = 0;
  try {
    check(input => {
      if (inputs[next] === input) return results[next++]();
      next = inputs.length;
      return parse(input);
    });
  } catch (e) {
    if (!exits.size) throw e;
    const message = e instanceof Error ? e.message : String(e);
    throw new Error([message, ...exits].join('\n\n'), {cause: e});
  }
  if (exits.size) throw new Error([...exits].join('\n\n'));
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
      const what = lines.length === inputs.length ? `${command} did not exit` : 'no result';
      return {lines, error: `${what} after ${timeout} ms`};
    }
    if (r.signal || r.status !== 0) {
      const how = r.signal ? `was killed by ${r.signal}` : `exited with status ${r.status}`;
      // Some runtimes print the error before the stack trace, others after it.
      const err = r.stderr.trim().split('\n');
      if (err.length > 6) err.splice(3, err.length - 6, '...');
      const stderr = err.join('\n');
      const error = `${command} ${how}${stderr && `: ${stderr}`}`;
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

  const throwExit = (message: string) => {
    throw new Error(message);
  };
  const batch = (inputs: string[], reportExit: (message: string) => void = throwExit) => {
    const results: (() => unknown)[] = [];
    while (results.length < inputs.length) {
      const first = results.length;
      const chunk = inputs.slice(first, first + BATCH_SIZE);
      const batchResult = run(chunk);
      const {lines, error} = batchResult;
      results.push(...lines.map(resultOf));
      if (!error) continue;

      // The command may have crashed after printing a result, or lost
      // buffered output. Start with the last result and keep it for comparison.
      let reproduced = false;
      for (let i = Math.max(0, lines.length - 1); i < chunk.length; i++) {
        const single = chunk.length === 1 ? batchResult : run([chunk[i]]);
        const alreadyPrinted = i < lines.length;
        if (!alreadyPrinted && single.lines.length) results.push(resultOf(single.lines[0]));
        if (!single.error) continue;
        const reason = single.error;
        if (alreadyPrinted || single.lines.length) {
          reportExit(`Command failed on ${show(chunk[i])}: ${reason}`);
        } else {
          results.push(() => throwExit(reason));
        }
        reproduced = true;
        break;
      }
      if (!reproduced) {
        const last = lines.length
          ? ` after writing a result for ${show(chunk[lines.length - 1])}`
          : '';
        reportExit(`Command failed in a batch${last}: ${error}\nIndividual retries passed.`);
      }
    }
    return results;
  };

  return Object.assign((input: string) => batch([input])[0](), {batch});
}
