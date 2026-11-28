import fc from 'fast-check';

import {HeightAnalysis} from './analysis.ts';
import {boundedFilter, lazy, preferShrinkingTo} from './combinators.ts';
import {
  applyKey,
  caseInsensitiveString,
  isBuiltInSpace,
  isSyntactic,
  kindOf,
} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';
import {PrefixMatcher, Unknown} from './prefixMatcher.ts';
import {HoistingArbitrary, concat, render} from './tree.ts';
import type {Frag} from './tree.ts';

export interface GrammarArbitraryOptions {
  /** The rule to generate. Defaults to the grammar's default start rule. */
  startRule?: string;

  /**
   * How many levels of rule application to allow *beyond* the minimum
   * required to derive the start rule. Higher means bigger, deeper inputs.
   * Default: 8.
   */
  extraDepth?: number;

  /** Max number of iterations for `*` and `+`. Default: 4. */
  maxIterations?: number;

  /**
   * Custom arbitraries for specific rules, keyed by rule name. The arbitrary
   * must produce strings that the rule accepts. Useful for rules that are
   * hard to generate from (e.g., because of negative lookahead), or to steer
   * generation toward interesting inputs (e.g., a small pool of identifiers).
   *
   * Overriding `spaces` controls what's inserted between tokens in
   * syntactic rules.
   */
  overrides?: Record<string, fc.Arbitrary<string>>;

  /**
   * If true (the default), every generated string is checked against the
   * grammar (via `grammar.match`), and strings that don't match are
   * discarded. Generation from a PEG is not exact (e.g. ordered choice,
   * greedy repetition, and lookahead can all cause a derivation to produce a
   * string that the grammar rejects), so this guarantees validity.
   *
   * Can also be a custom predicate.
   */
  validOnly?: boolean | ((input: string) => boolean);

  /**
   * Controls how quickly fast-check biases toward the simplest alternative
   * as generation gets deeper. See fast-check's `depthSize`.
   */
  depthSize?: fc.DepthSize;
}

const DEFAULT_EXTRA_DEPTH = 8;
const DEFAULT_MAX_ITERATIONS = 4;
const LOOKAHEAD_ATTEMPTS = 30;
const VALIDITY_ATTEMPTS = 200;

interface Ctx {
  /** Remaining depth budget (in rule applications). */
  r: number;
  /** Whether we're in a syntactic context (i.e., spaces are implicitly skipped). */
  syn: boolean;
}

const concatAll = (frags: Frag[]) => concat(frags);
const text = (s: string): Frag => (s === '' ? [] : [s]);
const constant = (s: string) => fc.constant(text(s));

/** Returns a function that checks whether the grammar accepts a given input. */
export function makeMatchPredicate(
  grammar: GrammarLike,
  startRule: string
): (input: string) => boolean {
  if (typeof grammar.match !== 'function') {
    throw new Error('Grammar has no match method; pass `validOnly: false` or a predicate');
  }
  return input => {
    const r = grammar.match!(input, startRule);
    // ohm-js v17
    if (typeof r.succeeded === 'function') return r.succeeded();
    // ohm-js v18
    if (typeof r.use === 'function') return r.use((r: any) => r.succeeded());
    throw new Error('Unrecognized MatchResult');
  };
}

export class GrammarGenerator {
  readonly grammar: GrammarLike;
  readonly analysis: HeightAnalysis;
  private matcher: PrefixMatcher;
  private overrides: Record<string, fc.Arbitrary<string>>;
  private maxIterations: number;
  private depthIdentifier = fc.createDepthIdentifier();
  private depthSize: fc.DepthSize | undefined;
  private memo = new Map<string, fc.Arbitrary<Frag>>();
  private apps = new Map<string, PExpr>();
  private _spaces: fc.Arbitrary<string> | undefined;
  private _anyChar: fc.Arbitrary<string> | undefined;
  private unicodeTables = new Map<string, number[]>();

  constructor(grammar: GrammarLike, opts: GrammarArbitraryOptions = {}) {
    this.grammar = grammar;
    this.overrides = opts.overrides ?? {};
    this.analysis = new HeightAnalysis(grammar, Object.keys(this.overrides));
    this.matcher = new PrefixMatcher(grammar, this.analysis);
    this.maxIterations = opts.maxIterations ?? DEFAULT_MAX_ITERATIONS;
    this.depthSize = opts.depthSize;
  }

