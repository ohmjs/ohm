// A small expression language, used to demonstrate using an Ohm grammar as
// the reference model for a hand-written parser.

import * as ohm from 'ohm-js-legacy';

import {referenceParser} from '../../index.ts';
import type {Tree} from '../../index.ts';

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

// Parentheses don't need to appear in the tree.
export const treeOptions = {inline: ['PriExp_paren']};

/**
 * Parse with the Ohm grammar, producing a canonical tree like
 * `["AddExp_plus", ["number", "1"], ["ident", "x"]]`, or null on failure.
 */
export const referenceParse = referenceParser(arith as any, treeOptions);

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
 * thing you'd write (or have an AI agent write) for speed. It produces the
 * same canonical tree as `referenceParse`. Optionally with bugs.
 */
export function fastParse(input: string, bugs: Bugs = {}): Tree | null {
  let pos = 0;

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

  const ident = (): Tree | null => {
    skip();
    if (atKeyword() || !isLetter(peekCp())) return null;
    const start = pos;
    while (pos < input.length && isAlnum(peekCp())) pos += peekCp().length;
    return ['ident', input.slice(start, pos)];
  };

  const number = (): Tree | null => {
    skip();
    const start = pos;
    while (isDigit(peekChar())) pos++;
    if (pos === start) return null;
    if (bugs.noLeadingZeros && pos - start > 1 && input[start] === '0') fail();
    if (peekChar() === '.' && isDigit(input[pos + 1] ?? '')) {
      pos++;
      while (isDigit(peekChar())) pos++;
    }
    return ['number', input.slice(start, pos)];
  };

  const pri = (): Tree => {
    if (eat('(')) {
      const e = exp();
      expect(')');
      return e;
    }
    if (eat('-')) return ['PriExp_neg', bugs.negBindsLoosely ? mul() : pri()];
    skip();
    if (keywordAt('let')) {
      pos += 3;
      const id = ident() ?? fail();
      expect('=');
      const e1 = exp();
      skip();
      if (!keywordAt('in')) fail();
      pos += 2;
      return ['PriExp_let', id, e1, exp()];
    }
    return number() ?? ident() ?? fail();
  };

  const mul = (): Tree => {
    let left = pri();
    for (;;) {
      if (eat('*')) left = ['MulExp_times', left, pri()];
      else if (eat('/')) left = ['MulExp_div', left, pri()];
      else return left;
    }
  };

  const add = (): Tree => {
    let left = mul();
    for (;;) {
      if (eat('+')) left = ['AddExp_plus', left, mul()];
      else if (eat('-')) {
        if (bugs.rightAssocMinus) return ['AddExp_minus', left, add()];
        left = ['AddExp_minus', left, mul()];
      } else return left;
    }
  };

  const exp = (): Tree => add();

  try {
    const result = exp();
    skip();
    return pos === input.length || bugs.ignoreTrailingInput ? result : null;
  } catch (e) {
    if (e instanceof ParseError) return null;
    throw e;
  }
}
