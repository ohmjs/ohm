import fc from 'fast-check';

import {HeightAnalysis} from './analysis.ts';
import {boundedFilter, lazy, preferShrinkingTo} from './combinators.ts';
import {Coverage, TargetHeights, enumerateTargets} from './coverage.ts';
import type {Target} from './coverage.ts';
import {
  applyKey,
  caseInsensitiveString,
  isBuiltInSpace,
  isSyntactic,
  kindOf,
} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';
import {PrefixMatcher, Unknown} from './prefixMatcher.ts';
import {HoistingArbitrary, Mark, concat, render} from './tree.ts';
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

  /**
   * Coverage-guided generation. If true, about half of the inputs are
   * *targeted*: each one is generated to exercise a specific alternative of a
   * specific choice in the grammar (picked uniformly from all reachable
   * alternatives), with the rest of the derivation generated normally. This
   * reaches rarely-used parts of the grammar much more reliably than purely
   * random generation. Default: false.
   */
  targeted?: boolean;

  /** Records which alternatives the generated inputs exercise. See `Coverage`. */
  coverage?: Coverage;

  /**
   * Boundary-biased generation. If true, generation also produces inputs
   * near lexical boundaries, where hand-written parsers often go wrong:
   * - tokens with no whitespace between them (`a+1`, rather than `a + 1`)
   * - tokens that start with something their rule excludes via negative
   *   lookahead, e.g. identifiers like `iffy` or `in2` when the grammar has
   *   `ident = ~keyword ...`, and prefixes of excluded words (`i`, `fo`).
   * Default: false.
   */
  boundary?: boolean;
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
  /**
   * In targeted mode: the derivation generated for the current expression
   * must include the target alternative.
   */
  t?: TargetHeights;
}

