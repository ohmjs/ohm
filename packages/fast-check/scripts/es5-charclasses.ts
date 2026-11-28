// Exhaustive differential check of the ES5 grammar's character classes
// (whitespace, identifier start, identifier part) against acorn, over the BMP.
// Random generation can't find *omissions* from a character class, since it
// only generates characters the grammar mentions.

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import * as acorn from 'acorn';
import * as ohm from 'ohm-js-legacy';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(
  path.join(__dirname, '../../../examples/ecmascript/src/es5.ohm'),
  'utf-8'
);
const g = ohm.grammars(src).ES5Lax;

const acornOk = (s: string) => {
  try {
    acorn.parse(s, {ecmaVersion: 5});
    return true;
  } catch {
    return false;
  }
};
const ohmOk = (s: string) => g.match(s).succeeded();

const category = (c: string) =>
  ['Lu', 'Ll', 'Lt', 'Lm', 'Lo', 'Nl', 'Mn', 'Mc', 'Nd', 'Pc', 'Zs', 'Cf', 'Cn'].find(cat =>
    cat === 'Cn' ? !/\p{Assigned}/u.test(c) : new RegExp(`\\p{${cat}}`, 'u').test(c)
  ) ?? 'other';

const probes: [string, (c: string) => string][] = [
  ['whitespace', c => `a${c}`], // valid iff c is whitespace (or continues the identifier)
  ['identifier start', c => `var ${c};`],
  ['identifier part', c => `var a${c};`],
];

for (const [name, probe] of probes) {
  const diffs = new Map<string, string[]>(); // "verdict/category" -> chars
  for (let cp = 0; cp <= 0xffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const c = String.fromCharCode(cp);
    const s = probe(c);
    const o = ohmOk(s);
    const a = acornOk(s);
    if (o === a) continue;
    // For the whitespace probe, ignore identifier parts (handled by that probe).
    if (name === 'whitespace' && acornOk(`var a${c};`) !== ohmOk(`var a${c};`)) continue;
    const key = `${o ? 'Ohm accepts, acorn rejects' : 'acorn accepts, Ohm rejects'} [${category(c)}]`;
    if (!diffs.has(key)) diffs.set(key, []);
    diffs.get(key)!.push(`U+${cp.toString(16).toUpperCase().padStart(4, '0')}`);
  }
  console.log(`\n== ${name}`);
  if (diffs.size === 0) console.log('  no differences');
  for (const [key, cps] of diffs) {
    console.log(`  ${key}: ${cps.length} chars, e.g. ${cps.slice(0, 6).join(' ')}`);
  }
}
