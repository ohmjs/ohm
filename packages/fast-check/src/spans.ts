import {applyKey, instantiateBody, isSyntactic, kindOf, makeApply} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';

/**
 * A syntactic construct, and the part of the input it covers:
 * `input.slice(start, end)`. The label is a rule name, or a case name like
 * `AddExp_plus` for an inline `-- plus` alternative.
 */
export type Span = [label: string, start: number, end: number];

/** Whether `treeParser` supports this version of Ohm. */
export function canParseTrees(grammar: GrammarLike): boolean {
  return typeof (grammar as any).createSemantics === 'function';
}

function requireV17(grammar: GrammarLike, what: string): any {
  const g: any = grammar;
  if (!canParseTrees(grammar)) {
    throw new Error(`${what} requires an Ohm grammar with createSemantics()`);
  }
  return g;
}

/** A node in Ohm's parse tree: a rule application or a terminal, spanning [start, end). */
export interface ParseNode {
  /** The rule that was applied (without its arguments), or undefined for a terminal. */
  rule: string | undefined;
  start: number;
  end: number;
  /** In source order, without anything inside a lookahead. Empty for a token (a lexical rule). */
  children: ParseNode[];
  /** True if the rule's body matched nothing but a single rule application. */
  passThrough: boolean;
}

/** The nodes that an expression consumed, where it ended, and whether it has a repetition. */
interface Consumed {
  nodes: [app: PExpr | undefined, node: any][];
  end: number;
  repeats: boolean;
}

/**
 * Matches up `expr` with the nodes (from Ohm's parse tree) that it produced,
 * starting from `pos`, to find the ones that it consumed. Lookaheads produce
 * nodes too, but they don't consume any input, so they're not part of the parse.
 *
 * Ohm doesn't record which alternative of a choice matched, so this returns
 * null if `expr` can't have produced `nodes`: the rule names, terminals, or
 * positions are wrong.
 */
function consumed(expr: PExpr, nodes: any[], pos: number): Consumed | null {
  switch (kindOf(expr)) {
    case 'Lookahead':
      return consumed(expr.expr, nodes, pos) && {nodes: [], end: pos, repeats: false};
    case 'Lex':
      return consumed(expr.expr, nodes, pos);
    case 'Alt':
      for (const term of expr.terms) {
        const ans = consumed(term, nodes, pos);
        if (ans) return ans;
      }
      return null;
    case 'Seq': {
      const ans: Consumed = {nodes: [], end: pos, repeats: false};
      let i = 0;
      for (const f of expr.factors) {
        const c = consumed(f, nodes.slice(i, (i += f.getArity())), ans.end);
        if (!c) return null;
        ans.nodes.push(...c.nodes);
        ans.end = c.end;
        ans.repeats ||= c.repeats;
      }
      return ans;
    }
    case 'Star':
    case 'Plus':
    case 'Opt': {
      // There's an iteration node for each column of the repeated expression.
      if (!nodes.every(n => n.isIteration())) return null;
      const ans: Consumed = {nodes: [], end: pos, repeats: nodes.length > 0};
      const columns: any[][] = nodes.map(n => n.children);
      for (let i = 0; i < (columns[0]?.length ?? 0); i++) {
        const c = consumed(
          expr.expr,
          columns.map(col => col[i]),
          ans.end
        );
        if (!c) return null;
        ans.nodes.push(...c.nodes);
        ans.end = c.end;
      }
      return ans;
    }
    case 'Not':
      return {nodes: [], end: pos, repeats: false};
    default: {
      // A rule application or a terminal.
      const [node] = nodes;
      const app = kindOf(expr) === 'Apply' ? expr : undefined;
      const {startIdx, endIdx} = node.source;
      const ok = app
        ? node.isNonterminal() && node.ctorName === app.ruleName
        : node.isTerminal() && (kindOf(expr) !== 'Terminal' || node.sourceString === expr.obj);
      if (!ok || startIdx < pos) return null;
      return {nodes: [[app, node]], end: endIdx, repeats: false};
    }
  }
}

