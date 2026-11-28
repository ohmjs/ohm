/* global process */
/* eslint-disable no-console */

// Prints the BMP code points matching a regular expression as Ohm ranges.
// Used to generate the Unicode character classes in es5.ohm, e.g.:
//
//   node scripts/unicode-ranges.js '[\p{Mn}\p{Mc}]'
//
// ES5 source text is a sequence of UTF-16 code units, so only the BMP matters.

const re = new RegExp(process.argv[2], 'u');
const hex = cp => '\\u' + cp.toString(16).toUpperCase().padStart(4, '0');
const matches = cp =>
  cp <= 0xffff && !(cp >= 0xd800 && cp <= 0xdfff) && re.test(String.fromCharCode(cp));

const ranges = [];
let start = -1;
for (let cp = 0; cp <= 0x10000; cp++) {
  if (matches(cp) && start < 0) start = cp;
  if (!matches(cp) && start >= 0) {
    ranges.push(start === cp - 1 ? `"${hex(start)}"` : `"${hex(start)}".."${hex(cp - 1)}"`);
    start = -1;
  }
}
console.log(ranges.join(' | '));
