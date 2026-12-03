// A small expression language, used to demonstrate using an Ohm grammar as
// the reference model for a hand-written parser.

import * as ohm from 'ohm-js-legacy';

import {referenceSpans} from '../../index.ts';
import type {Span} from '../../index.ts';

export const arithSource = String.raw`
  Arith {
    Exp = AddExp

    AddExp = AddExp "+" MulExp  -- plus
           | AddExp "-" MulExp  -- minus
           | MulExp

    MulExp = MulExp "*" PriExp  -- times
           | MulExp "/" PriExp  -- div
           | PriExp

    PriExp = "(" Exp ")"  -- paren
           | "-" PriExp  -- neg
           | let ident "=" Exp in Exp  -- let
           | number
           | ident

    number = digit+ ("." digit+)?
    ident = ~keyword letter alnum*
    keyword = let | in
    let = "let" ~alnum
    in = "in" ~alnum
  }
`;

export const arith = ohm.grammar(arithSource);

/** The grammar's spans for an input, or null if it doesn't match. */
export const referenceParse = referenceSpans(arith as any);

export interface Bugs {
  /** Parse `a - b - c` as `a - (b - c)`. */
  rightAssocMinus?: boolean;
  /** Reject numbers with leading zeros, like `007`. */
  noLeadingZeros?: boolean;
  /** Forget to check that the entire input was consumed. */
  ignoreTrailingInput?: boolean;
  /** Reject identifiers that merely *start* with a keyword, like `letter`. */
  keywordPrefix?: boolean;
  /** Parse `-a * b` as `-(a * b)`. Accepts exactly the right inputs! */
  negBindsLoosely?: boolean;
}

/**
 * A hand-written recursive descent parser for the same language — the kind of
 * thing you'd write (or have an AI agent write) for speed. It returns the
 * spans of the expressions it builds (or null if the input is invalid),
 * using the grammar's names for them. Optionally with bugs.
 */
export function fastParse(input: string, bugs: Bugs = {}): Span[] | null {
  let pos = 0;
  const spans: Span[] = [];
  // The part of the input that a parsed expression covers.
  type Ext = {start: number; end: number};
  const node = (label: string, start: number, end: number): Ext => {
    spans.push([label, start, end]);
    return {start, end};
  };

  const isSpace = (c: string) => c <= ' ';
  const isDigit = (c: string) => c >= '0' && c <= '9';
  const isLetter = (c: string) => /\p{L}/u.test(c);
  const isAlnum = (c: string) => isLetter(c) || isDigit(c);

  class ParseError extends Error {}
  const fail = (): never => {
    throw new ParseError();
  };
  const skip = () => {
    while (pos < input.length && isSpace(input[pos])) pos++;
  };
  const peekChar = () => input[pos] ?? '';
  // Code point at pos (letters can be astral).
  const peekCp = () =>
    pos < input.length ? String.fromCodePoint(input.codePointAt(pos)!) : '';

  const eat = (s: string): boolean => {
    skip();
    if (input.startsWith(s, pos)) {
      pos += s.length;
      return true;
    }
    return false;
  };
  const expect = (s: string) => eat(s) || fail();

  const keywordAt = (kw: string): boolean => {
    if (!input.startsWith(kw, pos)) return false;
    if (bugs.keywordPrefix) return true;
    const next = pos + kw.length;
    return next >= input.length || !isAlnum(String.fromCodePoint(input.codePointAt(next)!));
  };
  const atKeyword = () => keywordAt('let') || keywordAt('in');

  const ident = (): Ext | null => {
    skip();
    if (atKeyword() || !isLetter(peekCp())) return null;
    const start = pos;
    while (pos < input.length && isAlnum(peekCp())) pos += peekCp().length;
    return {start, end: pos};
  };

  const number = (): Ext | null => {
    skip();
    const start = pos;
    while (isDigit(peekChar())) pos++;
    if (pos === start) return null;
    if (bugs.noLeadingZeros && pos - start > 1 && input[start] === '0') fail();
    if (peekChar() === '.' && isDigit(input[pos + 1] ?? '')) {
      pos++;
      while (isDigit(peekChar())) pos++;
    }
    return {start, end: pos};
  };

  const pri = (): Ext => {
    skip();
    const start = pos;
    if (eat('(')) {
      exp();
      expect(')');
      return node('PriExp_paren', start, pos);
    }
    if (eat('-')) {
      const e = bugs.negBindsLoosely ? mul() : pri();
      return node('PriExp_neg', start, e.end);
    }
    if (keywordAt('let')) {
      pos += 3;
      ident() ?? fail();
      expect('=');
      exp();
      skip();
      if (!keywordAt('in')) fail();
      pos += 2;
      return node('PriExp_let', start, exp().end);
    }
    return number() ?? ident() ?? fail();
  };

  const mul = (): Ext => {
    let left = pri();
    for (;;) {
      if (eat('*')) left = node('MulExp_times', left.start, pri().end);
      else if (eat('/')) left = node('MulExp_div', left.start, pri().end);
      else return left;
    }
  };

  const add = (): Ext => {
    let left = mul();
    for (;;) {
      if (eat('+')) left = node('AddExp_plus', left.start, mul().end);
      else if (eat('-')) {
        if (bugs.rightAssocMinus) return node('AddExp_minus', left.start, add().end);
        left = node('AddExp_minus', left.start, mul().end);
      } else return left;
    }
  };

  const exp = (): Ext => add();

  try {
    exp();
    skip();
    return pos === input.length || bugs.ignoreTrailingInput ? spans : null;
  } catch (e) {
    if (e instanceof ParseError) return null;
    throw e;
  }
}

/** The labels that `fastParse` reports. */
export const OBSERVED = [
  'AddExp_plus',
  'AddExp_minus',
  'MulExp_times',
  'MulExp_div',
  'PriExp_paren',
  'PriExp_neg',
  'PriExp_let',
];
