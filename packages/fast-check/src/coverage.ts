import type {HeightAnalysis, Target} from './analysis.ts';
import {applyKey, kindOf} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';
import {forEachMark} from './tree.ts';
import type {Frag} from './tree.ts';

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

/** Alternatives that are rarely interesting: in built-in rules, or character ranges. */
export function isMinor(t: Target): boolean {
  return t.builtIn || t.characterRange;
}

const MAX_LABEL = 40;
function label(expr: PExpr): string {
  const s = kindOf(expr) === 'Apply' ? expr.ruleName : expr.toString();
  return s.length > MAX_LABEL ? s.slice(0, MAX_LABEL - 1) + '…' : s;
}

/**
 * Calls `f` for every expression reachable from `root`, along with the rule
 * application whose body it's in. Lookaheads are skipped, since we don't
 * generate from them.
 */
function forEachReachable(
  analysis: HeightAnalysis,
  root: PExpr,
  f: (expr: PExpr, ruleKey: string, ruleName: string) => void
) {
  const seenKeys = new Set<string>();
  const work: PExpr[] = [root];
  const visit = (expr: PExpr, ruleKey: string, ruleName: string) => {
    f(expr, ruleKey, ruleName);
    switch (kindOf(expr)) {
      case 'Alt':
        for (const t of expr.terms) visit(t, ruleKey, ruleName);
        break;
      case 'Seq':
        for (const fac of expr.factors) visit(fac, ruleKey, ruleName);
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
}

/** Finds every alternative of every choice (`|`) reachable from `root`. */
export function enumerateTargets(
  grammar: GrammarLike,
  analysis: HeightAnalysis,
  root: PExpr
): Target[] {
  const targets: Target[] = [];
  forEachReachable(analysis, root, (expr, ruleKey, ruleName) => {
    if (kindOf(expr) !== 'Alt' || expr.terms.length < 2) return;
    expr.terms.forEach((t: PExpr, index: number) => {
      targets.push({
        id: targets.length,
        rule: ruleKey,
        alternative: label(t),
        builtIn: isBuiltInRule(grammar, ruleName),
        characterRange: kindOf(t) === 'Range',
        alt: expr,
        index,
      });
    });
  });
  return targets;
}

/**
 * Finds the places reachable from `root` where the grammar imposes a
 * constraint that a hand-written parser might get wrong, as mutation targets
 * (see `Target`): every `e+` (at least one), and every `~e` (not e).
 */
export function enumerateMutationSites(
  grammar: GrammarLike,
  analysis: HeightAnalysis,
  root: PExpr
): Target[] {
  const sites: Target[] = [];
  const add = (
    rule: string,
    ruleName: string,
    expr: PExpr,
    label: string,
    index: number,
    mutation: Target['mutation']
  ) =>
    sites.push({
      id: sites.length,
      rule,
      alternative: label,
      builtIn: isBuiltInRule(grammar, ruleName),
      characterRange: false,
      alt: expr,
      index,
      mutation,
    });
  const inSeq = new Set<PExpr>();
  forEachReachable(analysis, root, (expr, ruleKey, ruleName) => {
    switch (kindOf(expr)) {
      case 'Plus':
        add(ruleKey, ruleName, expr, `${expr} (none)`, -1, 'emptyPlus');
        break;
      case 'Seq':
        expr.factors.forEach((f: PExpr, j: number) => {
          if (kindOf(f) !== 'Not') return;
          inSeq.add(f);
          add(ruleKey, ruleName, expr, `${f} (violated)`, j, 'violateNot');
        });
        break;
      case 'Not':
        // Lookaheads that aren't in a sequence (rare).
        if (!inSeq.has(expr))
          add(ruleKey, ruleName, expr, `${expr} (violated)`, -1, 'violateNot');
        break;
    }
  });
  return sites;
}

export interface CoverageSummary {
  total: number;
  covered: number;
  uncovered: Target[];
}

/**
 * Tracks which alternatives were exercised by generated inputs. Pass one to
 * `grammarArbitraryWith` via the `coverage` option, run your tests, then call
 * `summary()` or `format()`.
 *
 * Note that this measures the derivations the generator *intended*; PEG
 * semantics (e.g. ordered choice) mean that, occasionally, the grammar
 * parses an input differently.
 */
export class Coverage {
  private _targets: Target[] = [];
  private hits: number[] = [];

  /** Called by `grammarArbitraryWith`. */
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

  /**
   * By default, alternatives in built-in rules and character ranges are
   * left out (see `isMinor`); pass `includeAll: true` to include them.
   */
  summary({includeAll = false} = {}): CoverageSummary {
    const ts = this._targets.filter(t => includeAll || !isMinor(t));
    const uncovered = ts.filter(t => this.hits[t.id] === 0);
    return {total: ts.length, covered: ts.length - uncovered.length, uncovered};
  }

  format(opts: {includeAll?: boolean} = {}): string {
    const {total, covered, uncovered} = this.summary(opts);
    const pct = total === 0 ? 100 : (100 * covered) / total;
    const lines = [`Covered ${covered}/${total} alternatives (${pct.toFixed(1)}%)`];
    for (const t of uncovered) lines.push(`  not covered: ${t.rule} → ${t.alternative}`);
    return lines.join('\n');
  }
}
