import fc from 'fast-check';

import {HeightAnalysis} from './analysis.ts';
import {boundedFilter} from './combinators.ts';
import {GrammarGenerator, makeMatchPredicate} from './generator.ts';
import type {GrammarArbitraryOptions} from './generator.ts';
import {applyKey, makeApply} from './pexprs.ts';
import type {GrammarLike} from './pexprs.ts';
import {render} from './tree.ts';

/** A node in Ohm's parse tree: an application of `rule`, spanning [start, end). */
export interface ParseNode {
  rule: string;
  start: number;
  end: number;
  /** Elements of an iteration (`*`, `+`, `?`), which can be deleted. */
  iterElement: boolean;
  children: ParseNode[];
}

/** Parses inputs with a (v17) grammar, and returns their parse trees. */
export class TreeParser {
  private g: any;
  private semantics: any;
  private startRule: string;

  constructor(grammar: GrammarLike, startRule: string) {
    this.g = grammar;
    if (typeof this.g.createSemantics !== 'function') {
      throw new Error('Corpus support currently requires an ohm-js v17 grammar');
    }
    this.startRule = startRule;
    const node = (w: any, rule: string, iterElement: boolean, children: ParseNode[]) => ({
      rule,
      start: w.source.startIdx,
      end: w.source.endIdx,
      iterElement,
      children,
    });
    // Each action returns the nodes for the wrapper's subtree. `inIter` marks
    // the elements of an iteration.
    this.semantics = this.g.createSemantics().addOperation('nodes(inIter)', {
      _nonterminal(this: any, ...children: any[]): ParseNode[] {
        const kids = children.flatMap(c => c.nodes(false));
        return [node(this, this.ctorName, this.args.inIter, kids)];
      },
      _iter(this: any, ...children: any[]): ParseNode[] {
        return children.flatMap(c => {
          const ns: ParseNode[] = c.nodes(true);
          // A terminal element: represent it as a node, so it can be deleted.
          if (ns.length === 0 && c.source.endIdx > c.source.startIdx) {
            return [node(c, '_terminal', true, [])];
          }
          return ns;
        });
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
    return this.semantics(m).nodes(false)[0];
  }
}

export function* walk(node: ParseNode): Generator<ParseNode> {
  yield node;
  for (const c of node.children) yield* walk(c);
}

const MAX_SHRINK_CANDIDATES = 300;

/**
 * Wraps an arbitrary of valid inputs, so that its values shrink using the
 * grammar: by parsing the (failing) input, and trying smaller inputs derived
 * from its parse tree. In the spirit of Perses (Sun et al., ICSE 2018) and
 * Hierarchical Delta Debugging (Misherghi & Su, ICSE 2006).
 *
 * Unlike the shrinking built into `grammarArbitrary`, this works on *any*
 * valid input, e.g. one derived from a real-world corpus.
 */
class TreeShrinkingArbitrary extends fc.Arbitrary<string> {
  private inner: fc.Arbitrary<string>;
  private parser: TreeParser;
  private accepts: (input: string) => boolean;
  private canReplace: (outer: string, inner: string) => boolean;
  private simplest: (rule: string) => string[];

  constructor(
    inner: fc.Arbitrary<string>,
    parser: TreeParser,
    accepts: (input: string) => boolean,
    canReplace: (outer: string, inner: string) => boolean,
    simplest: (rule: string) => string[]
  ) {
    super();
    this.inner = inner;
    this.parser = parser;
    this.accepts = accepts;
    this.canReplace = canReplace;
    this.simplest = simplest;
  }

  generate(mrng: fc.Random, biasFactor: number | undefined): fc.Value<string> {
    return new fc.Value(this.inner.generate(mrng, biasFactor).value, undefined);
  }

  canShrinkWithoutContext(value: unknown): value is string {
    return typeof value === 'string' && this.accepts(value);
  }

  shrink(value: string): fc.Stream<fc.Value<string>> {
    const root = this.parser.parse(value);
    if (!root) return fc.Stream.nil();
    const candidates = new Set<string>();
    const splice = (start: number, end: number, replacement: string) =>
      candidates.add(value.slice(0, start) + replacement + value.slice(end));

    for (const node of walk(root)) {
      // Delete an element of an iteration.
      if (node.iterElement) splice(node.start, node.end, '');
      // Replace the node with one of the simplest known fragments of the same rule.
      for (const f of this.simplest(node.rule)) {
        if (f.length < node.end - node.start) splice(node.start, node.end, f);
      }
      // Hoist: replace the node with a descendant that can take its place.
      for (const d of walk(node)) {
        if (
          d !== node &&
          d.end - d.start < node.end - node.start &&
          this.canReplace(node.rule, d.rule)
        ) {
          splice(node.start, node.end, value.slice(d.start, d.end));
        }
      }
    }
    // Simplify whitespace.
    candidates.add(value.replace(/\s+/g, ' ').trim());

    const sorted = [...candidates]
      .filter(c => c.length < value.length || (c.length === value.length && c < value))
      .sort((a, b) => a.length - b.length)
      .slice(0, MAX_SHRINK_CANDIDATES);
    return fc.Stream.of(...sorted)
      .filter(c => this.accepts(c))
      .map(c => new fc.Value(c, undefined));
  }
}

export interface CorpusMutationOptions extends GrammarArbitraryOptions {
  /** Max number of subtree replacements per input. Default: 2. */
  maxMutations?: number;
  /** How many fresh derivations to generate per rule, as replacements. Default: 8. */
  generatedPerRule?: number;
}

/**
 * Generates inputs by mutating a corpus of existing, valid inputs, in the
 * style of LangFuzz (Holler et al., USENIX Security 2012): parse each input
 * with the grammar, and replace a few subtrees with *fragments* of the same
 * rule, taken from elsewhere in the corpus or freshly generated from the
 * grammar.
 *
 * The results are filtered for validity (unless `validOnly: false`), and
 * shrink using the grammar (see `TreeShrinkingArbitrary`).
 */
export function corpusMutationArbitrary(
  grammar: GrammarLike,
  corpus: string[],
  opts: CorpusMutationOptions = {}
): fc.Arbitrary<string> {
  const startRule = opts.startRule ?? grammar.defaultStartRule;
  if (!startRule) {
    throw new Error('Grammar has no default start rule; please specify `startRule`');
  }
  const parser = new TreeParser(grammar, startRule);
  const accepts = makeMatchPredicate(grammar, startRule);

  // Parse the corpus, and index its fragments by rule.
  const inputs = corpus.map((text, i) => {
    const root = parser.parse(text);
    if (!root) throw new Error(`Corpus input ${i} doesn't match the grammar`);
    return {text, nodes: [...walk(root)].filter(n => n.rule !== '_terminal')};
  });
  const fragments = new Map<string, Set<string>>();
  for (const {text, nodes} of inputs) {
    for (const n of nodes) {
      if (!fragments.has(n.rule)) fragments.set(n.rule, new Set());
      fragments.get(n.rule)!.add(text.slice(n.start, n.end));
    }
  }

  // Add some freshly generated fragments for each (non-parameterized) rule.
  const gen = new GrammarGenerator(grammar, opts);
  for (const [rule, set] of fragments) {
    if (grammar.rules[rule]?.formals.length) continue;
    let arb: fc.Arbitrary<string>;
    try {
      arb = gen.ruleArbitrary(rule, opts.extraDepth ?? 2).map(f => render(f));
    } catch {
      continue; // E.g. a rule with no finite derivation.
    }
    for (const s of fc.sample(arb, {numRuns: opts.generatedPerRule ?? 8, seed: 0})) set.add(s);
  }
  const pool = new Map([...fragments].map(([rule, set]) => [rule, [...set]]));

  const mutation = fc.tuple(fc.nat(), fc.nat());
  const raw = fc
    .tuple(
      fc.nat({max: inputs.length - 1}),
      fc.array(mutation, {minLength: 1, maxLength: opts.maxMutations ?? 2})
    )
    .map(([i, ms]) => {
      const {text, nodes} = inputs[i];
      // Apply the replacements right to left, skipping any that overlap.
      const chosen = ms
        .map(([n, f]) => {
          const node = nodes[n % nodes.length];
          const options = pool.get(node.rule)!;
          return {node, replacement: options[f % options.length]};
        })
        .sort((a, b) => b.node.start - a.node.start);
      let result = text;
      let limit = Infinity;
      for (const {node, replacement} of chosen) {
        if (node.end > limit) continue;
        result = result.slice(0, node.start) + replacement + result.slice(node.end);
        limit = node.start;
      }
      return result;
    });

  const filtered =
    opts.validOnly === false
      ? raw
      : boundedFilter(raw, accepts, 200, () => {
          throw new Error('Could not generate a valid mutation of the corpus');
        });
  // Shrinking: a node can be replaced by a descendant of the same rule, or a
  // rule it derives via unit productions (e.g. `Value` -> `String`).
  const analysis = new HeightAnalysis(grammar);
  const canReplace = (outer: string, inner: string) => {
    if (outer === inner) return true;
    if (!grammar.rules[outer] || grammar.rules[outer].formals.length > 0) return false;
    return analysis
      .unitClosure(makeApply(grammar, outer))
      .has(applyKey(makeApply(grammar, inner)));
  };
  const simplest = new Map(
    [...pool].map(([rule, fs]) => [
      rule,
      [...fs].sort((a, b) => a.length - b.length).slice(0, 2),
    ])
  );
  return new TreeShrinkingArbitrary(
    filtered,
    parser,
    accepts,
    (o, i) => {
      try {
        return canReplace(o, i);
      } catch {
        return false;
      }
    },
    rule => simplest.get(rule) ?? []
  );
}
