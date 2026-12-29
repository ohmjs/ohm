import {isObject, show} from './compare.ts';
import type {Comparison} from './compare.ts';
import {makeMatchPredicate} from './pexprs.ts';
import type {GrammarLike} from './pexprs.ts';

/** What the positions in ASTs count: UTF-16 code units, or bytes of UTF-8. */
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
   * The unit of the positions in the parser's AST. Ohm (like JavaScript) uses
   * UTF-16 code units, which is the default. With 'utf8', the expected positions
   * are converted to byte offsets: any integer property that's called `start` or
   * `end`.
   */
  offsetUnit?: OffsetUnit;
}

export interface Reference {
  comparison: Comparison;
  offsetUnit: OffsetUnit;
  /** The expected result for an input: null if the grammar rejects it. */
  run: (input: string) => unknown;
}

/** Computes expected results using the grammar and optional AST operation. */
export function makeReference(grammar: GrammarLike, opts: ReferenceOptions): Reference {
  const {toAST, offsetUnit = 'utf16'} = opts;
  const startRule = opts.startRule ?? grammar.defaultStartRule;
  if (!startRule) {
    throw new Error('Grammar has no default start rule; please specify `startRule`');
  }

  if (toAST) {
    const run = (input: string) => {
      const m = grammar.match(input, startRule);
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
    return {comparison: 'ast', offsetUnit, run};
  }
  const accepts = makeMatchPredicate(grammar, startRule);
  return {comparison: 'acceptance', offsetUnit, run: input => accepts(input) || null};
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
      const entries: [string, unknown][] = [];
      for (const [k, x] of Object.entries(v)) {
        if (x === undefined) continue;
        const xPath = path ? `${path}.${k}` : k;
        const isPosition = (k === 'start' || k === 'end') && Number.isInteger(x);
        const value = isPosition ? offset(x as number) : convert(x, xPath);
        if (value === undefined) {
          throw new Error(
            `With \`offsetUnit\`, an integer called \`start\` or \`end\` is converted, but on ` +
              `${show(input)}, ${xPath} is ${x}, which isn't a position in the input. ` +
              'If it means something else, use another name.'
          );
        }
        entries.push([k, value]);
      }
      return Object.fromEntries(entries);
    }
    const what = Object.is(v, -0) ? '-0' : typeof v === 'bigint' ? `${v}n` : String(v);
    throw new Error(
      `\`toAST\` must return a JSON value, but on ${show(input)}, ${path || 'the root'} is ` +
        `${what}. Use its source text instead, for example.`
    );
  };
  return ast === undefined ? undefined : convert(ast, '');
}
