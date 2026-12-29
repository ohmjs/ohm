import {isObject, show} from './compare.ts';
import type {Comparison} from './compare.ts';
import {makeMatchPredicate} from './generator.ts';
import {isSyntactic} from './pexprs.ts';
import type {GrammarLike} from './pexprs.ts';
import {referenceSpans} from './spans.ts';

/** What the positions in spans and ASTs count: UTF-16 code units, or bytes of UTF-8. */
export type OffsetUnit = 'utf16' | 'utf8';

/** What to compare. By default, only whether the parser accepts an input. */
export interface ReferenceOptions {
  /** The rule to check. Defaults to the grammar's default start rule. */
  startRule?: string;
  /**
   * Turns a (successful) match into the AST that the parser must produce, usually
   * with an operation of your own: `match => semantics(match).toAST()`. This
   * makes the grammar and its semantics the reference implementation.
   *
   * So that it can be compared with the output of a parser in any language, the
   * AST must be a JSON value.
   */
  toAST?: (match: any) => unknown;
  /**
   * Labels (rule names, or case names like `AddExp_plus`) whose spans must
   * agree with the grammar's (see `referenceSpans`). Spans with other labels
   * are ignored. Can't be used with `toAST`.
   */
  observe?: string[];
  /**
   * The unit of the positions in the parser's results. Ohm (like JavaScript)
   * uses UTF-16 code units, which is the default. With 'utf8', the expected
   * positions are converted to byte offsets: both ends of every span, and any
   * integer property of an AST that's called `start` or `end`.
   */
  offsetUnit?: OffsetUnit;
}

export interface Reference {
  comparison: Comparison;
  observe: ReadonlySet<string>;
  offsetUnit: OffsetUnit;
  /** The expected result for an input: null if the grammar rejects it. */
  run: (input: string) => unknown;
}

/** The reference implementation: the grammar, and what's derived from a match. */
export function makeReference(grammar: GrammarLike, opts: ReferenceOptions): Reference {
  const {toAST, offsetUnit = 'utf16'} = opts;
  const observe = new Set(opts.observe ?? []);
  const startRule = opts.startRule ?? grammar.defaultStartRule;
  if (!startRule) {
    throw new Error('Grammar has no default start rule; please specify `startRule`');
  }
  for (const label of observe) checkLabel(grammar, label);

  if (toAST) {
    if (observe.size > 0) throw new Error("`toAST` and `observe` can't be used together");
    const run = (input: string) => {
      const m = grammar.match!(input, startRule);
      if (!m.succeeded()) return null;
      const ast = toJSONValue(toAST(m), input, offsetConverter(input, offsetUnit));
      if (ast === null || ast === undefined) {
        throw new Error(
          `\`toAST\` returned ${ast} on ${show(input)}, but null means that the ` +
            'input is rejected. Wrap the value in a node, e.g. {"type": "Null"}.'
        );
      }
      return ast;
    };
    return {comparison: 'ast', observe, offsetUnit, run};
  }
  if (observe.size > 0) {
    const spans = referenceSpans(grammar, {startRule});
    const run = (input: string) => {
      const offset = offsetConverter(input, offsetUnit);
      return (
        spans(input)
          ?.filter(s => observe.has(s[0]))
          .map(([label, start, end]) => [label, offset(start)!, offset(end)!]) ?? null
      );
    };
    return {comparison: 'spans', observe, offsetUnit, run};
  }
  const accepts = makeMatchPredicate(grammar, startRule);
  return {comparison: 'acceptance', observe, offsetUnit, run: input => accepts(input) || null};
}

function checkLabel(grammar: GrammarLike, label: string) {
  if (!grammar.rules[label]) {
    throw new Error(`Can't observe '${label}': grammar ${grammar.name} has no such rule`);
  }
  if (!isSyntactic(label)) {
    throw new Error(
      `Can't observe '${label}': it's a lexical rule, and tokens don't have spans`
    );
  }
}

/**
 * Returns a function that converts a UTF-16 offset in `input` to the given unit. If
 * there's anything to convert, it returns undefined for something that isn't an offset.
 */
function offsetConverter(
  input: string,
  unit: OffsetUnit
): (offset: number) => number | undefined {
  if (unit === 'utf16') return offset => offset;
  const offsets: number[] = [];
  let bytes = 0;
  for (const c of input) {
    const cp = c.codePointAt(0)!;
    for (let i = 0; i < c.length; i++) offsets.push(bytes);
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  offsets.push(bytes);
  return offset => offsets[offset];
}

/**
 * Returns a copy of `ast` that's strictly a JSON value, with its positions
 * converted. Anything that JSON can't represent is an error, rather than
 * something that only a parser written in JavaScript could match.
 */
function toJSONValue(
  ast: unknown,
  input: string,
  offset: (n: number) => number | undefined
): unknown {
  const convert = (v: unknown, path: string): unknown => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isFinite(v) && !Object.is(v, -0)) return v;
    if (Array.isArray(v)) return v.map((x, i) => convert(x, `${path}[${i}]`));
    if (isObject(v)) {
      const ans: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) {
        if (x === undefined) continue;
        const xPath = path ? `${path}.${k}` : k;
        const isPosition = (k === 'start' || k === 'end') && Number.isInteger(x);
        ans[k] = isPosition ? offset(x as number) : convert(x, xPath);
        if (ans[k] === undefined) {
          throw new Error(
            `With \`offsetUnit\`, an integer called \`start\` or \`end\` is converted, but on ` +
              `${show(input)}, ${xPath} is ${x}, which isn't a position in the input. ` +
              'If it means something else, use another name.'
          );
        }
      }
      return ans;
    }
    const what = Object.is(v, -0) ? '-0' : typeof v === 'bigint' ? `${v}n` : String(v);
    throw new Error(
      `\`toAST\` must return a JSON value, but on ${show(input)}, ${path || 'the root'} is ` +
        `${what}. Use its source text instead, for example.`
    );
  };
  return ast === undefined ? undefined : convert(ast, '');
}
