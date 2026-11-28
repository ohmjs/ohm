import type {HeightAnalysis} from './analysis.ts';
import {applyKey, kindOf} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';
import {forEachMark} from './tree.ts';
import type {Frag} from './tree.ts';

/** A coverage target: a particular alternative of a particular choice in the grammar. */
export interface Target {
  readonly id: number;
  /** The rule application whose body contains the choice, e.g. `PriExp`. */
  readonly rule: string;
  /** The alternative, e.g. `PriExp_paren` or `"+"`. */
  readonly alternative: string;
  /** True if the rule is one of Ohm's built-in rules (e.g. `alnum`, `ListOf`). */
  readonly builtIn: boolean;
  /** The choice expression (an Alt) and the index of the alternative. */
  readonly alt: PExpr;
  readonly index: number;
}

const BUILT_IN_RULE_NAMES = new Set([
  'alnum',
  'letter',
  'digit',
  'hexDigit',
  'ListOf',
  'NonemptyListOf',
  'EmptyListOf',
  'listOf',
  'nonemptyListOf',
  'emptyListOf',
  'applySyntactic',
  'any',
  'end',
  'caseInsensitive',
  'lower',
  'upper',
  'unicodeLtmo',
  'spaces',
  'space',
]);

/** Returns true if `ruleName` is defined (not just overridden) by Ohm's BuiltInRules. */
export function isBuiltInRule(grammar: GrammarLike, ruleName: string): boolean {
  let g: any = grammar;
  if (g.superGrammar === undefined) return BUILT_IN_RULE_NAMES.has(ruleName);
  while (g) {
    if (Object.prototype.hasOwnProperty.call(g.rules, ruleName))
      return g.name === 'BuiltInRules';
    g = g.superGrammar;
  }
  return false;
}

const MAX_LABEL = 40;
function label(expr: PExpr): string {
  const s = kindOf(expr) === 'Apply' ? expr.ruleName : expr.toString();
  return s.length > MAX_LABEL ? s.slice(0, MAX_LABEL - 1) + '…' : s;
}

/**
 * Finds every alternative of every choice (`|`) reachable from `root`.
 * Choices inside lookaheads are skipped, since we don't generate from them.
 */
export function enumerateTargets(
  grammar: GrammarLike,
  analysis: HeightAnalysis,
  root: PExpr
): Target[] {
  const targets: Target[] = [];
  const seenKeys = new Set<string>();
  const work: PExpr[] = [root];

  const visit = (expr: PExpr, ruleKey: string, ruleName: string) => {
    switch (kindOf(expr)) {
      case 'Alt':
        if (expr.terms.length > 1) {
          expr.terms.forEach((t: PExpr, index: number) => {
            targets.push({
              id: targets.length,
              rule: ruleKey,
              alternative: label(t),
              builtIn: isBuiltInRule(grammar, ruleName),
              alt: expr,
              index,
            });
          });
        }
        for (const t of expr.terms) visit(t, ruleKey, ruleName);
        break;
      case 'Seq':
        for (const f of expr.factors) visit(f, ruleKey, ruleName);
        break;
      case 'Star':
      case 'Plus':
      case 'Opt':
      case 'Lex':
        visit(expr.expr, ruleKey, ruleName);
        break;
      case 'Apply':
        if (!analysis.opaqueRules.has(expr.ruleName)) work.push(expr);
        break;
    }
  };

  while (work.length > 0) {
    const app = work.pop()!;
    const key = applyKey(app);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    visit(analysis.bodyOf(app), key, app.ruleName);
  }
  return targets;
}

/**
 * Like `HeightAnalysis`, but computes the min height of a derivation that
 * *includes* a specific target alternative (Infinity if there's none).
 * This is what drives targeted generation.
 */
export class TargetHeights {
  readonly target: Target;
  private base: HeightAnalysis;
  private heights = new Map<string, number>();
  private pending: PExpr[] = [];

