import {
  applyKey,
  grammarAlphabet,
  kindOf,
  makeApply,
  makeMatchPredicate,
  plainSpace,
} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';
import {ShortestStrings, firstMatch} from './shortest.ts';

/** Lengths on either side of the sizes that chunks, buffers, and stacks tend to have. */
export const STRESS_LENGTHS = [7, 8, 9, 15, 16, 17, 31, 32, 33, 63, 64, 65, 129];

/** How deep to nest (or how many times to repeat a left-recursive rule). */
const STRESS_DEPTHS = [17, 33, 65, 129];

/** We only use a depth if Ohm can match an input that's this many times deeper. */
const DEPTH_MARGIN = 3;

/** For variants of a repeated element: how many other elements come before it. */
const MAX_OFFSET = 17;

/**
 * Characters that are easily mishandled by code that's optimised for ASCII. The
 * first few look like `"`, `\`, `'`, a line break, and a space when truncated to
 * 7 or 8 bits. The others have 2, 3, and 4 bytes in UTF-8.
 */
export const WIDE_CHARS = [
  '\u0122',
  '\u015C',
  '\u0127',
  '\u010A',
  '\u0120',
  '\u00E9',
  '\u20AC',
  '\u{1F600}',
];

const isWord = (s: unknown) => typeof s === 'string' && /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(s);

/** Where a rule was applied: what comes before and after it, in a short input. */
interface Context {
  key: string;
  /** Whether the rule is syntactic. */
  syn: boolean;
  pre: string;
  post: string;
}

/** A rule application, in a context where we could visit it. */
interface Place {
  app: PExpr;
  context: Context;
  /** The contexts of the rules that this one is nested in. */
  path: Context[];
}

/**
 * The length of a place's context. Inside a token, it's that of the token's context, since
 * a longer token isn't any worse: e.g. `1.0e0` makes a better test of digits than `1`.
 */
const lengthOf = ({context, path}: Place) => {
  const {pre, post} = path.find(c => !c.syn) ?? context;
  return pre.length + post.length;
};

/** Removes and returns the place with the shortest context (the first one, if there's a tie). */
function takeShortest(places: Place[]): Place {
  let best = 0;
  places.forEach((p, i) => {
    if (lengthOf(p) < lengthOf(places[best])) best = i;
  });
  return places.splice(best, 1)[0];
}

/**
 * Other contexts for a place, shortest first. They come from moving one of the rules that
 * it's nested in to another place where that rule appears.
 */
function otherPlaces({app, context, path}: Place, placesByKey: Map<string, Place[]>): Place[] {
  const ans: Place[] = [];
  path.forEach((from, i) => {
    for (const {context: to, path: outer} of placesByKey.get(from.key)!) {
      const move = (c: Context): Context => ({
        ...c,
        pre: to.pre + c.pre.slice(from.pre.length),
        post: c.post.slice(0, c.post.length - from.post.length) + to.post,
      });
      ans.push({app, context: move(context), path: [...outer, ...path.slice(i).map(move)]});
    }
  });
  return ans.sort((a, b) => lengthOf(a) - lengthOf(b));
}

/**
 * Generates a deterministic set of inputs, by varying one place in the grammar at
 * a time. It walks the grammar from the start rule, keeping track of a short
 * context: what goes before and after the current place, to make a complete
 * input. In each place, it produces:
 *
 * - **Typical inputs**: try alternatives in different syntactic contexts, and
 *   zero, one, and two repetitions. Inspired by context-dependent branch
 *   coverage (Lämmel, "Grammar testing", 2001).
 * - **Violated constraints**: zero repetitions for `e+`, and what `~e` excludes.
 *   This is grammar-based mutation testing (e.g. Offutt, Ammann & Liu, "Mutation
 *   testing implements grammar-based testing", 2006).
 * - **Whitespace variants**: nothing, a line break, or a comment between tokens.
 *   Grammars often encode line-sensitive rules (like automatic semicolon
 *   insertion) and token boundaries there.
 * - **Words** from the grammar (e.g. keywords) in place of other tokens.
 * - **Stress inputs** target common parser optimizations, such as scanning
 *   several characters at a time or assuming ASCII input.
 *
 * Examples can be valid or invalid. Ohm determines the expected result.
 * When possible, start with a short input in which Ohm actually applies
 * the rule. This helps isolate the effect of each variation.
 */