  /**
   * An arbitrary producing derivations of `ruleName`. The derived strings are
   * not necessarily valid (see `validOnly` in `grammarArbitrary`).
   */
  ruleArbitrary(ruleName: string, extraDepth = DEFAULT_EXTRA_DEPTH): fc.Arbitrary<Frag> {
    const app = this.makeApply(ruleName);
    const h = this.analysis.height(app, true);
    if (!Number.isFinite(h)) {
      throw new Error(`Rule '${ruleName}' has no finite derivation`);
    }
    const syn = isSyntactic(ruleName);
    const body = this.arb(app, {r: h + extraDepth, syn}, true);
    // Ohm skips trailing spaces after a syntactic start rule.
    return syn ? fc.tuple(body, this.spaces()).map(([b, s]) => concat([b, text(s)])) : body;
  }

  private makeApply(ruleName: string): PExpr {
    const info = this.grammar.rules[ruleName];
    if (!info) throw new Error(`No rule named '${ruleName}'`);
    if (info.formals.length > 0) {
      throw new Error(`Can't generate from parameterized rule '${ruleName}'`);
    }
    // Find the Apply constructor via any Apply node in the grammar. Simplest:
    // borrow from the built-in rules (`spaces` = Star(Apply('space'))).
    const Apply = this.grammar.rules.spaces.body.expr.constructor;
    return new Apply(ruleName);
  }

  // `unit` means that `expr` is an entire alternative or rule body; see HeightAnalysis.
  private arb(expr: PExpr, ctx: Ctx, unit = false): fc.Arbitrary<Frag> {
    const kind = kindOf(expr);
    switch (kind) {
      case 'any':
        return this.token(this.anyChar(), ctx);
      case 'end':
        return constant('');
      case 'Terminal':
        return this.token(fc.constant(expr.obj), ctx);
      case 'CaseInsensitiveTerminal':
        return this.token(caseInsensitive(caseInsensitiveString(expr)), ctx);
      case 'Range':
        return this.token(range(expr), ctx);
      case 'UnicodeChar':
        return this.token(this.unicodeChar(expr), ctx);
      case 'Lex':
        return this.arb(expr.expr, {...ctx, syn: false});
      case 'Alt':
        return this.alt(expr, ctx, unit);
      case 'Seq':
        if (expr.factors.length === 1) return this.arb(expr.factors[0], ctx, unit);
        return this.seq(expr.factors, ctx);
      case 'Star':
      case 'Plus':
      case 'Opt':
        return this.iter(expr, kind, ctx);
      case 'Not':
      case 'Lookahead':
        // A lookahead that's not inside a sequence. We can't do anything
        // useful locally; leave it to the validity check.
        return constant('');
      case 'Apply': {
        // Ohm skips spaces before *every* application in a syntactic context,
        // but when the callee is itself syntactic, its body will insert spaces
        // before its first token anyway. Skipping them here avoids long runs
        // of leading whitespace through chains of syntactic rules.
        const calleeInsertsSpaces =
          isSyntactic(expr.ruleName) && !this.overrides[expr.ruleName];
        const arb = this.apply(expr, unit ? ctx.r : ctx.r - 1);
        return calleeInsertsSpaces ? arb : this.withSpaces(arb, ctx);
      }
      case 'Param':
        throw new Error('Unexpected Param in instantiated rule body');
    }
  }

  private token(arb: fc.Arbitrary<string>, ctx: Ctx): fc.Arbitrary<Frag> {
    return this.withSpaces(arb.map(text), ctx);
  }

  private withSpaces(arb: fc.Arbitrary<Frag>, ctx: Ctx): fc.Arbitrary<Frag> {
    if (!ctx.syn) return arb;
    return fc.tuple(this.spaces(), arb).map(([s, f]) => (s === '' ? f : [s, ...f]));
  }

  /** Returns an arbitrary for an application of `app`, with budget `r`. */
  private apply(app: PExpr, r: number): fc.Arbitrary<Frag> {
    const key = applyKey(app);
    const memoKey = `${key}@${r}`;
    let ans = this.memo.get(memoKey);
    if (!ans) {
      this.apps.set(key, app);
      const override = this.overrides[app.ruleName];
      const body: fc.Arbitrary<Frag> = override
        ? override.map(text)
        : lazy(() =>
            this.arb(this.analysis.bodyOf(app), {r, syn: isSyntactic(app.ruleName)}, true)
          );
      ans = new HoistingArbitrary(key, body, this.canReplace);
      this.memo.set(memoKey, ans);
    }
    return ans;
  }

