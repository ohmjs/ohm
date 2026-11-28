import {isSyntactic, kindOf} from './pexprs.ts';
import type {GrammarLike, PExpr} from './pexprs.ts';

/**
 * A canonical, implementation-independent parse tree: the contract that
 * another parser must satisfy to agree with the grammar.
 *
 * - A node is `[ruleName, ...children]`.
 * - A *token* (an application of a lexical rule, from a syntactic rule) is
 *   `[ruleName, sourceText]`; its internal structure isn't part of the tree.
 * - Iterations (`*`, `+`, `?`) are flattened into their parent.
 * - Rule applications that just pass through to another one (unit
 *   productions, like `AddExp = MulExp`, including `-- case`
 *   alternatives) are transparent: they're replaced by the child.
 * - Anything whose text is fully determined by the grammar is omitted:
 *   literal terminals in syntactic rules (`"("`, `"+"`), and tokens like
 *   `let = "let" ~alnum`. Exception: terminals are kept (as strings) where
 *   they carry information: inside a choice (`AddExp ("+" | "-") MulExp`),
 *   or a repetition that has no nonterminal to imply its count (`"-"* X`,
 *   but not `("," X)*`).
 * - The built-in list rules (`ListOf`, `NonemptyListOf`, `EmptyListOf`) all
 *   become `["ListOf", ...elements]`, without separators.
 */
export interface Tree extends Array<Tree | string> {
  0: string;
}

export interface CanonicalTreeOptions {
  /** Rules whose nodes are replaced by their children. E.g. `["PriExp_paren"]`. */
  inline?: string[];
  /** Rules whose nodes are always kept, even if they're unit productions. */
  keep?: string[];
  /** Syntactic rules to treat as tokens (`[ruleName, sourceText]`). */
  tokens?: string[];
  /** Always keep terminals (`true`), never keep them (`false`), or decide per rule (`'auto'`). */
  terminals?: boolean | 'auto';
}

type Item = Tree | string;

function containsApply(e: PExpr): boolean {
  switch (kindOf(e)) {
    case 'Apply':
      return true;
    case 'Seq':
      return e.factors.some(containsApply);
    case 'Alt':
      return e.terms.some(containsApply);
    case 'Star':
    case 'Plus':
    case 'Opt':
    case 'Lex':
      return containsApply(e.expr);
    default:
      return false;
  }
}

const LIST_RULES = new Set(['ListOf', 'NonemptyListOf', 'EmptyListOf']);

/** Rule-level facts that determine how a node is rendered. */
class RuleFacts {
  private grammar: GrammarLike;
  private constant = new Map<string, boolean>();
  private slots = new Map<string, boolean[]>();

  constructor(grammar: GrammarLike) {
    this.grammar = grammar;
  }

  private body(ruleName: string): PExpr | undefined {
    return this.grammar.rules[ruleName]?.body;
  }

  /** True if the rule can only ever match one particular string. */
  isConstant(ruleName: string): boolean {
    let ans = this.constant.get(ruleName);
    if (ans === undefined) {
      this.constant.set(ruleName, false); // Guard against recursion.
      const body = this.body(ruleName);
      ans = body !== undefined && this.isConstantExpr(body);
      this.constant.set(ruleName, ans);
    }
    return ans;
  }

  private isConstantExpr(e: PExpr): boolean {
    switch (kindOf(e)) {
      case 'Terminal':
      case 'Not':
      case 'Lookahead':
      case 'end':
        return true;
      case 'Seq':
        return e.factors.every((f: PExpr) => this.isConstantExpr(f));
      case 'Alt':
        return e.terms.length === 1 && this.isConstantExpr(e.terms[0]);
      case 'Lex':
        return this.isConstantExpr(e.expr);
      case 'Apply':
        return e.args.length === 0 && this.isConstant(e.ruleName);
      default:
        return false;
    }
  }

  /**
   * For each child of a node for `ruleName` (i.e., each position in the CST),
   * whether terminals at that position carry information and should be kept.
   */
  terminalSlots(ruleName: string): boolean[] {
    let ans = this.slots.get(ruleName);
    if (ans === undefined) {
      const body = this.body(ruleName);
      ans = body === undefined ? [] : this.slotsOf(body, false);
      this.slots.set(ruleName, ans);
    }
    return ans;
  }