export function grammarExamples(
  grammar: GrammarLike,
  opts: {startRule?: string} = {}
): string[] {
  const startRule = opts.startRule ?? grammar.defaultStartRule;
  if (!startRule) {
    throw new Error('Grammar has no default start rule; please specify `startRule`');
  }
  const result = analyze(grammar, startRule);
  if (result.examples) return result.examples;
  const {inputs, nested} = result;
  const accepts = makeMatchPredicate(grammar, startRule);
  // Leave out inputs that are too deep for Ohm itself (a stack overflow), with a wide
  // margin: building an AST can take more of the stack than matching, and how much is
  // available for each call varies.
  for (const nest of nested) {
    const fits = (depth: number) => !overflows(accepts, nest(DEPTH_MARGIN * depth));
    const max = [...STRESS_DEPTHS].reverse().find(fits) ?? 0;
    for (const depth of STRESS_DEPTHS) {
      if (depth <= max) inputs.add(nest(depth));
    }
  }
  // Shortest first, since these aren't shrunk when one fails.
  result.examples = [...inputs].sort((a, b) => a.length - b.length);
  return result.examples;
}

/** An alternative of a choice, and what goes before and after it to make a complete input. */
export interface AlternativeInContext {
  expr: PExpr;
  pre: string;
  post: string;
  /** Whether it's in a syntactic context (i.e., spaces are implicitly skipped). */
  syn: boolean;
}

/** Alternatives and the short contexts found during example generation. */
export function alternativesInContext(
  grammar: GrammarLike,
  startRule: string
): AlternativeInContext[] {
  return analyze(grammar, startRule).alternatives;
}

type Analysis = ReturnType<typeof walk> & {examples?: string[]};
const cache = new WeakMap<GrammarLike, Map<string, Analysis>>();

function analyze(grammar: GrammarLike, startRule: string): Analysis {
  let byRule = cache.get(grammar);
  if (!byRule) cache.set(grammar, (byRule = new Map()));
  let result = byRule.get(startRule);
  if (!result) byRule.set(startRule, (result = walk(grammar, startRule)));
  return result;
}

/** Choose one context per rule application. Visiting a rule discovers more places. */
function visitContexts(
  start: PExpr,
  isUsed: (place: Place) => boolean,
  visit: (place: Place, addPlace: (p: Place) => void) => void
) {
  const seen = new Set<string>();
  const queue: Place[] = [];
  const placesByKey = new Map<string, Place[]>();
  const addPlace = (place: Place) => {
    const {key} = place.context;
    if (!placesByKey.has(key)) placesByKey.set(key, []);
    placesByKey.get(key)!.push(place);
    if (!seen.has(key)) queue.push(place);
  };
  const context = {key: applyKey(start), syn: start.isSyntactic(), pre: '', post: ''};
  addPlace({app: start, context, path: []});

  // Try known contexts first, shortest first. If none exercise the rule,
  // move an enclosing rule to another context. As a last resort, visit the
  // rule anyway: its children may still yield useful examples.
  const retry: Place[] = [];
  const fallback: Place[] = [];
  for (;;) {
    const places = [queue, retry, fallback].find(ps => ps.length > 0);
    if (!places) return;
    let place = takeShortest(places);
    if (seen.has(place.context.key)) continue;
    if (places === queue && !isUsed(place)) {
      retry.push(place);
      continue;
    }
    if (places === retry) {
      const other = otherPlaces(place, placesByKey).find(isUsed);
      if (!other) {
        fallback.push(place);
        continue;
      }
      place = other;
    }
    seen.add(place.context.key);
    visit(place, addPlace);
  }
}