  /** Can a node for rule application `inner` take the place of one for `outer`? */
  private canReplace = (outer: string, inner: string): boolean => {
    const app = this.apps.get(outer);
    return !!app && this.analysis.unitClosure(app).has(inner);
  };

  private alt(expr: PExpr, ctx: Ctx, unit: boolean): fc.Arbitrary<Frag> {
    const candidates: {t: PExpr; h: number}[] = expr.terms
      .map((t: PExpr) => ({t, h: this.analysis.height(t, unit)}))
      .filter(({h}: {h: number}) => h <= ctx.r);
    if (candidates.length === 0) {
      throw new Error(`Internal error: no viable alternative in ${expr} (budget ${ctx.r})`);
    }
    // Stable sort: simplest alternatives first, so that fast-check biases toward
    // them as depth grows, and shrinks toward them.
    candidates.sort((a, b) => a.h - b.h);
    const arbs = candidates.map(({t}) => this.arb(t, ctx, unit));
    if (arbs.length === 1) return arbs[0];
    return fc.oneof(
      {
        withCrossShrink: true,
        depthIdentifier: this.depthIdentifier,
        depthSize: this.depthSize,
      },
      ...arbs
    );
  }

  private iter(expr: PExpr, kind: 'Star' | 'Plus' | 'Opt', ctx: Ctx): fc.Arbitrary<Frag> {
    if (this.analysis.height(expr.expr) > ctx.r) {
      // Only possible for Star/Opt; height(Plus) = height(expr).
      return constant('');
    }
    const elem = this.arb(expr.expr, ctx);
    return fc
      .array(elem, {
        minLength: kind === 'Plus' ? 1 : 0,
        maxLength: kind === 'Opt' ? 1 : this.maxIterations,
        depthIdentifier: this.depthIdentifier,
      })
      .map(concatAll);
  }

  // Sequences are where lookaheads are handled: `~e` followed by more factors
  // is treated as a constraint on the text generated by those factors.
  private seq(factors: PExpr[], ctx: Ctx): fc.Arbitrary<Frag> {
    let tail: fc.Arbitrary<Frag> | undefined;
    let run: fc.Arbitrary<Frag>[] = [];

    const flush = () => {
      const parts = tail ? [...run, tail] : run;
      run = [];
      if (parts.length === 0) return constant('');
      if (parts.length === 1) return parts[0];
      return fc.tuple(...parts).map(concatAll);
    };

    for (let i = factors.length - 1; i >= 0; i--) {
      const f = factors[i];
      const kind = kindOf(f);
      if (kind === 'Not' || kind === 'Lookahead') {
        if (i === factors.length - 1) continue; // Nothing to constrain locally.
        const rest = flush();
        const wantMatch = kind === 'Lookahead';
        tail = boundedFilter(
          rest,
          frag => this.lookaheadOk(f.expr, render(frag), ctx.syn, wantMatch),
          LOOKAHEAD_ATTEMPTS
        );
      } else {
        run.unshift(this.arb(f, ctx));
      }
    }
    return flush();
  }

  private lookaheadOk(expr: PExpr, input: string, syn: boolean, wantMatch: boolean): boolean {
    try {
      return this.matcher.matchesPrefix(expr, input, syn) === wantMatch;
    } catch (e) {
      if (e instanceof Unknown) return true; // Can't tell; let the global check decide.
      throw e;
    }
  }

  /** What to insert before each token in a syntactic context. */
  spaces(): fc.Arbitrary<string> {
    if (this._spaces) return this._spaces;
    if (this.overrides.spaces) return (this._spaces = this.overrides.spaces);

    let fancy: fc.Arbitrary<string>;
    if (isBuiltInSpace(this.grammar) && !this.overrides.space) {
      fancy = fc.constantFrom('  ', '\n', '\t', '\r\n', ' \n\t ');
    } else {
      // The grammar has its own notion of space (e.g., comments): generate
      // from `spaces` itself, with a small budget.
      const app = this.makeApply('spaces');
      const raw = lazy(() =>
        this.arb(app, {r: this.analysis.height(app, true) + 3, syn: false}, true).map(render)
      );
      // Make sure the generated spaces don't swallow whatever comes next (e.g.,
      // a `//` comment with no newline) by checking that, when followed by a
      // typical token, `spaces` consumes exactly the generated text.
      fancy = boundedFilter(raw, s => this.spacesEndCleanly(app, s), LOOKAHEAD_ATTEMPTS);
    }
    // Usually a single space; sometimes something fancier. Never empty during
    // generation (that would often glue tokens together), but shrinking tries
    // the empty string first, so minimal counterexamples are compact.
    const arb = fc.oneof(
      {withCrossShrink: true},
      {arbitrary: fc.constant(' '), weight: 8},
      {arbitrary: fancy, weight: 1}
    );
    return (this._spaces = preferShrinkingTo(arb, ''));
  }

