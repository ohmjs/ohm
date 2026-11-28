import {applyKey, instantiateBody, kindOf} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';

/**
 * Computes the minimum height of a derivation tree for parsing expressions.
 *
 * Height counts nested rule applications, except for *unit* applications:
 * an application that makes up an entire alternative or an entire rule body
 * (e.g. `AddExp = MulExp` or `PriExp = ... | number`). These are free, so
 * chains of precedence levels (and inline `-- case` alternatives, which are
 * desugared into unit applications) don't eat up the budget. That makes
 * height a measure of the *structural* nesting of the generated input.
 *
 * This is what lets the generator guarantee termination: with a remaining
 * budget of `r`, we only choose alternatives whose min height is <= r.
 */
export class HeightAnalysis {
  readonly grammar: GrammarLike;
  readonly opaqueRules: Set<string>;
  private heights = new Map<string, number>();
  private unitClosures = new Map<string, Set<string>>();
  private bodies = new Map<string, PExpr>();
  private pending: PExpr[] = [];

  constructor(grammar: GrammarLike, opaqueRules: Iterable<string> = []) {
    this.grammar = grammar;
    this.opaqueRules = new Set(opaqueRules);
  }

  /**
   * Min height of `expr`. Triggers a fixpoint computation if needed.
   * `unit` indicates that `expr` is an entire alternative or rule body.
   */
  height(expr: PExpr, unit = false): number {
    const h = this.heightNoFixpoint(expr, unit);
    if (this.pending.length > 0) {
      this.solve();
      return this.heightNoFixpoint(expr, unit);
    }
    return h;
  }

  bodyOf(app: PExpr): PExpr {
    const key = applyKey(app);
    let body = this.bodies.get(key);
    if (body === undefined) {
      body = instantiateBody(this.grammar, app);
      this.bodies.set(key, body);
    }
    return body;
  }

  /**
   * The set of rule applications that `app` can derive via unit productions
   * alone (including `app` itself). E.g., given `Value = Object | String`,
   * `Value` can derive `Object` and `String`. A node for any of these can be
   * substituted for a `Value` node.
   */
  unitClosure(app: PExpr): Set<string> {
    const key = applyKey(app);
    let ans = this.unitClosures.get(key);
    if (ans) return ans;
    ans = new Set([key]);
    this.unitClosures.set(key, ans);
    const result = ans;
    const visit = (expr: PExpr) => {
      switch (kindOf(expr)) {
        case 'Alt':
          for (const t of expr.terms) visit(t);
          break;
        case 'Seq':
          if (expr.factors.length === 1) visit(expr.factors[0]);
          break;
        case 'Apply': {
          const k = applyKey(expr);
          if (result.has(k)) break;
          result.add(k);
          if (!this.opaqueRules.has(expr.ruleName)) visit(this.bodyOf(expr));
          break;
        }
      }
    };
    if (!this.opaqueRules.has(app.ruleName)) visit(this.bodyOf(app));
    return ans;
  }

  private solve() {
    const apps: PExpr[] = [];
    let changed = true;
    while (changed) {
      changed = false;
      // Registering new applications can happen while we iterate.
      apps.push(...this.pending.splice(0));
      for (const app of apps) {
        const key = applyKey(app);
        const h = this.heightNoFixpoint(this.bodyOf(app), true);
        if (h < this.heights.get(key)!) {
          this.heights.set(key, h);
          changed = true;
        }
      }
      if (this.pending.length > 0) changed = true;
    }
  }

  private heightNoFixpoint(expr: PExpr, unit = false): number {
    switch (kindOf(expr)) {
      case 'any':
      case 'end':
      case 'Terminal':
      case 'Range':
      case 'UnicodeChar':
      case 'CaseInsensitiveTerminal':
      case 'Not':
      case 'Lookahead':
      case 'Star':
      case 'Opt':
        return 0;
      case 'Param':
        throw new Error('Unexpected Param in instantiated rule body');
      case 'Plus':
      case 'Lex':
        return this.heightNoFixpoint(expr.expr);
      case 'Seq': {
        if (expr.factors.length === 1) return this.heightNoFixpoint(expr.factors[0], unit);
        let h = 0;
        for (const f of expr.factors) h = Math.max(h, this.heightNoFixpoint(f));
        return h;
      }
      case 'Alt': {
        let h = Infinity;
        for (const t of expr.terms) h = Math.min(h, this.heightNoFixpoint(t, unit));
        return h;
      }
      case 'Apply': {
        const cost = unit ? 0 : 1;
        if (this.opaqueRules.has(expr.ruleName)) return cost;
        // `heights` stores the min height of the rule *body*.
        const key = applyKey(expr);
        const h = this.heights.get(key);
        if (h !== undefined) return cost + h;
        this.heights.set(key, Infinity);
        this.pending.push(expr);
        return Infinity;
      }
    }
  }
}