function walk(grammar: GrammarLike, startRule: string) {
  const start = makeApply(grammar, startRule);
  const syn = start.isSyntactic();
  const gap = plainSpace(grammar);
  const shortest = new ShortestStrings(grammar, gap);
  const get = (e: PExpr, syn: boolean) => shortest.get(e, syn) ?? '';
  const accepts = makeMatchPredicate(grammar, startRule);
  const isSpace = makeMatchPredicate(grammar, 'spaces');
  const gaps = ['', '\n', ...shortComments(shortest, makeApply(grammar, 'spaces'), isSpace)];
  const words = grammarAlphabet(grammar).filter(isWord);

  const inputs = new Set<string>();
  const alternatives: AlternativeInContext[] = [];
  // Leading spaces are skipped anyway (for a syntactic start rule).
  const strip = (s: string) => (gap && syn && s.startsWith(gap) ? s.slice(gap.length) : s);
  const emit = (s: string) => inputs.add(strip(s));

  /** Emits an input, and variants of the whitespace in (and right after) `s`. */
  const emitTypical = (pre: string, s: string, post: string) => {
    emit(pre + s + post);
    if (!gap) return;
    const end = pre.length + s.length;
    const input = pre + s + post;
    for (let i = input.indexOf(gap, pre.length); i >= 0 && i <= end; ) {
      for (const g of gaps) emit(input.slice(0, i) + g + input.slice(i + gap.length));
      i = input.indexOf(gap, i + gap.length);
    }
  };

  // Each kind of nesting: a function that returns an input with a given depth.
  const nested: ((depth: number) => string)[] = [];

  /**
   * Is the rule really used there? The grammar may reject the input, or parse it in
   * another way: e.g. in JavaScript, `{ }` is a block, not an object literal.
   */
  const parse = applicationsFinder(grammar, startRule);
  const isUsed = ({app, context, path}: Place): boolean => {
    const {pre, post} = context;
    const input = strip(pre + get(app, false) + post);
    // We only look for applications that aren't inside a token.
    const outer = path.at(-1);
    const inToken = outer !== undefined && !outer.syn;
    if (!parse || inToken) return accepts(input);
    const content = get(app, false);
    const end = input.length - post.length;
    const start = end - content.length;
    // Its node starts after any space. (And ends there too, if there's nothing else.)
    const isNear = (i: number, pos: number) => i >= pos && i <= pos + gap.length;
    return !!parse(input)?.some(
      a =>
        a.rule === app.ruleName &&
        isNear(a.start, start) &&
        (a.end === end || (content === '' && isNear(a.end, end)))
    );
  };

  emitTypical('', get(start, false), '');
  visitContexts(start, isUsed, ({app, context, path: outerPath}, addPlace) => {
    const path = [...outerPath, context];
    const visit = (expr: PExpr, pre: string, post: string, syn: boolean) => {
      const before = pre + shortest.gapBefore(expr, syn);
      switch (kindOf(expr)) {
        case 'Alt':
          for (const t of withoutMinorRanges(expr.terms)) {
            alternatives.push({expr: t, pre, post, syn});
            emitTypical(pre, get(t, syn), post);
            visit(t, pre, post, syn);
          }
          break;
        case 'Seq': {
          const parts: string[] = expr.factors.map((f: PExpr) => get(f, syn));
          const join = (i: number, j?: number) => parts.slice(i, j).join('');
          expr.factors.forEach((f: PExpr, i: number) => {
            const left = pre + join(0, i);
            if (kindOf(f) === 'Not') {
              // What's excluded, instead of what comes next, and before it.
              for (const v of variants(shortest, f.expr)) {
                for (const j of [i + 1, i + 2]) emit(left + v + join(j) + post);
              }
            } else {
              // A line break, even where the grammar doesn't skip spaces.
              if (syn && i > 0) emit(`${left}\n${join(i)}${post}`);
              visit(f, left, join(i + 1) + post, syn);
            }
          });
          break;
        }
        case 'Star':
        case 'Plus':
        case 'Opt': {
          const elem = get(expr.expr, syn);
          for (const n of [0, 1, 2]) emitTypical(pre, elem.repeat(n), post);
          if (kindOf(expr) !== 'Opt') {
            for (const n of STRESS_LENGTHS) emit(pre + elem.repeat(n) + post);
            for (const v of syn ? [] : variants(shortest, expr.expr)) {
              for (let n = 0; n <= MAX_OFFSET; n++) emit(pre + elem.repeat(n) + v + post);
            }
          }
          visit(expr.expr, pre, post, syn);
          break;
        }
        case 'Lex':
          visit(expr.expr, pre, post, false);
          break;
        case 'any':
          for (const c of WIDE_CHARS) emit(before + c + post);
          break;
        case 'Range':
          // Try the characters just outside the range to catch off-by-one errors.
          if (expr.from > '\0' && expr.to < '\x7f') {
            emit(before + String.fromCharCode(expr.from.charCodeAt(0) - 1) + post);
            emit(before + String.fromCharCode(expr.to.charCodeAt(0) + 1) + post);
          }
          break;
        case 'Terminal':
          for (const w of similarWords(expr.obj)) emit(before + w + post);
          break;
        case 'Apply': {
          if (syn && isToken(shortest, expr)) {
            for (const w of words) emit(pre + gap + w + post);
          }
          const key = applyKey(expr);
          if (syn) {
            // We only visit a rule once, but its alternatives may interact with this context.
            const body = shortest.bodyOf(expr);
            const bodySyn = expr.isSyntactic();
            const terms = kindOf(body) === 'Alt' ? withoutMinorRanges(body.terms) : [];
            for (const t of terms) emit(before + get(t, bodySyn) + post);
          }
          const outer = path.find(c => c.key === key);
          const context = {key, syn: expr.isSyntactic(), pre: before, post};
          addPlace({app: expr, context, path});
          if (!outer) break;
          // Recursion: repeat what's around the inner application, inside the outer one.
          const left = before.slice(outer.pre.length);
          const right = post.slice(0, post.length - outer.post.length);
          if (left + right === '') break;
          const nest = (n: number) =>
            strip(
              outer.pre + left.repeat(n) + get(expr, false) + right.repeat(n) + outer.post
            );
          nested.push(nest);
          break;
        }
        // Nothing to do for `end`, `\p{...}`, and lookaheads.
      }
    };

    visit(shortest.bodyOf(app), context.pre, context.post, context.syn);
  });
  if (syn) {
    const input = get(start, false);
    for (const space of [' ', '\n'].filter(isSpace)) {
      for (const n of STRESS_LENGTHS) {
        emit(space.repeat(n) + strip(input));
        emit(input + space.repeat(n));
      }
    }
  }
  return {inputs, nested, alternatives};
}

