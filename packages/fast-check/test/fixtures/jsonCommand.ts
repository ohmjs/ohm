// `fastJson` as a separate program, for testing `commandParser`.
// Usage: node jsonCommand.ts [bug | crash | hang | truncated]

import readline from 'node:readline';

import {fastJson, JSON_BUGS} from './fastJson.ts';

const mode: any = process.argv[2];
const bug = JSON_BUGS.find(b => b === mode);
// Like C's stdout, only write the output at the end: a crash loses all of it.
const out: string[] = [];
for await (const line of readline.createInterface({input: process.stdin})) {
  const input = JSON.parse(line);
  if (input === '[null]' && mode === 'crash') process.abort();
  if (input === '[null]' && mode === 'hang') for (;;);
  if (input === '[null]' && mode === 'truncated') continue;
  out.push(`${JSON.stringify(fastJson(input, bug))}\n`);
}
process.stdout.write(out.join(''));
