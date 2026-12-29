import type {Grammar} from 'ohm-js-legacy';

// v17's public types omit some of the parsing expression internals we use.
export type PExpr = any;
export type GrammarLike = Grammar & {defaultStartRule?: string};

export type Kind =
  | 'any'
  | 'end'
  | 'Terminal'
  | 'Range'
  | 'Param'
  | 'Alt'
  | 'Seq'
  | 'Star'
  | 'Plus'
  | 'Opt'
  | 'Not'
  | 'Lookahead'
  | 'Lex'
  | 'Apply'
  | 'UnicodeChar'
  | 'CaseInsensitiveTerminal';

export function kindOf(expr: PExpr): Kind {
  const name: string = expr.constructor.name;
  switch (name) {
    case 'Extend':
    case 'Splice':
      return 'Alt';
    case 'PExpr': {
      // `any` and `end` are singleton instances of the abstract PExpr class.
      const s = expr.toString();
      if (s === 'any' || s === 'end') return s;
      break;
    }
    default:
      return name as Kind;
  }
  throw new Error(`Unrecognized parsing expression: ${expr}`);
}

/** A string key that uniquely identifies a (fully-substituted) rule application. */
export function applyKey(app: PExpr): string {
  return app.toString();
}

const bodies = new WeakMap<GrammarLike, Map<string, PExpr>>();

/** Both grammar analyses use the same rule bodies with parameters substituted. */
export function instantiateBody(grammar: GrammarLike, app: PExpr): PExpr {
  const body: PExpr = grammar.rules[app.ruleName].body;
  if (!app.args.length) return body;
  let cache = bodies.get(grammar);
  if (!cache) bodies.set(grammar, (cache = new Map()));
  const key = applyKey(app);
  if (!cache.has(key)) cache.set(key, body.substituteParams(app.args));
  return cache.get(key);
}

/** The literal string that a (substituted) CaseInsensitiveTerminal matches. */
export function caseInsensitiveString(expr: PExpr): string {
  const t = expr.obj;
  if (kindOf(t) !== 'Terminal') {
    throw new Error(`Expected a Terminal argument to caseInsensitive, got ${t}`);
  }
  return t.obj;
}

/** True if the grammar skips the usual whitespace, i.e. it doesn't change `space` or `spaces`. */
export function isBuiltInSpace(grammar: GrammarLike): boolean {
  const space: PExpr = grammar.rules.space?.body;
  const spaces: PExpr = grammar.rules.spaces?.body;
  return (
    !!space &&
    kindOf(space) === 'Range' &&
    space.from === '\x00' &&
    space.to === ' ' &&
    !!spaces &&
    kindOf(spaces) === 'Star' &&
    kindOf(spaces.expr) === 'Apply' &&
    spaces.expr.ruleName === 'space'
  );
}

/** Let v17 construct and validate the application using the grammar's own module. */
export function makeApply(grammar: GrammarLike, ruleName: string): PExpr {
  return (grammar as Grammar & {parseApplication(name: string): PExpr}).parseApplication(
    ruleName
  );
}

/** Returns a function that checks whether the grammar accepts a given input. */
export function makeMatchPredicate(
  grammar: GrammarLike,
  startRule: string
): (input: string) => boolean {
  return input => grammar.match(input, startRule).succeeded();
}

/**
 * What to put between tokens for readability: a space, if the grammar's
 * `spaces` rule allows it, or else nothing.
 */
export function plainSpace(grammar: GrammarLike): string {
  const allowed = isBuiltInSpace(grammar) || makeMatchPredicate(grammar, 'spaces')(' ');
  return allowed ? ' ' : '';
}

/** All the literal strings appearing in the grammar (terminals and range endpoints). */
export function grammarAlphabet(grammar: GrammarLike): string[] {
  const seen = new Set<string>();
  const visited = new Set<PExpr>();
  const visit = (e: PExpr) => {
    if (visited.has(e)) return;
    visited.add(e);
    switch (kindOf(e)) {
      case 'Terminal':
        if (typeof e.obj === 'string' && e.obj !== '') seen.add(e.obj);
        break;
      case 'Range':
        seen.add(e.from).add(e.to);
        break;
      case 'Alt':
        e.terms.forEach(visit);
        break;
      case 'Seq':
        e.factors.forEach(visit);
        break;
      case 'Apply':
        e.args.forEach(visit);
        break;
      case 'Star':
      case 'Plus':
      case 'Opt':
      case 'Not':
      case 'Lookahead':
      case 'Lex':
        visit(e.expr);
        break;
    }
  };
  for (const name in grammar.rules) visit(grammar.rules[name].body);
  return [...seen].sort();
}
