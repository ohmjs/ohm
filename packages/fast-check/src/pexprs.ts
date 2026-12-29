// Duck-typed helpers for working with Ohm parsing expressions (pexprs).
//
// We deliberately avoid `instanceof` checks against a particular copy of
// ohm-js: grammars may come from ohm-js-legacy (v17) or from the v18
// compiler's compat layer, which can end up loading separate module
// instances. Dispatching on the constructor name works for both.

export type PExpr = any;

export interface RuleInfo {
  body: PExpr;
  formals: string[];
  description?: string;
}

export interface GrammarLike {
  name: string;
  rules: Record<string, RuleInfo>;
  defaultStartRule?: string;
  match?: (input: string, startRule?: string) => any;
}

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

/** Mirrors ohm-js's `isSyntactic`: a rule is syntactic if its name starts with an uppercase letter. */
export function isSyntactic(ruleName: string): boolean {
  const first = ruleName[0];
  return first === first.toUpperCase() && first !== first.toLowerCase();
}

/** A string key that uniquely identifies a (fully-substituted) rule application. */
export function applyKey(app: PExpr): string {
  return app.toString();
}

/** Returns the body of the rule applied by `app`, with its parameters substituted. */
export function instantiateBody(grammar: GrammarLike, app: PExpr): PExpr {
  const info = grammar.rules[app.ruleName];
  if (!info) {
    throw new Error(`Grammar ${grammar.name} has no rule named '${app.ruleName}'`);
  }
  return app.args.length > 0 ? info.body.substituteParams(app.args) : info.body;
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
  const {space, spaces} = grammar.rules;
  return (
    !!space &&
    kindOf(space.body) === 'Range' &&
    space.body.from === '\x00' &&
    space.body.to === ' ' &&
    !!spaces &&
    kindOf(spaces.body) === 'Star' &&
    kindOf(spaces.body.expr) === 'Apply' &&
    spaces.body.expr.ruleName === 'space'
  );
}

/** The subexpressions of `expr`, including the arguments of a rule application. */
export function subexprs(expr: PExpr): PExpr[] {
  return expr.terms ?? expr.factors ?? expr.args ?? (expr.expr ? [expr.expr] : []);
}

const applyConstructors = new WeakMap<GrammarLike, new (ruleName: string) => PExpr>();

/**
 * Finds the Apply constructor that `grammar` was built with, by finding a rule
 * application in one of its rules (which include the built-in ones). This
 * makes sure that we use the same copy of ohm-js as the grammar.
 */
function applyConstructor(grammar: GrammarLike): new (ruleName: string) => PExpr {
  const cached = applyConstructors.get(grammar);
  if (cached) return cached;
  const find = (expr: PExpr): PExpr | undefined => {
    if (kindOf(expr) === 'Apply') return expr;
    for (const e of subexprs(expr)) {
      const app = find(e);
      if (app) return app;
    }
    return undefined;
  };
  // Not `Object.keys`: inherited rules are on the prototype chain.
  for (const name in grammar.rules) {
    const app = find(grammar.rules[name].body);
    if (app) {
      applyConstructors.set(grammar, app.constructor);
      return app.constructor;
    }
  }
  throw new Error(`Grammar ${grammar.name} has no rule applications`);
}

/** Returns an application of the (non-parameterized) rule `ruleName`. */
export function makeApply(grammar: GrammarLike, ruleName: string): PExpr {
  const info = grammar.rules[ruleName];
  if (!info) throw new Error(`No rule named '${ruleName}'`);
  if (info.formals.length > 0) {
    throw new Error(`Can't generate from parameterized rule '${ruleName}'`);
  }
  return new (applyConstructor(grammar))(ruleName);
}
