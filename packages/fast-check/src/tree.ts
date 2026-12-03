import fc from 'fast-check';

/**
 * Generated values are *derivation trees* rather than flat strings, so that
 * shrinking can work at the level of the grammar (see `HoistingArbitrary`).
 *
 * A `Frag` is a sequence of literal text, rule-application nodes, and
 * (invisible) coverage marks.
 */
export type Frag = Array<string | Node | Mark>;

/**
 * Records that a particular alternative was chosen during generation. Marks
 * don't contribute any text; they're used to measure coverage.
 */
export class Mark {
  readonly id: number;
  constructor(id: number) {
    this.id = id;
  }
}

export function isNode(p: string | Node | Mark): p is Node {
  return typeof p !== 'string' && !(p instanceof Mark);
}

/** Calls `f` with the id of every mark in `frag` (including in nested nodes). */
export function forEachMark(frag: Frag, f: (id: number) => void) {
  for (const p of frag) {
    if (p instanceof Mark) f(p.id);
    else if (typeof p !== 'string') forEachMark(p.parts, f);
  }
}

export interface Node {
  /** The (fully-instantiated) rule application, e.g. `Exp` or `ListOf<Exp,",">`. */
  readonly rule: string;
  readonly parts: Frag;
}

const textCache = new WeakMap<Node, string>();

export function render(frag: Frag): string {
  let ans = '';
  for (const p of frag) {
    if (typeof p === 'string') ans += p;
    else if (isNode(p)) ans += nodeText(p);
  }
  return ans;
}

export function nodeText(node: Node): string {
  let s = textCache.get(node);
  if (s === undefined) {
    s = render(node.parts);
    textCache.set(node, s);
  }
  return s;
}

/** Concatenates fragments, avoiding copies where possible. */
export function concat(frags: Frag[]): Frag {
  let nonEmpty = 0;
  let last: Frag = [];
  for (const f of frags) {
    if (f.length > 0) {
      nonEmpty++;
      last = f;
    }
  }
  return nonEmpty <= 1 ? last : frags.flat();
}

// How to keep shrinking a node after it has been moved (hoisted) somewhere
// else in the tree: the arbitrary that generated its parts, and the
// fast-check context for those parts.
interface Provenance {
  arb: fc.Arbitrary<Frag>;
  ctx: unknown;
}
const provenance = new WeakMap<Node, Provenance>();

function makeNode(rule: string, value: fc.Value<Frag>, arb: fc.Arbitrary<Frag>): Node {
  const node: Node = {rule, parts: value.value};
  provenance.set(node, {arb, ctx: value.context});
  return node;
}

const MAX_HOIST_CANDIDATES = 32;

/**
 * Wraps the arbitrary for a rule body, producing a single `Node`.
 *
 * Shrinking first tries *hoisting*: replacing the node with one of its
 * descendants that could also appear in its place — an application of the
 * same rule, or of a rule reachable from it via unit productions (e.g.
 * `Value = Object | String | ...` lets a `String` nested anywhere inside an
 * `Object` replace the whole thing). This is the key to good shrinking for
 * recursive structures: it removes whole layers of nesting in one step,
 * which element-wise shrinking can't do (e.g. the mandatory first element
 * of `"[" Value ("," Value)* "]"`).
 *
 * After that, it falls back to shrinking the body normally.
 */
export class HoistingArbitrary extends fc.Arbitrary<Frag> {
  private rule: string;
  private body: fc.Arbitrary<Frag>;
  private canReplace: (outer: string, inner: string) => boolean;

  constructor(
    rule: string,
    body: fc.Arbitrary<Frag>,
    canReplace: (outer: string, inner: string) => boolean
  ) {
    super();
    this.rule = rule;
    this.body = body;
    this.canReplace = canReplace;
  }

  generate(mrng: fc.Random, biasFactor: number | undefined): fc.Value<Frag> {
    const v = this.body.generate(mrng, biasFactor);
    return new fc.Value([makeNode(this.rule, v, this.body)], undefined);
  }

  canShrinkWithoutContext(value: unknown): value is Frag {
    return false;
  }

  shrink(value: Frag, _context: unknown): fc.Stream<fc.Value<Frag>> {
    const node = value[0] as Node;
    const prov = provenance.get(node)!;
    const hoists = fc.Stream.of(...this.hoistCandidates(node)).map(
      n => new fc.Value<Frag>([n], undefined)
    );
    const rest = prov.arb
      .shrink(node.parts, prov.ctx)
      .map(v => new fc.Value([makeNode(node.rule, v, prov.arb)], undefined));
    return hoists.join(rest);
  }

  private hoistCandidates(root: Node): Node[] {
    const found: Node[] = [];
    const visit = (frag: Frag) => {
      for (const p of frag) {
        if (!isNode(p)) continue;
        if (this.canReplace(root.rule, p.rule)) found.push(p);
        visit(p.parts);
      }
    };
    visit(root.parts);

    // Smallest first; skip duplicates.
    const rootLen = nodeText(root).length;
    const seen = new Set<string>();
    return found
      .map(n => ({n, text: nodeText(n)}))
      .filter(({text}) => text.length < rootLen)
      .sort((a, b) => a.text.length - b.text.length)
      .filter(({text}) => !seen.has(text) && (seen.add(text), true))
      .slice(0, MAX_HOIST_CANDIDATES)
      .map(({n}) => n);
  }
}
