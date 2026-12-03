import {isSyntactic, kindOf} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';

/**
 * A syntactic construct, and the part of the input it covers:
 * `input.slice(start, end)`. The label is a rule name, or a case name like
 * `AddExp_plus` for an inline `-- plus` alternative.
 */
export type Span = [label: string, start: number, end: number];

function requireV17(grammar: GrammarLike, what: string): any {
  const g: any = grammar;
  if (typeof g.createSemantics !== 'function') {
    throw new Error(`${what} requires an Ohm grammar with createSemantics()`);
  }
  return g;
}

/**
 * For each rule, which of its children (in Ohm's parse tree) come from a
 * lookahead, e.g. the first child of `Program = &(Directive*) SourceElement*`.
 * Those don't consume any input, so they're not part of the parse.
 */
function lookaheadMask(g: any): (ruleName: string) => boolean[] {
  const masks = new Map<string, boolean[]>();
  return ruleName => {
    let mask = masks.get(ruleName);
    if (!mask) {
      const body: PExpr | undefined = g.rules[ruleName]?.body;
      const factors: PExpr[] = !body ? [] : kindOf(body) === 'Seq' ? body.factors : [body];
      mask = factors.flatMap(f => new Array(f.getArity()).fill(kindOf(f) === 'Lookahead'));
      masks.set(ruleName, mask);
    }
    return mask;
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
  const g = requireV17(grammar, 'referenceSpans');
  const startRule = opts.startRule ?? grammar.defaultStartRule;
  const fromLookahead = lookaheadMask(g);
  const spaceCache = new Map<string, boolean>();
  const isSpace = (text: string) => {
    let ans = spaceCache.get(text);
    if (ans === undefined) {
      ans = g.match(text, 'spaces').succeeded();
      spaceCache.set(text, ans!);
    }
    return ans!;
  };

  // Returns the [start, end] of the tokens in a node (or null if it has
  // none), and adds the node's spans to `out`.
  type Extent = [number, number] | null;
  let out: Span[] = [];
  const merge = (extents: Extent[]): Extent => {
    let ans: Extent = null;
    for (const e of extents) {
      if (e) ans = ans ? [Math.min(ans[0], e[0]), Math.max(ans[1], e[1])] : e;
    }
    return ans;
  };
  const semantics = g.createSemantics().addOperation('extent', {
    _nonterminal(this: any, ...children: any[]): Extent {
      const {startIdx, endIdx} = this.source;
      if (!isSyntactic(this.ctorName)) {
        return isSpace(this.sourceString) ? null : [startIdx, endIdx];
      }
      const mask = fromLookahead(this.ctorName);
      const kids = children.filter((_, i) => !mask[i]);
      const passThrough = kids.length === 1 && kids[0].isNonterminal();
      // Reserve a slot, so that a parent comes before its children.
      const i = passThrough ? -1 : out.push([this.ctorName, startIdx, startIdx]) - 1;
      const extent = merge(kids.map(c => c.extent()));
      if (i >= 0 && extent) out[i] = [this.ctorName, ...extent];
      return extent;
    },
    _iter(this: any, ...children: any[]): Extent {
      return merge(children.map(c => c.extent()));
    },
    _terminal(this: any): Extent {
      const {startIdx, endIdx} = this.source;
      return endIdx > startIdx ? [startIdx, endIdx] : null;
    },
  });

  return (input: string) => {
    const m = g.match(input, startRule);
    if (m.failed()) return null;
    out = [];
    semantics(m).extent();
    const ans = out;
    out = [];
    return ans.sort((a, b) => a[1] - b[1] || b[2] - a[2]);
  };
}

/** A node in Ohm's parse tree: an application of `rule`, spanning [start, end). */
export interface ParseNode {
  rule: string;
  start: number;
  end: number;
  children: ParseNode[];
}

/**
 * Parses inputs with a grammar, and returns their parse trees (rule
 * applications only, in source order, without anything inside lookaheads).
 */
export class TreeParser {
  private g: any;
  private semantics: any;
  private startRule: string;

  constructor(grammar: GrammarLike, startRule: string) {
    this.g = requireV17(grammar, 'TreeParser');
    this.startRule = startRule;
    const fromLookahead = lookaheadMask(this.g);
    this.semantics = this.g.createSemantics().addOperation('nodes', {
      _nonterminal(this: any, ...children: any[]): ParseNode[] {
        const mask = fromLookahead(this.ctorName);
        const kids: ParseNode[] = children
          .filter((_, i) => !mask[i])
          .flatMap(c => c.nodes())
          // Ohm stores iterations column by column: put them in source order.
          .sort((a: ParseNode, b: ParseNode) => a.start - b.start || a.end - b.end);
        const {startIdx: start, endIdx: end} = this.source;
        return [{rule: this.ctorName, start, end, children: kids}];
      },
      _iter(this: any, ...children: any[]): ParseNode[] {
        return children.flatMap(c => c.nodes());
      },
      _terminal(): ParseNode[] {
        return [];
      },
    });
  }

  /** Returns the root node, or null if the input doesn't match. */
  parse(input: string): ParseNode | null {
    const m = this.g.match(input, this.startRule);
    if (m.failed()) return null;
    return this.semantics(m).nodes()[0];
  }
}
