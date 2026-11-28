import {caseInsensitiveString, isSyntactic, kindOf} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';
import type {HeightAnalysis} from './analysis.ts';

export class Unknown extends Error {}

const MAX_DEPTH = 250;
const MAX_STEPS = 20_000;

/**
 * A tiny backtracking PEG interpreter that answers "does `expr` match a
 * prefix of `input`?". It's used to resolve lookaheads (`~e` and `&e`)
 * locally, during generation.
 *
 * It doesn't support left recursion and has no memoization; when it gets in
 * over its head it throws `Unknown`, and the caller treats the lookahead as
 * unresolved (the global validity filter will catch any problems).
 */
export class PrefixMatcher {
  private grammar: GrammarLike;
  private analysis: HeightAnalysis;
  private steps = 0;

  constructor(grammar: GrammarLike, analysis: HeightAnalysis) {
    this.grammar = grammar;
    this.analysis = analysis;
  }

  /** Returns true if `expr` matches at the start of `input`, false if not; throws `Unknown`. */
  matchesPrefix(expr: PExpr, input: string, syntactic: boolean): boolean {
    return this.matchLength(expr, input, syntactic) !== -1;
  }

  /** Returns the length of the prefix of `input` matched by `expr`, or -1; throws `Unknown`. */
  matchLength(expr: PExpr, input: string, syntactic: boolean): number {
    this.steps = 0;
    return this.eval(expr, input, 0, syntactic, 0);
  }

  private skipSpaces(input: string, pos: number, depth: number): number {
    const spaces = this.grammar.rules.spaces;
    if (!spaces) return pos;
    const p = this.eval(spaces.body, input, pos, false, depth + 1);
    return p === -1 ? pos : p;
  }

  // Returns the new position, or -1 on failure.
  private eval(expr: PExpr, input: string, pos: number, syn: boolean, depth: number): number {
    if (depth > MAX_DEPTH || ++this.steps > MAX_STEPS) throw new Unknown();
    const kind = kindOf(expr);
    if (syn && expr.allowsSkippingPrecedingSpace()) {
      pos = this.skipSpaces(input, pos, depth);
    }
    switch (kind) {
      case 'any': {
        if (pos >= input.length) return -1;
        return pos + String.fromCodePoint(input.codePointAt(pos)!).length;
      }
      case 'end':
        return pos === input.length ? pos : -1;
      case 'Terminal':
        return input.startsWith(expr.obj, pos) ? pos + expr.obj.length : -1;
      case 'CaseInsensitiveTerminal': {
        const s = caseInsensitiveString(expr);
        const actual = input.slice(pos, pos + s.length);
        return actual.toLowerCase() === s.toLowerCase() ? pos + s.length : -1;
      }
      case 'Range': {
        if (pos >= input.length) return -1;
        if (expr.matchCodePoint) {
          const cp = input.codePointAt(pos)!;
          const ok = cp >= expr.from.codePointAt(0) && cp <= expr.to.codePointAt(0);
          return ok ? pos + String.fromCodePoint(cp).length : -1;
        }
        const ch = input[pos];
        return ch >= expr.from && ch <= expr.to ? pos + 1 : -1;
      }
      case 'UnicodeChar': {
        if (pos >= input.length) return -1;
        const ch = String.fromCodePoint(input.codePointAt(pos)!);
        return expr.pattern.test(ch) ? pos + ch.length : -1;
      }
      case 'Alt':
        for (const t of expr.terms) {
          const p = this.eval(t, input, pos, syn, depth + 1);
          if (p !== -1) return p;
        }
        return -1;
      case 'Seq':
        for (const f of expr.factors) {
          pos = this.eval(f, input, pos, syn, depth + 1);
          if (pos === -1) return -1;
        }
        return pos;
      case 'Star':
      case 'Plus':
      case 'Opt': {
        const max = kind === 'Opt' ? 1 : Infinity;
        let n = 0;
        while (n < max) {
          const p = this.eval(expr.expr, input, pos, syn, depth + 1);
          if (p === -1) break;
          n++;
          if (p === pos) break;
          pos = p;
        }
        return kind === 'Plus' && n === 0 ? -1 : pos;
      }
      case 'Not':
        return this.eval(expr.expr, input, pos, syn, depth + 1) === -1 ? pos : -1;
      case 'Lookahead':
        return this.eval(expr.expr, input, pos, syn, depth + 1) === -1 ? -1 : pos;
      case 'Lex':
        return this.eval(expr.expr, input, pos, false, depth + 1);
      case 'Apply': {
        const body = this.analysis.bodyOf(expr);
        return this.eval(body, input, pos, isSyntactic(expr.ruleName), depth + 1);
      }
      case 'Param':
        throw new Error('Unexpected Param in instantiated rule body');
    }
  }
}
