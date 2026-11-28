// A small expression language, used to demonstrate using an Ohm grammar as
// the reference model for a hand-written parser.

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

// The reference semantics: convert to an S-expression.
const semantics = arith.createSemantics().addOperation('sexp', {
  AddExp_plus: (a, _, b) => `(+ ${a.sexp()} ${b.sexp()})`,
  AddExp_minus: (a, _, b) => `(- ${a.sexp()} ${b.sexp()})`,
  MulExp_times: (a, _, b) => `(* ${a.sexp()} ${b.sexp()})`,
  MulExp_div: (a, _, b) => `(/ ${a.sexp()} ${b.sexp()})`,
  PriExp_paren: (_, e, __) => e.sexp(),
  PriExp_neg: (_, e) => `(neg ${e.sexp()})`,
  PriExp_let: (_let, id, _eq, e1, _in, e2) => `(let ${id.sexp()} ${e1.sexp()} ${e2.sexp()})`,
  number(_int, _dot, _frac) {
    return String(Number(this.sourceString));
  },
  ident(_first, _rest) {
    return this.sourceString;
  },
});

/** Parse with the Ohm grammar. Returns an S-expression, or null on failure. */
export function referenceParse(input: string): string | null {
  const m = arith.match(input);
  return m.succeeded() ? semantics(m).sexp() : null;
}

export interface Bugs {
  /** Parse `a - b - c` as `a - (b - c)`. */
  rightAssocMinus?: boolean;
  /** Reject numbers with leading zeros, like `007`. */
  noLeadingZeros?: boolean;
  /** Forget to check that the entire input was consumed. */
  ignoreTrailingInput?: boolean;
}

/**
 * A hand-written recursive descent parser for the same language — the kind of
 * thing you'd write (or have an AI agent write) for speed. Optionally with bugs.
 */
export function fastParse(input: string, bugs: Bugs = {}): string | null {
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

  const atKeyword = (): boolean => {
    for (const kw of ['let', 'in']) {
      if (input.startsWith(kw, pos)) {
        const next = String.fromCodePoint(input.codePointAt(pos + kw.length) ?? 0);
        if (pos + kw.length >= input.length || !isAlnum(next)) return true;
      }
    }
    return false;
  };

  const ident = (): string | null => {
    skip();
    if (atKeyword() || !isLetter(peekCp())) return null;
    const start = pos;
    while (pos < input.length && isAlnum(peekCp())) pos += peekCp().length;
    return input.slice(start, pos);
  };

  const number = (): string | null => {
    skip();
    const start = pos;
    while (isDigit(peekChar())) pos++;
    if (pos === start) return null;
    if (bugs.noLeadingZeros && pos - start > 1 && input[start] === '0') fail();
    if (peekChar() === '.' && isDigit(input[pos + 1] ?? '')) {
      pos++;
      while (isDigit(peekChar())) pos++;
    }
    return String(Number(input.slice(start, pos)));
  };

  const pri = (): string => {
    if (eat('(')) {
      const e = exp();
      expect(')');
      return e;
    }
    if (eat('-')) return `(neg ${pri()})`;
    skip();
    if (atKeyword() && input.startsWith('let', pos)) {
      pos += 3;
      const id = ident() ?? fail();
      expect('=');
      const e1 = exp();
      skip();
      if (!(atKeyword() && input.startsWith('in', pos))) fail();
      pos += 2;
      const e2 = exp();
      return `(let ${id} ${e1} ${e2})`;
    }
    return number() ?? ident() ?? fail();
  };

  const mul = (): string => {
    let left = pri();
    for (;;) {
      if (eat('*')) left = `(* ${left} ${pri()})`;
      else if (eat('/')) left = `(/ ${left} ${pri()})`;
      else return left;
    }
  };

  const add = (): string => {
    const left = mul();
    if (eat('+')) return addRest(`(+ ${left} ${mul()})`);
    if (eat('-')) {
      if (bugs.rightAssocMinus) return `(- ${left} ${add()})`;
      return addRest(`(- ${left} ${mul()})`);
    }
    return left;
  };
  const addRest = (left: string): string => {
    for (;;) {
      if (eat('+')) left = `(+ ${left} ${mul()})`;
      else if (eat('-')) left = `(- ${left} ${mul()})`;
      else return left;
    }
  };

  const exp = (): string => add();

  try {
    const result = exp();
    skip();
    return pos === input.length || bugs.ignoreTrailingInput ? result : null;
  } catch (e) {
    if (e instanceof ParseError) return null;
    throw e;
  }
}
