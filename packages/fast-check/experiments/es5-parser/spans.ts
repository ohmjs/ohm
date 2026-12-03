// Converts parser.ts's trees to spans: the label of each node, and the part
// of the source that it covers. The trees don't record positions, so this
// finds each token in the source, in order.

import type {Span} from '../../index.ts';
import {parse} from './parser.ts';
import type {Tree} from './parser.ts';

const isSpace = (c: string) => /^[\s\uFEFF]$/u.test(c);

/** The position after any whitespace and comments at `pos`. */
function skipSpaces(src: string, pos: number): number {
  for (;;) {
    if (pos < src.length && isSpace(src[pos])) pos++;
    else if (src.startsWith('/*', pos)) {
      const end = src.indexOf('*/', pos + 2);
      if (end === -1) return pos;
      pos = end + 2;
    } else if (src.startsWith('//', pos)) {
      while (pos < src.length && !/[\n\r\u2028\u2029]/.test(src[pos])) pos++;
    } else return pos;
  }
}

// Tokens that immediately follow the previous one, and can contain whitespace.
const ADJACENT = new Set(['sc', 'spacesNoNL']);

export function toSpans(tree: Tree, src: string): Span[] {
  const out: Span[] = [];
  let pos = 0;
  type Extent = [number, number] | null;
  const find = (text: string, adjacent: boolean): [number, number] => {
    const start = adjacent ? pos : skipSpaces(src, pos);
    if (!src.startsWith(text, start)) {
      throw new Error(`Can't find ${JSON.stringify(text)} at ${start}`);
    }
    pos = start + text.length;
    return [start, pos];
  };
  const visit = (t: Tree | string): Extent => {
    if (typeof t === 'string') return t === '' ? null : find(t, false);
    const [label, ...children] = t;
    if (!/^[A-Z]/.test(label)) {
      // A token.
      const text = (children[0] as string) ?? '';
      const [start, end] = find(text, ADJACENT.has(label));
      return skipSpaces(text, 0) === text.length ? null : [start, end];
    }
    const i = out.push([label, skipSpaces(src, pos), skipSpaces(src, pos)]) - 1;
    let extent: Extent = null;
    for (const c of children) {
      const e = visit(c);
      if (e) extent = extent ? [extent[0], e[1]] : e;
    }
    if (extent) out[i] = [label, ...extent];
    return extent;
  };
  visit(tree);
  return out;
}

/** Parses an ES5 program, and returns its spans (or null on a syntax error). */
export function parseSpans(src: string, parseFn = parse): Span[] | null {
  const tree = parseFn(src);
  return tree && toSpans(tree, src);
}