/** An application of a rule in a parse, and the part of the input that it matched. */
interface Application {
  rule: string;
  start: number;
  end: number;
}

/**
 * Returns a function that parses an input, and returns every rule application in the
 * parse tree, except for those inside a token; or null if the input doesn't match.
 */
export function applicationsFinder(
  grammar: GrammarLike,
  startRule: string
): ((input: string) => Application[] | null) | undefined {
  const g: any = grammar;
  if (typeof g.createSemantics !== 'function') return undefined;
  const all = (nodes: any[]): Application[] => nodes.flatMap(n => n.applications());
  const semantics = g.createSemantics().addOperation('applications', {
    _nonterminal(this: any, ...children: any[]) {
      const {startIdx: start, endIdx: end} = this.source;
      const app = {rule: this.ctorName, start, end};
      return this.isSyntactic() ? [app, ...all(children)] : [app];
    },
    _iter: (...children: any[]) => all(children),
    _terminal: () => [],
  });
  return input => {
    const m = g.match(input, startRule);
    return m.succeeded() ? semantics(m).applications() : null;
  };
}

function overflows(accepts: (s: string) => boolean, input: string): boolean {
  try {
    accepts(input);
    return false;
  } catch (e) {
    if (e instanceof RangeError) return true;
    throw e;
  }
}

