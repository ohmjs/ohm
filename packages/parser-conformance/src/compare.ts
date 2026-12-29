/** What a parser's results are compared on; see `ConformanceOptions`. */
export type Comparison = 'acceptance' | 'ast';

export interface Failure {
  /** Failures with the same category probably have the same cause. */
  category: string;
  message: string;
}

/**
 * Runs `parse` on `input`, and compares the result with `expected`: null if
 * the grammar rejects the input, or else its AST (or true, if only acceptance is
 * compared). Returns null if they agree.
 */
export function checkInput(
  input: string,
  expected: unknown,
  parse: (input: string) => unknown,
  comparison: Comparison
): Failure | null {
  const accepts = expected !== null;
  let actual: unknown;
  try {
    actual = parse(input);
  } catch (e) {
    const which = accepts ? 'accepts' : 'rejects';
    const hint = accepts
      ? ''
      : "\n  If that's how it rejects an input, it should return null instead. Anything else is a crash.";
    return {
      category: `threw ${String(e).slice(0, 80)}`,
      message: `Parser threw on ${show(input)} (the grammar ${which} it): ${e}${hint}`,
    };
  }
  if (actual === undefined || (actual === false && comparison !== 'ast')) {
    return {
      category: `returned ${actual}`,
      message: `Parser returned ${actual} on ${show(input)}. Return null to reject an input.`,
    };
  }
  if ((actual !== null) !== accepts) {
    return accepts
      ? {
          category: 'rejects',
          message: `Parser rejects an input that the grammar accepts: ${show(input)}`,
        }
      : {
          category: 'accepts',
          message: `Parser accepts an input that the grammar rejects: ${show(input)}`,
        };
  }
  if (!accepts || comparison === 'acceptance') return null;
  const diffs = diffValues(expected, actual);
  if (diffs.length === 0) return null;
  const shown = diffs.slice(0, MAX_DIFFS).map(d => `  ${d.text}`);
  if (diffs.length > MAX_DIFFS) shown.push(`  (and ${diffs.length - MAX_DIFFS} more)`);
  return {
    category: diffs[0].category,
    message: `Parser disagrees with the grammar on ${show(input)}\n${shown.join('\n')}`,
  };
}

const MAX_DIFFS = 10;

interface Diff {
  category: string;
  text: string;
}

// ----- ASTs -----

/**
 * Compares two ASTs. `expected` is a JSON value (see `toJSONValue`), so `actual`
 * must be one too. In case it comes straight from a JavaScript parser, a
 * property that's undefined is the same as a missing one, and objects are
 * compared by their own properties (not their class).
 */
function diffValues(expected: unknown, actual: unknown): Diff[] {
  const diffs: Diff[] = [];
  const report = (path: string, exp: string, act: string) => {
    diffs.push({
      // Ignore array indices, and how deep in the tree it is.
      category: `differs at ${path
        .replace(/\[\d+\]/g, '[]')
        .split('.')
        .slice(-2)
        .join('.')}`,
      text: `at ${path || '(root)'}: expected ${exp}, got ${act}`,
    });
  };
  const visit = (exp: any, act: any, path: string) => {
    if (Object.is(exp, act)) return;
    if (Array.isArray(exp) && Array.isArray(act)) {
      if (exp.length !== act.length) {
        report(`${path}.length`, String(exp.length), String(act.length));
      }
      const n = Math.min(exp.length, act.length);
      for (let i = 0; i < n; i++) visit(exp[i], act[i], `${path}[${i}]`);
    } else if (isObject(exp) && isObject(act)) {
      for (const k of new Set([...Object.keys(exp), ...Object.keys(act)])) {
        visit(
          Object.hasOwn(exp, k) ? exp[k] : undefined,
          Object.hasOwn(act, k) ? act[k] : undefined,
          path ? `${path}.${k}` : k
        );
      }
    } else {
      report(path, showValue(exp), showValue(act));
    }
  };
  visit(expected, actual, '');
  return diffs;
}

/** Is `v` an object that's not an array, or something like a Map or RegExp? */
export function isObject(v: unknown): v is Record<string, unknown> {
  return Object.prototype.toString.call(v) === '[object Object]';
}

function showValue(v: unknown): string {
  if (typeof v === 'string') return abbreviate(v);
  if (Object.is(v, -0)) return '-0';
  if (!Array.isArray(v) && !isObject(v)) return v === undefined ? 'nothing' : String(v);
  const s = JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? String(x) : x));
  return s.length > 80 ? `${s.slice(0, 80)}...` : s;
}

// ----- Formatting -----

function abbreviate(s: string): string {
  return show(s.length > 40 ? `${s.slice(0, 18)}...${s.slice(-18)}` : s);
}

/** Like JSON.stringify, but also escapes invisible characters. */
export function show(s: string): string {
  return JSON.stringify(s).replace(
    /[^\x20-\x7e]/gu,
    c => `\\u{${c.codePointAt(0)!.toString(16)}}`
  );
}

/**
 * Formats a value as JSON on a single line, even for programs that treat other
 * characters as line breaks too (e.g. Python's `splitlines`).
 */
export function jsonLine(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u0085\u2028\u2029]/g,
    c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}
