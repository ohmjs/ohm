/**
 * Forward compatibility layer: provides the v18 API on top of the interpreter.
 *
 * Importing this module patches MatchResult with the methods exposed by v18
 * (getCstRoot, use, detach) and re-exports the standard ohm-js API with v18
 * grammar building options. Usage:
 *
 *   import { grammar } from 'ohm-js/v18';
 *   const g = grammar('G { greeting = "hello" "world" }');
 *   const result = g.match('helloworld');
 *   if (result.succeeded()) {
 *     const root = result.getCstRoot();
 *     // work with v18-style CST nodes
 *   }
 */

import {_grammar, _grammars} from './main.js';
import {MatchResult} from './MatchResult.js';

const buildOptions = {eliminateLookaheads: true, v18: true};

export function grammar(source, optNamespace) {
  return _grammar(source, optNamespace, buildOptions);
}

export function grammars(source, optNamespace) {
  return _grammars(source, optNamespace, buildOptions);
}

// ===== CST helpers =====

/**
 * Annotate a native match tree with source intervals and source strings, and
 * return its root. The native nodes are returned directly (not copied).
 *
 * Uses (absStart, baseStart) tracking to compute source positions:
 * - absStart: absolute start index of the node in the input
 * - baseStart: absolute start of the closest nonterminal ancestor (used as
 *   the offset base for list/optional and v17 iteration childOffsets)
 */
export function getCstRoot(matchResult) {
  if (!matchResult.succeeded()) {
    throw new Error('Cannot get CST root: no successful match');
  }
  const {input} = matchResult;
  const root = matchResult._cst;
  const rootStart = matchResult._cstOffset;
  return annotateNode(root, rootStart, rootStart, input);
}

function annotateNode(node, absStart, baseStart, input) {
  const absEnd = absStart + node.matchLength;
  node.source = {startIdx: absStart, endIdx: absEnd};
  node.sourceString = input.slice(absStart, absEnd);

  if (node.isTerminal()) {
    return node;
  }

  // Nonterminals and SeqNodes use their own start as the offset base.
  // List/optional nodes (and v17 iteration nodes) use the enclosing
  // nonterminal's start.
  let childBase;
  if (node.isSeq() || node.isNonterminal()) {
    childBase = absStart;
  } else {
    childBase = baseStart;
  }

  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    const childAbsStart = childBase + node.childOffsets[i];
    const childBaseStart = child.isNonterminal() ? childAbsStart : baseStart;
    annotateNode(child, childAbsStart, childBaseStart, input);
  }

  return node;
}

// ===== Prototype patching =====

function patchProto(proto, name, value) {
  if (!proto[name]) {
    Object.defineProperty(proto, name, {value, configurable: true, writable: true});
  }
}

// MatchResult
patchProto(MatchResult.prototype, 'getCstRoot', function () {
  return getCstRoot(this);
});
patchProto(MatchResult.prototype, 'use', function (cb) {
  return cb(this);
});
patchProto(MatchResult.prototype, 'detach', () => {});
