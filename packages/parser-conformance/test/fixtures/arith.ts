// A small expression language, used to demonstrate using an Ohm grammar (and an
// operation that produces an AST) as the reference model for a hand-written parser.

import * as ohm from 'ohm-js-legacy';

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

export type Exp = {start: number; end: number} & (
  | {type: 'Number' | 'Ident'; text: string}
  | {type: 'Binary'; op: string; left: Exp; right: Exp}
  | {type: 'Paren' | 'Neg'; exp: Exp}
  | {type: 'Let'; name: string; value: Exp; body: Exp}
);

const position = (node: any) => ({start: node.source.startIdx, end: node.source.endIdx});

function binary(this: any, left: any, op: any, right: any) {
  return {
    type: 'Binary',
    ...position(this),
    op: op.sourceString,
    left: left.toAST(),
    right: right.toAST(),
  };
}

const semantics = arith.createSemantics().addOperation<unknown>('toAST', {
  AddExp_plus: binary,
  AddExp_minus: binary,
  MulExp_times: binary,
  MulExp_div: binary,
  PriExp_paren(_open, exp, _close) {
    return {type: 'Paren', ...position(this), exp: exp.toAST()};
  },
  PriExp_neg(_op, exp) {
    return {type: 'Neg', ...position(this), exp: exp.toAST()};
  },
  PriExp_let(_let, name, _eq, value, _in, body) {
    return {
      type: 'Let',
      ...position(this),
      name: name.sourceString,
      value: value.toAST(),
      body: body.toAST(),
    };
  },
  number(_int, _dot, _frac) {
    return {type: 'Number', ...position(this), text: this.sourceString};
  },
  ident(_first, _rest) {
    return {type: 'Ident', ...position(this), text: this.sourceString};
  },
});

/** The reference implementation's AST. */
export const toAST = (match: ohm.MatchResult) => semantics(match).toAST();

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
 * thing you'd write (or have an AI agent write) for speed. It returns an AST, or
 * null if the input is invalid. Optionally with bugs.
 */
export function fastParse(input: string, bugs: Bugs = {}): Exp | null {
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

  const ident = (): Exp | null => {
    skip();
    if (atKeyword() || !isLetter(peekCp())) return null;
    const start = pos;
    while (pos < input.length && isAlnum(peekCp())) pos += peekCp().length;
    return {type: 'Ident', start, end: pos, text: input.slice(start, pos)};
  };

  const number = (): Exp | null => {
    skip();
    const start = pos;
    while (isDigit(peekChar())) pos++;
    if (pos === start) return null;
    if (bugs.noLeadingZeros && pos - start > 1 && input[start] === '0') fail();
    if (peekChar() === '.' && isDigit(input[pos + 1] ?? '')) {
      pos++;
      while (isDigit(peekChar())) pos++;
    }
    return {type: 'Number', start, end: pos, text: input.slice(start, pos)};
  };

  const pri = (): Exp => {
    skip();
    const start = pos;
    if (eat('(')) {
      const e = exp();
      expect(')');
      return {type: 'Paren', start, end: pos, exp: e};
    }
    if (eat('-')) {
      const e = bugs.negBindsLoosely ? mul() : pri();
      return {type: 'Neg', start, end: e.end, exp: e};
    }
    if (keywordAt('let')) {
      pos += 3;
      const id = ident() ?? fail();
      expect('=');
      const value = exp();
      skip();
      if (!keywordAt('in')) fail();
      pos += 2;
      const body = exp();
      return {
        type: 'Let',
        start,
        end: body.end,
        name: input.slice(id.start, id.end),
        value,
        body,
      };
    }
    return number() ?? ident() ?? fail();
  };

  const binary = (left: Exp, op: string, right: Exp): Exp => {
    return {type: 'Binary', start: left.start, end: right.end, op, left, right};
  };

  const mul = (): Exp => {
    let left = pri();
    for (;;) {
      if (eat('*')) left = binary(left, '*', pri());
      else if (eat('/')) left = binary(left, '/', pri());
      else return left;
    }
  };

  const add = (): Exp => {
    let left = mul();
    for (;;) {
      if (eat('+')) left = binary(left, '+', mul());
      else if (eat('-')) {
        if (bugs.rightAssocMinus) return binary(left, '-', add());
        left = binary(left, '-', mul());
      } else return left;
    }
  };

  const exp = (): Exp => add();

  try {
    const ast = exp();
    skip();
    return pos === input.length || bugs.ignoreTrailingInput ? ast : null;
  } catch (e) {
    if (e instanceof ParseError) return null;
    throw e;
  }
}
