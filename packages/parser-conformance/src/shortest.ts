import {
  applyKey,
  caseInsensitiveString,
  instantiateBody,
  isSyntactic,
  kindOf,
} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';

/**
 * For every expression, a shortest string that it matches, ignoring lookahead.
 * (Undefined if it has no finite derivation.)
 */
export class ShortestStrings {
  private grammar: GrammarLike;
  private gap: string;
  private bodies = new Map<string, PExpr>();
  private strings = new Map<string, string>();
  private apps = new Map<string, PExpr>();
  private changed = false;

  constructor(grammar: GrammarLike, gap: string) {
    this.grammar = grammar;
    this.gap = gap;
  }

  bodyOf(app: PExpr): PExpr {
    const key = applyKey(app);
    let body = this.bodies.get(key);
    if (!body) this.bodies.set(key, (body = instantiateBody(this.grammar, app)));
    return body;
  }

  /** What goes before `app` or a token: spaces, unless the rule being applied adds its own. */
  gapBefore(expr: PExpr, syn: boolean): string {
    const addsOwn = kindOf(expr) === 'Apply' && isSyntactic(expr.ruleName);
    return syn && !addsOwn ? this.gap : '';
  }

  get(expr: PExpr, syn: boolean): string | undefined {
    let ans = this.find(expr, syn);
    // Evaluating an expression can discover new rule applications.
    while (this.changed) {
      this.changed = false;
      for (const [key, app] of [...this.apps]) {
        const s = this.find(this.bodyOf(app), isSyntactic(app.ruleName));
        const old = this.strings.get(key);
        if (s !== undefined && (old === undefined || s.length < old.length)) {
          this.strings.set(key, s);
          this.changed = true;
        }
      }
      ans = this.find(expr, syn);
    }
    return ans;
  }

  private find(expr: PExpr, syn: boolean): string | undefined {
    const kind = kindOf(expr);
    const gap = this.gapBefore(expr, syn);
    switch (kind) {
      case 'Alt': {
        let best: string | undefined;
        for (const t of expr.terms) {
          const s = this.find(t, syn);
          if (s !== undefined && (best === undefined || s.length < best.length)) best = s;
        }
        return best;
      }
      case 'Seq': {
        const parts = expr.factors.map((f: PExpr) => this.find(f, syn));
        return parts.includes(undefined) ? undefined : parts.join('');
      }
      case 'Plus':
        return this.find(expr.expr, syn);
      case 'Lex':
        return this.find(expr.expr, false);
      case 'Apply': {
        const key = applyKey(expr);
        if (!this.apps.has(key)) {
          this.apps.set(key, expr);
          this.changed = true;
        }
        const s = this.strings.get(key);
        return s === undefined ? undefined : gap + s;
      }
      case 'any':
        return `${gap}a`;
      case 'Terminal':
        return gap + expr.obj;
      case 'CaseInsensitiveTerminal':
        return gap + caseInsensitiveString(expr);
      case 'Range':
        return gap + expr.from;
      case 'UnicodeChar': {
        const c = firstMatch(expr, 0);
        return c === undefined ? undefined : gap + c;
      }
      default:
        return ''; // `end`, `*`, `?`, and lookaheads.
    }
  }
}

/** The first character that `\p{...}` matches, starting from a given code point. */
export function firstMatch(unicodeChar: PExpr, from: number): string | undefined {
  for (let cp = from; cp < 0xd800; cp++) {
    const c = String.fromCodePoint(cp);
    if (unicodeChar.pattern.test(c)) return c;
  }
  return undefined;
}