  constructor(base: HeightAnalysis, target: Target) {
    this.base = base;
    this.target = target;
  }

  height(expr: PExpr, unit = false): number {
    const h = this.heightNoFixpoint(expr, unit);
    if (this.pending.length > 0) {
      this.solve();
      return this.heightNoFixpoint(expr, unit);
    }
    return h;
  }

  private solve() {
    const apps: PExpr[] = [];
    let changed = true;
    while (changed) {
      changed = false;
      apps.push(...this.pending.splice(0));
      for (const app of apps) {
        const key = applyKey(app);
        const h = this.heightNoFixpoint(this.base.bodyOf(app), true);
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
      case 'Alt': {
        if (expr === this.target.alt) {
          return this.base.height(expr.terms[this.target.index], unit);
        }
        let h = Infinity;
        for (const t of expr.terms) h = Math.min(h, this.heightNoFixpoint(t, unit));
        return h;
      }
      case 'Seq': {
        const fs = expr.factors;
        if (fs.length === 1) return this.heightNoFixpoint(fs[0], unit);
        return Math.min(...fs.map((_: PExpr, j: number) => this.seqVia(fs, j)));
      }
      case 'Star':
      case 'Plus':
      case 'Opt':
      case 'Lex':
        return this.heightNoFixpoint(expr.expr);
      case 'Apply': {
        if (this.base.opaqueRules.has(expr.ruleName)) return Infinity;
        const key = applyKey(expr);
        const h = this.heights.get(key);
        if (h !== undefined) return (unit ? 0 : 1) + h;
        this.heights.set(key, Infinity);
        this.pending.push(expr);
        return Infinity;
      }
      default:
        return Infinity;
    }
  }

  /** Height of a sequence whose j-th factor carries the target. */
  seqHeightVia(factors: PExpr[], j: number): number {
    const h = this.seqVia(factors, j);
    if (this.pending.length > 0) {
      this.solve();
      return this.seqVia(factors, j);
    }
    return h;
  }

  private seqVia(factors: PExpr[], j: number): number {
    let h = this.heightNoFixpoint(factors[j]);
    if (!Number.isFinite(h)) return h;
    factors.forEach((f, k) => {
      if (k !== j) h = Math.max(h, this.base.height(f));
    });
    return h;
  }
}

export interface CoverageSummary {
  total: number;
  covered: number;
  uncovered: Target[];
}

/**
 * Tracks which alternatives were exercised by generated inputs. Pass one to
 * `grammarArbitrary` via the `coverage` option, run your tests, then call
 * `summary()` or `format()`.
 *
 * Note that this measures the derivations the generator *intended*; PEG
 * semantics (e.g. ordered choice) mean that, occasionally, the grammar
 * parses an input differently.
 */
export class Coverage {
  private _targets: Target[] = [];
  private hits: number[] = [];

  /** Called by `grammarArbitrary`. */
  attach(targets: Target[]) {
    this._targets = targets;
    this.hits = new Array(targets.length).fill(0);
  }

  get targets(): readonly Target[] {
    return this._targets;
  }

  record(frag: Frag) {
    forEachMark(frag, id => this.hits[id]++);
  }

  hitCount(target: Target): number {
    return this.hits[target.id];
  }

  summary({includeBuiltIns = false} = {}): CoverageSummary {
    const ts = this._targets.filter(t => includeBuiltIns || !t.builtIn);
    const uncovered = ts.filter(t => this.hits[t.id] === 0);
    return {total: ts.length, covered: ts.length - uncovered.length, uncovered};
  }

  format(opts: {includeBuiltIns?: boolean} = {}): string {
    const {total, covered, uncovered} = this.summary(opts);
    const pct = total === 0 ? 100 : (100 * covered) / total;
    const lines = [`Covered ${covered}/${total} alternatives (${pct.toFixed(1)}%)`];
    for (const t of uncovered) lines.push(`  not covered: ${t.rule} → ${t.alternative}`);
    return lines.join('\n');
  }
}
