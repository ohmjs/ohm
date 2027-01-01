import {IterationNode, NonterminalNode} from './nodes.js';

// Converts a CST built with v18 nodes (see `ListNode`, `OptNode`, and
// `SeqNode`) into the v17 shape that `Semantics` expects: each iteration
// becomes one IterationNode per column, and sequences are flattened into their
// parent. The grammar must have uniform arity under v17 rules (see
// `findV17ArityError` in GrammarDecl.js).
//
// Nonterminals can be shared between trees (through the memo table), so
// conversions are cached to preserve node identity.

const cache = new WeakMap();

export function toV17Cst(node) {
  if (!node.isNonterminal()) {
    return node;
  }
  let result = cache.get(node);
  if (!result) {
    const children = [];
    const childOffsets = [];
    for (let i = 0; i < node.children.length; i++) {
      pushV17Bindings(node.children[i], node.childOffsets[i], children, childOffsets);
    }
    result = new NonterminalNode(node.ruleName, children, childOffsets, node.matchLength);
    cache.set(node, result);
  }
  return result;
}

// Push the v17 bindings corresponding to `node` (at `offset`) onto `children`
// and `offsets`. A sequence contributes one binding per child, and a list or
// optional contributes one IterationNode per column.
function pushV17Bindings(node, offset, children, offsets) {
  if (node.isSeq()) {
    for (let i = 0; i < node.children.length; i++) {
      pushV17Bindings(node.children[i], node.childOffsets[i], children, offsets);
    }
  } else if (node.isList() || node.isOptional()) {
    const arity = node.v17Arity;
    const cols = [];
    const colOffsets = [];
    for (let c = 0; c < arity; c++) {
      cols.push([]);
      colOffsets.push([]);
    }
    for (let r = 0; r < node.children.length; r++) {
      const rowChildren = [];
      const rowOffsets = [];
      pushV17Bindings(node.children[r], node.childOffsets[r], rowChildren, rowOffsets);
      if (rowChildren.length !== arity) {
        throw new Error(
          `Internal error: expected ${arity} bindings per row, got ${rowChildren.length}`
        );
      }
      for (let c = 0; c < arity; c++) {
        cols[c].push(rowChildren[c]);
        colOffsets[c].push(rowOffsets[c]);
      }
    }
    for (let c = 0; c < arity; c++) {
      children.push(
        new IterationNode(cols[c], colOffsets[c], node.matchLength, node.isOptional())
      );
      offsets.push(offset);
    }
  } else {
    children.push(toV17Cst(node));
    offsets.push(offset);
  }
}