/**
 * Returns a function that parses an input with the grammar, and returns the
 * root of its parse tree, or null if the input doesn't match.
 */
export function treeParser(
  grammar: GrammarLike,
  startRule: string
): (input: string) => ParseNode | null {
  const g = requireV17(grammar, 'treeParser');
  const bodies = new Map<string, PExpr>();
  const bodyOf = (app: PExpr): PExpr => {
    const key = applyKey(app);
    let body = bodies.get(key);
    if (!body) bodies.set(key, (body = instantiateBody(grammar, app)));
    return body;
  };
  const convert = (app: PExpr | undefined, node: any): ParseNode => {
    const {startIdx: start, endIdx: end} = node.source;
    const rule: string | undefined = app?.ruleName;
    if (!rule || !isSyntactic(rule)) {
      return {rule, start, end, children: [], passThrough: false};
    }
    const c = consumed(bodyOf(app), node.children, start);
    if (!c) throw new Error(`Internal error: unexpected parse tree for ${app}`);
    return {
      rule,
      start,
      end,
      children: c.nodes.map(([app, node]) => convert(app, node)),
      passThrough: c.nodes.length === 1 && !c.repeats && !!c.nodes[0][0],
    };
  };
  // An operation is the only way to get at the nodes of the parse tree.
  const semantics = g.createSemantics().addOperation('tree(app)', {
    _nonterminal(this: any, ..._children: any[]): ParseNode {
      return convert(this.args.app, this);
    },
  });
  return input => {
    const m = g.match(input, startRule);
    return m.succeeded() ? semantics(m).tree(makeApply(grammar, startRule)) : null;
  };
}

/**
 * Returns a function that matches `input` against the grammar, and returns
 * the grammar's spans, or null if the input doesn't match. This is the
 * grammar's side of the contract checked by `conformanceProperty`.
 *
 * There's a span for every application of a syntactic rule, except:
 * - pass-throughs: an application whose only child is another application,
 *   like `AddExp = MulExp`. (So `AddExp_plus` only appears where there's
 *   actually a `+`.)
 * - anything inside a lexical rule (a token), or inside a lookahead.
 *
 * A span runs from its first token to its last one, not counting tokens
 * that are only whitespace (as defined by the grammar's `spaces` rule), like
 * a line break matched by an automatic-semicolon rule.
 */
export function referenceSpans(
  grammar: GrammarLike,
  opts: {startRule?: string} = {}
): (input: string) => Span[] | null {
  const startRule = opts.startRule ?? grammar.defaultStartRule;
  if (!startRule) {
    throw new Error('Grammar has no default start rule; please specify `startRule`');
  }
  const g = requireV17(grammar, 'referenceSpans');
  const parse = treeParser(grammar, startRule);
  const spaceCache = new Map<string, boolean>();
  const isSpace = (text: string) => {
    let ans = spaceCache.get(text);
    if (ans === undefined) {
      ans = g.match(text, 'spaces').succeeded();
      spaceCache.set(text, ans!);
    }
    return ans!;
  };

  return (input: string) => {
    const root = parse(input);
    if (!root) return null;
    const out: Span[] = [];
    // Returns the [start, end] of the tokens in a node (or null if it has
    // none), and adds the node's spans to `out`.
    const visit = ({rule, start, end, children, passThrough}: ParseNode): number[] | null => {
      if (rule === undefined) return end > start ? [start, end] : null;
      if (!isSyntactic(rule)) return isSpace(input.slice(start, end)) ? null : [start, end];
      // Reserve a slot, so that a parent comes before its children.
      const i = passThrough ? -1 : out.push([rule, start, start]) - 1;
      let extent: number[] | null = null;
      for (const c of children) {
        const e = visit(c);
        if (e) extent = [extent ? extent[0] : e[0], e[1]];
      }
      if (i >= 0 && extent) out[i] = [rule, extent[0], extent[1]];
      return extent;
    };
    visit(root);
    return out.sort((a, b) => a[1] - b[1] || b[2] - a[2]);
  };
}
