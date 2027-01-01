import {IterationNode, NonterminalNode} from './nodes.js';

// Converts a row-based v18 CST to the column-based CST shape expected by
// v17 semantics. This is done lazily so callers that traverse the v18 CST
// directly (e.g. via getCstRoot()) don't pay for the conversion.
function expandNode(node, offset) {
  if (node.isList()) {
    return expandIteration(node, offset);
  }
  return [{node: convertNode(node), offset}];
}

function expandIteration(listNode, offset) {
  const rows = [];
  for (let rowIdx = 0; rowIdx < listNode.children.length; rowIdx++) {
    const rowNode = listNode.children[rowIdx];
    const rowStart = listNode.childOffsets[rowIdx];
    const entries = [];
    if (rowNode.isSeq()) {
      for (let idx = 0; idx < rowNode.children.length; idx++) {
        const childOffset = rowStart + rowNode.childOffsets[idx];
        entries.push(...expandNode(rowNode.children[idx], childOffset));
      }
    } else {
      entries.push(...expandNode(rowNode, rowStart));
    }
    rows.push(entries);
  }

  const columns = [];
  for (let colIdx = 0; colIdx < listNode.v17Arity; colIdx++) {
    const children = [];
    const offsets = [];
    for (const row of rows) {
      children.push(row[colIdx].node);
      offsets.push(row[colIdx].offset);
    }
    columns.push({
      node: new IterationNode(children, offsets, listNode.matchLength, listNode.isOptional()),
      offset,
    });
  }
  return columns;
}

function convertNode(node) {
  if (node.isTerminal()) {
    return node;
  }

  const children = [];
  const childOffsets = [];
  for (let idx = 0; idx < node.children.length; idx++) {
    const expanded = expandNode(node.children[idx], node.childOffsets[idx]);
    for (const entry of expanded) {
      children.push(entry.node);
      childOffsets.push(entry.offset);
    }
  }

  const converted = new NonterminalNode(
    node.ruleName,
    children,
    childOffsets,
    node.matchLength
  );
  if (node.grammar) {
    converted.grammar = node.grammar;
  }
  return converted;
}

export function toV17Cst(node) {
  return convertNode(node);
}