  private spacesEndCleanly(spacesApp: PExpr, s: string): boolean {
    try {
      return this.matcher.matchLength(spacesApp, s + 'x', false) === s.length;
    } catch (e) {
      if (e instanceof Unknown) return true;
      throw e;
    }
  }

  private anyChar(): fc.Arbitrary<string> {
    if (this._anyChar) return this._anyChar;
    // Printable ASCII, arranged so that shrinking goes toward 'a'.
    const printable = fc
      .integer({min: 0, max: 94})
      .map(i => String.fromCharCode(0x20 + ((i + 65) % 95)));
    const special = fc.constantFrom('\n', '\t', '\r', '\0', 'é', ' ', '😀');
    return (this._anyChar = fc.oneof(
      {withCrossShrink: true},
      {arbitrary: printable, weight: 8},
      {arbitrary: special, weight: 1},
      {arbitrary: fc.string({unit: 'grapheme', minLength: 1, maxLength: 1}), weight: 1}
    ));
  }

  private unicodeChar(expr: PExpr): fc.Arbitrary<string> {
    const key = expr.categoryOrProp;
    let table = this.unicodeTables.get(key);
    if (!table) {
      table = [];
      const re: RegExp = expr.pattern;
      for (let cp = 0; cp <= 0x2ffff; cp++) {
        if (cp >= 0xd800 && cp <= 0xdfff) continue;
        if (re.test(String.fromCodePoint(cp))) table.push(cp);
      }
      this.unicodeTables.set(key, table);
    }
    const t = table;
    if (t.length === 0) throw new Error(`No characters match \\p{${key}}`);
    // Mostly pick ASCII matches (or the first few, if there are none), which
    // keeps things readable; shrinks toward the lowest code point.
    const numAscii = t.filter(cp => cp < 0x80).length;
    const low = fc.integer({min: 0, max: (numAscii || Math.min(32, t.length)) - 1});
    const all = fc.integer({min: 0, max: t.length - 1});
    return fc
      .oneof({withCrossShrink: true}, {arbitrary: low, weight: 4}, {arbitrary: all, weight: 1})
      .map(i => String.fromCodePoint(t[i]));
  }
}

function range(expr: PExpr): fc.Arbitrary<string> {
  const from = expr.from.codePointAt(0)!;
  const to = expr.to.codePointAt(0)!;
  return fc.integer({min: from, max: to}).map(cp => String.fromCodePoint(cp));
}

function caseInsensitive(str: string): fc.Arbitrary<string> {
  return fc
    .array(fc.boolean(), {minLength: str.length, maxLength: str.length})
    .map(flips => [...str].map((c, i) => (flips[i] ? swapCase(c) : c)).join(''));
}

function swapCase(c: string): string {
  const u = c.toUpperCase();
  return u === c ? c.toLowerCase() : u;
}

/**
 * Returns a fast-check arbitrary that generates strings in the language
 * described by `grammar` (starting from `opts.startRule`, or the grammar's
 * default start rule).
 */
export function grammarArbitrary(
  grammar: GrammarLike,
  opts: GrammarArbitraryOptions = {}
): fc.Arbitrary<string> {
  const startRule = opts.startRule ?? grammar.defaultStartRule;
  if (!startRule) {
    throw new Error('Grammar has no default start rule; please specify `startRule`');
  }
  const gen = new GrammarGenerator(grammar, opts);
  const arb = gen.ruleArbitrary(startRule, opts.extraDepth);

  const validOnly = opts.validOnly ?? true;
  if (validOnly === false) return arb.map(render);
  const pred =
    typeof validOnly === 'function' ? validOnly : makeMatchPredicate(grammar, startRule);
  const valid = boundedFilter(
    arb,
    frag => pred(render(frag)),
    VALIDITY_ATTEMPTS,
    () => {
      throw new Error(
        `Couldn't generate a valid input for '${startRule}' in ${VALIDITY_ATTEMPTS} attempts. ` +
          'Consider providing `overrides` for rules that are hard to generate from.'
      );
    }
  );
  return valid.map(render);
}