/** Leaves out most character ranges. There can be hundreds, e.g. for Unicode letters. */
function withoutMinorRanges(terms: PExpr[]): PExpr[] {
  const ranges = terms.filter(t => kindOf(t) === 'Range' && t.to > '\x7f');
  const minor = new Set(ranges.slice(1, -1));
  return terms.filter(t => !minor.has(t));
}

/** Does `expr` always match a single token? */
function isToken(shortest: ShortestStrings, expr: PExpr, seen: string[] = []): boolean {
  switch (kindOf(expr)) {
    case 'Alt':
      return expr.terms.every((t: PExpr) => isToken(shortest, t, seen));
    case 'Seq':
      return expr.factors.length === 1 && isToken(shortest, expr.factors[0], seen);
    case 'Apply': {
      const key = applyKey(expr);
      // If it's recursive, it depends on the other alternatives.
      if (!expr.isSyntactic() || seen.includes(key)) return true;
      return isToken(shortest, shortest.bodyOf(expr), [...seen, key]);
    }
    default:
      return kindOf(expr) === 'Terminal';
  }
}

const MAX_VARIANTS = 12;

/**
 * Different kinds of strings that (part of) a token can match: a shortest one for
 * each alternative, following rule applications. E.g. for the characters in a
 * string, each of the escape sequences.
 */
function variants(shortest: ShortestStrings, expr: PExpr, max = MAX_VARIANTS): string[] {
  const ans = new Set<string>();
  const seen = new Set<string>();
  const visit = (e: PExpr, pre: string, post: string) => {
    switch (kindOf(e)) {
      case 'Alt':
        for (const t of withoutMinorRanges(e.terms)) visit(t, pre, post);
        break;
      case 'Seq': {
        const parts: string[] = e.factors.map((f: PExpr) => shortest.get(f, false) ?? '');
        e.factors.forEach((f: PExpr, i: number) =>
          visit(f, pre + parts.slice(0, i).join(''), parts.slice(i + 1).join('') + post)
        );
        break;
      }
      case 'Star':
        ans.add(pre + post);
        visit(e.expr, pre, post);
        break;
      case 'Apply': {
        const key = applyKey(e);
        if (!seen.has(key)) {
          seen.add(key);
          visit(shortest.bodyOf(e), pre, post);
        }
        break;
      }
      case 'any':
        for (const c of ['a', '\n']) ans.add(pre + c + post);
        break;
      case 'UnicodeChar':
        for (const from of [0, 0x100]) ans.add(pre + (firstMatch(e, from) ?? '') + post);
        break;
      case 'Not':
      case 'Lookahead':
        break;
      default:
        ans.add(pre + (shortest.get(e, false) ?? '') + post);
    }
  };
  visit(expr, '', '');
  ans.delete('');
  return [...ans].slice(0, max);
}

/**
 * For each kind of comment (or anything else in `spaces` that's visible), a short
 * one, and one with a line break in it, if that's allowed.
 */
function shortComments(
  shortest: ShortestStrings,
  spaces: PExpr,
  isSpace: (s: string) => boolean
): string[] {
  const ans = new Map<string, string>();
  for (const s of variants(shortest, spaces, Infinity)) {
    const visible = s.replace(/^[\0-\x20\s]+|[\0-\x20\s]+$/g, '');
    if (visible === '' || !isSpace(s)) continue;
    const kind = visible.slice(0, 2) + visible.includes('\n');
    if (!ans.has(kind)) ans.set(kind, s);
  }
  return [...ans.values()];
}

/** Strings that are nearly the word `w`. (None, if it isn't a word.) */
function similarWords(w: unknown): string[] {
  if (typeof w !== 'string' || !/^\p{L}{2,}$/u.test(w)) return [];
  const replaced = [...w].map(
    (c, i, cs) => cs.slice(0, i).join('') + (c === 'x' ? 'y' : 'x') + cs.slice(i + 1).join('')
  );
  const [first, ...rest] = w;
  return [
    ...replaced,
    [...w].slice(0, -1).join(''),
    first.toUpperCase() + rest.join(''),
    w.toUpperCase(),
  ];
}
