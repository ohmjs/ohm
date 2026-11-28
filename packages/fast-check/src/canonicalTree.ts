import {isSyntactic, kindOf} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';

/**
 * A canonical, implementation-independent parse tree: the contract that
 * another parser must satisfy to agree with the grammar. It's Ohm's parse
 * tree, simplified in three ways:
 *
 * - A *token* (an application of a lexical rule) is `[ruleName, text]`; its
 *   internal structure isn't part of the tree.
 * - Applications that just pass through to another one (unit productions,
 *   like `AddExp = MulExp`, including `-- case` alternatives) are omitted.
 * - Iterations (`*`, `+`, `?`) are flattened into their parent.
 * - Anything matched inside a lookahead (`&e`) is omitted, since it doesn't
 *   consume any input.
 *
 * So a node is `[ruleName, ...children]`, where the children are nodes,
 * tokens, and terminals (as strings), in source order. For example, with
 * `AddExp = AddExp "+" MulExp -- plus`, the input `1 + x` becomes
 * `["AddExp_plus", ["number", "1"], "+", ["ident", "x"]]`.
 */
export interface Tree extends Array<Tree | string> {
  0: string;
}

// An item and its position in the input, so that children can be put in
// source order. (Ohm's parse trees store iterations column by column: the
// children of `(k ":" v)*` are all the `k`s, then all the `:`s, then all the `v`s.)
// Ties are broken by end position, so that an empty node (e.g. an elision in
// `[1,,2]`) comes before a token that starts at the same position.
type Item = {pos: number; end: number; item: Tree | string};

/**
 * Returns a function that parses `input` with the grammar and returns its
 * canonical tree (see `Tree`), or `null` if the input doesn't match.
 *
 * Currently requires an ohm-js v17 grammar (`ohm-js-legacy`).
 */
export function referenceParser(
  grammar: GrammarLike,
  opts: {startRule?: string} = {}
): (input: string) => Tree | null {
  const g: any = grammar;
  if (typeof g.createSemantics !== 'function') {
    throw new Error('referenceParser currently requires an ohm-js v17 grammar');
  }
  const inSourceOrder = (items: Item[]) =>
    items.sort((a, b) => a.pos - b.pos || a.end - b.end);

  // For each rule, which of its children (in Ohm's parse tree) come from a
  // lookahead, e.g. the first child of `Program = &(Directive*) SourceElement*`.
  const lookaheadChildren = new Map<string, boolean[]>();
  const fromLookahead = (ruleName: string): boolean[] => {
    let mask = lookaheadChildren.get(ruleName);
    if (!mask) {
      const body: PExpr | undefined = g.rules[ruleName]?.body;
      const factors: PExpr[] = !body ? [] : kindOf(body) === 'Seq' ? body.factors : [body];
      mask = factors.flatMap(f => new Array(f.getArity()).fill(kindOf(f) === 'Lookahead'));
      lookaheadChildren.set(ruleName, mask);
    }
    return mask;
  };

  const semantics = g.createSemantics().addOperation('items', {
    _nonterminal(this: any, ...children: any[]): Item[] {
      const pos = this.source.startIdx;
      const end = this.source.endIdx;
      if (!isSyntactic(this.ctorName))
        return [{pos, end, item: [this.ctorName, this.sourceString]}];
      const mask = fromLookahead(this.ctorName);
      const items = inSourceOrder(children.filter((_, i) => !mask[i]).flatMap(c => c.items()));
      // Unit production: pass through to the child.
      if (children.length === 1 && children[0].isNonterminal()) return items;
      return [{pos, end, item: [this.ctorName, ...items.map(i => i.item)]}];
    },
    _iter(this: any, ...children: any[]): Item[] {
      return children.flatMap(c => c.items());
    },
    _terminal(this: any): Item[] {
      return [{pos: this.source.startIdx, end: this.source.endIdx, item: this.sourceString}];
    },
  });

  const startRule = opts.startRule ?? grammar.defaultStartRule;
  return (input: string) => {
    const m = g.match(input, startRule);
    if (m.failed()) return null;
    const items: Item[] = semantics(m).items();
    if (items.length === 1 && typeof items[0].item !== 'string') return items[0].item;
    // E.g. the start rule is a unit production of a terminal: wrap it.
    return [startRule!, ...items.map(i => i.item)];
  };
}

/** Formats a tree as an S-expression, for readable error messages. */
export function formatTree(tree: Tree | string | null | undefined): string {
  if (tree === null) return 'null (no match)';
  if (tree === undefined) return 'undefined';
  if (typeof tree === 'string') return JSON.stringify(tree);
  const [type, ...children] = tree;
  return `(${[type, ...children.map(formatTree)].join(' ')})`;
}

export function treesEqual(a: Tree | string | null, b: Tree | string | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a === 'string' || typeof b === 'string') return false;
  return (
    a.length === b.length && a.every((x: Tree | string, i: number) => treesEqual(x, b[i]))
  );
}
