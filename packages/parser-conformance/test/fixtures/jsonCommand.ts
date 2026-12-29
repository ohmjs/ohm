// `fastJson` as a separate program, for testing `commandParser`.
// Usage: node jsonCommand.ts [bug | crash | crashAfter | wrongExit | batchExit | hang | truncated]

import {writeSync} from 'node:fs';
import readline from 'node:readline';

import {fastJson, JSON_BUGS} from './fastJson.ts';

const mode: any = process.argv[2];
const bug = JSON_BUGS.find(b => b === mode);
// Like C's stdout, only write the output at the end: a crash loses all of it.
const out: string[] = [];
for await (const line of readline.createInterface({input: process.stdin})) {
  const input = JSON.parse(line);
  // Not `process.abort()`, since that can be slow, if the system saves a core dump.
  if (input === '[null]' && mode === 'crash') process.kill(process.pid, 'SIGKILL');
  if (input === '[null]' && mode === 'hang') for (;;);
  if (input === '[null]' && mode === 'truncated') continue;
  const result = mode === 'wrongExit' && input === '[1]' ? null : fastJson(input, bug);
  out.push(`${JSON.stringify(result)}\n`);
  if (mode === 'crashAfter' && input === '[null]') {
    writeSync(1, out.join(''));
    process.kill(process.pid, 'SIGKILL');
  }
}
process.stdout.write(out.join(''));
if (mode === 'wrongExit' || (mode === 'batchExit' && out.length > 1)) process.exitCode = 1;
