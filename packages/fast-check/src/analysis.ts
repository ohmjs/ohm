import {applyKey, instantiateBody, kindOf} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';

/**
 * A least-fixpoint computation of a "height" for every rule application.
 * Subclasses define the height of each kind of expression, and call
 * `appHeight` for applications.
 */
abstract class FixpointHeights {
  private heights = new Map<string, number>();
  private pending: PExpr[] = [];
  private apps: PExpr[] = [];

  abstract bodyOf(app: PExpr): PExpr;
  protected abstract heightOf(expr: PExpr, unit: boolean): number;

  /**
   * Min height of `expr`. `unit` indicates that `expr` is an entire
   * alternative or rule body (see `HeightAnalysis`).
   */
  height(expr: PExpr, unit = false): number {
    return this.settled(() => this.heightOf(expr, unit));
  }

  /** Evaluates `f`, first solving for any rule applications it depends on. */
  protected settled(f: () => number): number {
    const h = f();
    if (this.pending.length === 0) return h;
    this.solve();
    return f();
  }

  protected appHeight(app: PExpr, unit: boolean): number {
    const key = applyKey(app);
    const h = this.heights.get(key);
    if (h === undefined) {
      this.heights.set(key, Infinity);
      this.pending.push(app);
      return Infinity;
    }
    // Unit applications are free; others cost one level.
    return (unit ? 0 : 1) + h;
  }

  private solve() {
    let changed = true;
    while (changed) {
      changed = false;
      // Evaluating a body can discover new applications.
      this.apps.push(...this.pending.splice(0));
      for (const app of this.apps) {
        const key = applyKey(app);
        const h = this.heightOf(this.bodyOf(app), true);
        if (h < this.heights.get(key)!) {
          this.heights.set(key, h);
          changed = true;
        }
      }
      if (this.pending.length > 0) changed = true;
    }
  }
}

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
export class HeightAnalysis extends FixpointHeights {
  readonly grammar: GrammarLike;
  readonly opaqueRules: Set<string>;
  private unitClosures = new Map<string, Set<string>>();
  private bodies = new Map<string, PExpr>();

  constructor(grammar: GrammarLike, opaqueRules: Iterable<string> = []) {
    super();
    this.grammar = grammar;
    this.opaqueRules = new Set(opaqueRules);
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

  protected heightOf(expr: PExpr, unit: boolean): number {
    switch (kindOf(expr)) {
      case 'Plus':
      case 'Lex':
        return this.heightOf(expr.expr, false);
      case 'Seq': {
        if (expr.factors.length === 1) return this.heightOf(expr.factors[0], unit);
        let h = 0;
        for (const f of expr.factors) h = Math.max(h, this.heightOf(f, false));
        return h;
      }
      case 'Alt': {
        let h = Infinity;
        for (const t of expr.terms) h = Math.min(h, this.heightOf(t, unit));
        return h;
      }
      case 'Apply':
        if (this.opaqueRules.has(expr.ruleName)) return unit ? 0 : 1;
        return this.appHeight(expr, unit);
      case 'Param':
        throw new Error('Unexpected Param in instantiated rule body');
      default:
        // Terminals, ranges, lookaheads, `*` and `?`: no rule applications needed.
        return 0;
    }
  }
}