const free = (ctx: Ctx): Ctx => (ctx.t ? {r: ctx.r, syn: ctx.syn} : ctx);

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
  private boundary: boolean;
  private forbidden = new Map<string, string[]>();

  /** The coverage targets reachable from the start rule, if needed (see `targets`). */
  private _targets: Target[] | undefined;
  /** For each choice (Alt) with targets, the id of the target for its first alternative. */
  private firstTargetId = new Map<PExpr, number>();
  private marks: Mark[] = [];

  constructor(grammar: GrammarLike, opts: GrammarArbitraryOptions = {}) {
    this.grammar = grammar;
    this.overrides = opts.overrides ?? {};
    this.analysis = new HeightAnalysis(grammar, Object.keys(this.overrides));
    this.matcher = new PrefixMatcher(grammar, this.analysis);
    this.maxIterations = opts.maxIterations ?? DEFAULT_MAX_ITERATIONS;
    this.depthSize = opts.depthSize;
    this.boundary = !!opts.boundary;
    if (opts.targeted || opts.coverage) {
      const startRule = opts.startRule ?? grammar.defaultStartRule;
      if (startRule) this.initTargets(startRule);
    }
  }

  /** The coverage targets (only available with `targeted` or `coverage`). */
  get targets(): Target[] {
    if (!this._targets) throw new Error('Targets were not computed');
    return this._targets;
  }

  private initTargets(startRule: string) {
    const targets = enumerateTargets(this.grammar, this.analysis, this.makeApply(startRule));
    for (const t of targets) {
      if (t.index === 0) this.firstTargetId.set(t.alt, t.id);
      this.marks.push(new Mark(t.id));
    }
    this._targets = targets;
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
    return this.startArb(
      ruleName,
      this.arb(app, {r: h + extraDepth, syn: isSyntactic(ruleName)}, true)
    );
  }

  private startArb(ruleName: string, body: fc.Arbitrary<Frag>): fc.Arbitrary<Frag> {
    // Ohm skips trailing spaces after a syntactic start rule.
    if (!isSyntactic(ruleName)) return body;
    return fc.tuple(body, this.spaces()).map(([b, s]) => concat([b, text(s)]));
  }

  /**
   * An arbitrary that picks a target alternative uniformly at random, and
   * generates a derivation of `ruleName` that includes it.
   */
  targetedArbitrary(ruleName: string, extraDepth = DEFAULT_EXTRA_DEPTH): fc.Arbitrary<Frag> {
    if (!this._targets) this.initTargets(ruleName);
    const app = this.makeApply(ruleName);
    const minHeight = this.analysis.height(app, true);
    const untargeted = this.ruleArbitrary(ruleName, extraDepth);
    const syn = isSyntactic(ruleName);
    const arbs = this.targets.map(target =>
      lazy(() => {
        const heights = new TargetHeights(this.analysis, target);
        const h = heights.height(app, true);
        // Unreachable, e.g. only via an overridden rule. Fall back to normal generation.
        if (!Number.isFinite(h)) return untargeted;
        const r = Math.max(minHeight + extraDepth, h);
        return this.startArb(ruleName, this.arb(app, {r, syn, t: heights}, true));
      })
    );
    return arbs.length === 0 ? untargeted : fc.oneof(...arbs);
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
    if (ctx.t) return this.targetedArb(expr, kind, ctx, unit);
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

  // In targeted mode, only expressions that can contain the target are ever
  // generated (the others have infinite target height).
  private targetedArb(expr: PExpr, kind: string, ctx: Ctx, unit: boolean): fc.Arbitrary<Frag> {
    switch (kind) {
      case 'Lex':
        return this.arb(expr.expr, {...ctx, syn: false});
      case 'Alt':
        return this.alt(expr, ctx, unit);
      case 'Seq': {
        const fs = expr.factors;
        if (fs.length === 1) return this.arb(fs[0], ctx, unit);
        const options: fc.Arbitrary<Frag>[] = fs
          .map((_: PExpr, j: number) => j)
          .filter((j: number) => ctx.t!.seqHeightVia(fs, j) <= ctx.r)
          .map((j: number) => this.seq(fs, ctx, j));
        if (options.length === 1) return options[0];
        return fc.oneof(...options);
      }
      case 'Star':
      case 'Plus':
      case 'Opt': {
        const targeted = this.arb(expr.expr, ctx);
        if (kind === 'Opt') return targeted;
        const others = fc
          .array(this.arb(expr.expr, free(ctx)), {
            maxLength: Math.floor((this.maxIterations - 1) / 2),
            depthIdentifier: this.depthIdentifier,
          })
          .map(concatAll);
        return fc.tuple(others, targeted, others).map(concatAll);
      }
      case 'Apply': {
        const calleeInsertsSpaces = isSyntactic(expr.ruleName);
        const arb = this.apply(expr, unit ? ctx.r : ctx.r - 1, ctx.t);
        return calleeInsertsSpaces ? arb : this.withSpaces(arb, ctx);
      }
    }
    throw new Error(`Internal error: can't target via ${expr}`);
  }

  private token(arb: fc.Arbitrary<string>, ctx: Ctx): fc.Arbitrary<Frag> {
    return this.withSpaces(arb.map(text), ctx);
  }

  private withSpaces(arb: fc.Arbitrary<Frag>, ctx: Ctx): fc.Arbitrary<Frag> {
    if (!ctx.syn) return arb;
    return fc.tuple(this.spaces(), arb).map(([s, f]) => (s === '' ? f : [s, ...f]));
  }

  /** Returns an arbitrary for an application of `app`, with budget `r`. */
  private apply(app: PExpr, r: number, t?: TargetHeights): fc.Arbitrary<Frag> {
    const key = applyKey(app);
    const memoKey = t ? `${key}@${r}#${t.target.id}` : `${key}@${r}`;
    let ans = this.memo.get(memoKey);
    if (!ans) {
      this.apps.set(key, app);
      const override = this.overrides[app.ruleName];
      const syn = isSyntactic(app.ruleName);
      let body: fc.Arbitrary<Frag> = override
        ? override.map(text)
        : lazy(() => this.arb(this.analysis.bodyOf(app), {r, syn, t}, true));
      if (this.boundary && !syn && !override && !t) {
        body = this.withBoundaryCases(app, body);
      }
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
    const firstId = this.firstTargetId.get(expr);
    const mark = (i: number, arb: fc.Arbitrary<Frag>) => {
      if (firstId === undefined) return arb;
      const m = this.marks[firstId + i];
      return arb.map(f => [m, ...f]);
    };

    // Targeted mode, and this is the target: generate the chosen alternative.
    if (ctx.t && ctx.t.target.alt === expr) {
      const i = ctx.t.target.index;
      return mark(i, this.arb(expr.terms[i], free(ctx), unit));
    }

    const heightOf = (term: PExpr) =>
      ctx.t ? ctx.t.height(term, unit) : this.analysis.height(term, unit);
    const candidates: {i: number; h: number}[] = expr.terms
      .map((term: PExpr, i: number) => ({i, h: heightOf(term)}))
      .filter(({h}: {h: number}) => h <= ctx.r);
    if (candidates.length === 0) {
      throw new Error(`Internal error: no viable alternative in ${expr} (budget ${ctx.r})`);
    }
    // Stable sort: simplest alternatives first, so that fast-check biases toward
    // them as depth grows, and shrinks toward them.
    candidates.sort((a, b) => a.h - b.h);
    const arbs = candidates.map(({i}) => mark(i, this.arb(expr.terms[i], ctx, unit)));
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
  // In targeted mode, `targetIndex` is the factor that must contain the target.
  private seq(factors: PExpr[], ctx: Ctx, targetIndex = -1): fc.Arbitrary<Frag> {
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
        run.unshift(this.arb(f, i === targetIndex ? ctx : free(ctx)));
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
    // Usually a single space; sometimes something fancier. Not empty (unless
    // boundary-biased) since that often glues tokens together, making the
    // input invalid. But shrinking always tries the empty string first, so
    // minimal counterexamples are compact.
    const arb = fc.oneof(
      {withCrossShrink: true},
      {arbitrary: fc.constant(' '), weight: 8},
      {arbitrary: fancy, weight: 1},
      {arbitrary: fc.constant(''), weight: this.boundary ? 3 : 0}
    );
    return (this._spaces = preferShrinkingTo(arb, ''));
  }

  /**
   * For a lexical rule that excludes certain words via negative lookahead
   * (e.g., `ident = ~keyword letter alnum*`), sometimes generate tokens that
   * are right on the boundary: an excluded word followed by a valid token
   * (`iffy`), or a proper prefix of an excluded word (`whil`).
   */
  private withBoundaryCases(app: PExpr, body: fc.Arbitrary<Frag>): fc.Arbitrary<Frag> {
    const words = this.forbiddenLiterals(app);
    if (words.length === 0) return body;
    const prefixes = [
      ...new Set(words.flatMap(w => [...w].map((_, k) => w.slice(0, k)).slice(1))),
    ];
    const cases: fc.Arbitrary<string>[] = [
      fc.tuple(fc.constantFrom(...words), body).map(([w, f]) => w + render(f)),
    ];
    if (prefixes.length > 0) cases.push(fc.constantFrom(...prefixes));
    return fc.oneof(
      {withCrossShrink: true},
      {arbitrary: body, weight: 3},
      {arbitrary: fc.oneof(...cases).map(text), weight: 1}
    );
  }

  /** Literal strings that appear inside negative lookaheads in the body of `app`. */
  private forbiddenLiterals(app: PExpr): string[] {
    const key = applyKey(app);
    let ans = this.forbidden.get(key);
    if (ans) return ans;
    const words = new Set<string>();
    const seenApps = new Set<string>();
    const collect = (e: PExpr, inNot: boolean) => {
      switch (kindOf(e)) {
        case 'Terminal':
          if (inNot && typeof e.obj === 'string' && e.obj.length > 0) words.add(e.obj);
          break;
        case 'Alt':
          for (const t of e.terms) collect(t, inNot);
          break;
        case 'Seq':
          for (const f of e.factors) collect(f, inNot);
          break;
        case 'Not':
          collect(e.expr, true);
          break;
        case 'Lookahead':
          if (inNot) collect(e.expr, inNot);
          break;
        case 'Star':
        case 'Plus':
        case 'Opt':
        case 'Lex':
          collect(e.expr, inNot);
          break;
        case 'Apply': {
          if (!inNot) break;
          const k = applyKey(e);
          if (seenApps.has(k) || this.overrides[e.ruleName]) break;
          seenApps.add(k);
          collect(this.analysis.bodyOf(e), true);
          break;
        }
      }
    };
    collect(this.analysis.bodyOf(app), false);
    // Only "words": short separators like `"` or `\` are rarely interesting here.
    ans = [...words].filter(w => /^[\p{L}\p{N}_$]{2,}$/u.test(w)).sort();
    this.forbidden.set(key, ans);
    return ans;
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
  const gen = new GrammarGenerator(grammar, {...opts, startRule});
  let arb = gen.ruleArbitrary(startRule, opts.extraDepth);
  if (opts.targeted) {
    arb = fc.oneof(
      {withCrossShrink: true},
      arb,
      gen.targetedArbitrary(startRule, opts.extraDepth)
    );
  }
  const coverage = opts.coverage;
  coverage?.attach(gen.targets);
  const finish = (frag: Frag) => {
    coverage?.record(frag);
    return render(frag);
  };

  const validOnly = opts.validOnly ?? true;
  if (validOnly === false) return arb.map(finish);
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
  return valid.map(finish);
}