  private slotsOf(e: PExpr, variable: boolean): boolean[] {
    switch (kindOf(e)) {
      case 'Terminal':
      case 'Range':
      case 'any':
      case 'end':
      case 'UnicodeChar':
      case 'CaseInsensitiveTerminal':
      case 'Param':
        return [variable];
      case 'Apply':
        return [false];
      case 'Not':
      case 'Lookahead':
        return [];
      case 'Seq':
        return e.factors.flatMap((f: PExpr) => this.slotsOf(f, variable));
      case 'Alt': {
        const v = variable || e.terms.length > 1;
        const per = e.terms.map((t: PExpr) => this.slotsOf(t, v));
        return per[0].map((_: boolean, k: number) => per.some((p: boolean[]) => p[k]));
      }
      case 'Star':
      case 'Plus':
      case 'Opt':
        return this.slotsOf(e.expr, variable || !containsApply(e.expr));
      case 'Lex':
        return this.slotsOf(e.expr, variable);
    }
    return [variable];
  }
}

/**
 * Returns a function that parses `input` with the grammar and returns its
 * canonical tree, or `null` if the input doesn't match.
 *
 * Currently requires an ohm-js v17 grammar (`ohm-js-legacy`).
 */
export function referenceParser(
  grammar: GrammarLike,
  opts: CanonicalTreeOptions & {startRule?: string} = {}
): (input: string) => Tree | null {
  const g: any = grammar;
  if (typeof g.createSemantics !== 'function') {
    throw new Error('referenceParser currently requires an ohm-js v17 grammar');
  }
  const facts = new RuleFacts(grammar);
  const inline = new Set(opts.inline);
  const keep = new Set(opts.keep);
  const tokens = new Set(opts.tokens);
  const terminals = opts.terminals ?? 'auto';

  const isToken = (name: string) => !isSyntactic(name) || tokens.has(name);
  const token = (node: any): Tree => [node.ctorName, node.sourceString];

  // `keepTerminals` is passed down from the enclosing rule to iterations,
  // since whether a terminal is kept is a property of the rule it's in.
  const semantics = g.createSemantics().addOperation('items(keepTerminals)', {
    _nonterminal(this: any, ...children: any[]): Item[] {
      const name: string = this.ctorName;
      if (isToken(name)) return [token(this)];

      const slots = terminals === 'auto' ? facts.terminalSlots(name) : [];
      const keepAt = (i: number) => terminals === true || (terminals === 'auto' && !!slots[i]);
      const items = (c: any, i: number): Item[] =>
        c.isTerminal() ? (keepAt(i) ? [c.sourceString] : []) : childItemsWith(c, keepAt(i));

      if (LIST_RULES.has(name) && !keep.has(name)) {
        if (name === 'ListOf') return children[0].items(false);
        if (name === 'EmptyListOf') return [['ListOf']];
        // NonemptyListOf<elem, sep> = elem (sep elem)*
        const elems = [...items(children[0], 0), ...items(children[2], 2)];
        return [['ListOf', ...elems]];
      }

      // Unit production: pass through to the child.
      if (children.length === 1 && children[0].isNonterminal() && !keep.has(name)) {
        const child = children[0];
        return isToken(child.ctorName) ? [token(child)] : child.items(false);
      }

      const kids = children.flatMap(items);
      if (inline.has(name)) return kids;
      return [[name, ...kids]];
    },
    _iter(this: any, ...children: any[]): Item[] {
      const keepTerms = this.args.keepTerminals;
      return children.flatMap((c: any) =>
        c.isTerminal() ? (keepTerms ? [c.sourceString] : []) : childItemsWith(c, keepTerms)
      );
    },
    _terminal(this: any): Item[] {
      return this.args.keepTerminals ? [this.sourceString] : [];
    },
  });

  // Items for a child in a sequence: constant tokens (e.g. keywords) are dropped.
  function childItemsWith(child: any, keepTerms: boolean): Item[] {
    if (child.isIteration()) return child.items(keepTerms);
    if (isToken(child.ctorName) && facts.isConstant(child.ctorName)) return [];
    return child.items(false);
  }

  const startRule = opts.startRule ?? grammar.defaultStartRule;
  return (input: string) => {
    const m = g.match(input, startRule);
    if (m.failed()) return null;
    const items: Item[] = semantics(m).items(false);
    if (items.length === 1 && typeof items[0] !== 'string') return items[0];
    // The start rule was inlined, or produced several items: wrap it.
    return [startRule!, ...items];
  };
}

/** Formats a tree as an S-expression, for readable error messages. */
export function formatTree(tree: Tree | string | null | undefined): string {
  if (tree === null) return 'null (no match)';
  if (tree === undefined) return 'undefined';
  if (typeof tree === 'string') return JSON.stringify(tree);
  const [type, ...children] = tree;
  if (children.length === 1 && typeof children[0] === 'string') {
    return `(${type} ${JSON.stringify(children[0])})`;
  }
  return `(${[type, ...children.map(formatTree)].join(' ')})`;
}

export function treesEqual(a: Tree | string | null, b: Tree | string | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a === 'string' || typeof b === 'string') return false;
  return (
    a.length === b.length && a.every((x: Tree | string, i: number) => treesEqual(x, b[i]))
  );
}
