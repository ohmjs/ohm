/**
 * Preview of the v18 API.
 *
 * Grammars created via this module use the v18 arity rules, and produce v18-style CSTs.
 * Importing it also patches MatchResult with v18 methods (getCstRoot, etc.). Semantics are
 * not supported yet for these grammars. Usage:
 *
 *   import { grammar } from 'ohm-js/v18';
 *   const g = grammar('G { greeting = "hello" "world" }');
 *   const result = g.match('helloworld');
 *   if (result.succeeded()) {
 *     const root = result.getCstRoot();
 *     // work with v18-style CST nodes
 *   }
 */

import * as common from './common.js';
import {_grammar, _grammars} from './main.js';
import {MatchResult} from './MatchResult.js';

const buildOptions = {v18: true};

export function grammar(source, optNamespace) {
  return _grammar(source, optNamespace, buildOptions);
}

export function grammars(source, optNamespace) {
  return _grammars(source, optNamespace, buildOptions);
}

// ===== v18 CST node base and types =====

class V18Node {
  isNonterminal() {
    return false;
  }
  isTerminal() {
    return false;
  }
  isList() {
    return false;
  }
  isOptional() {
    return false;
  }
  isSeq() {
    return false;
  }
}

class ListNode extends V18Node {
  constructor(children, source, sourceString) {
    super();
    this.ctorName = '_list';
    this.children = children;
    this.source = source;
    this.sourceString = sourceString;
    this.matchLength = source.endIdx - source.startIdx;
  }

  isList() {
    return true;
  }

  collect(cb) {
    return this.children.map(c => (c?.isSeq() ? c.unpack(cb) : cb(c)));
  }
}

class OptNode extends V18Node {
  constructor(child, source, sourceString) {
    super();
    this.ctorName = '_opt';
    this.children = child ? [child] : [];
    this.source = source;
    this.sourceString = sourceString;
    this.matchLength = source.endIdx - source.startIdx;
  }

  isOptional() {
    return true;
  }

  ifPresent(consume, orElse) {
    const child = this.children[0];
    if (child) {
      return child.isSeq() ? child.unpack(consume) : consume(child);
    }
    if (orElse) return orElse();
    return undefined;
  }

  isPresent() {
    return this.children.length > 0;
  }

  isEmpty() {
    return this.children.length === 0;
  }
}

class SeqNode extends V18Node {
  constructor(children, source, sourceString) {
    super();
    this.ctorName = '_seq';
    this.children = children;
    this.source = source;
    this.sourceString = sourceString;
    this.matchLength = source.endIdx - source.startIdx;
  }

  isSeq() {
    return true;
  }

  unpack(cb) {
    return cb(...this.children);
  }
}

class TerminalAdapter extends V18Node {
  constructor(absStart, absEnd, input) {
    super();
    this.ctorName = '_terminal';
    this.source = {startIdx: absStart, endIdx: absEnd};
    this.sourceString = input.slice(absStart, absEnd);
    this.matchLength = absEnd - absStart;
    this.children = [];
  }

  isTerminal() {
    return true;
  }
  isLexical() {
    return false;
  }
}

class NonterminalAdapter extends V18Node {
  constructor(ctorName, absStart, absEnd, input, matchLength, adaptedChildren) {
    super();
    this.ctorName = ctorName;
    this.source = {startIdx: absStart, endIdx: absEnd};
    this.sourceString = input.slice(absStart, absEnd);
    this.matchLength = matchLength;
    this.children = adaptedChildren;
  }

  isNonterminal() {
    return true;
  }
  isLexical() {
    return common.isLexical(this.ctorName);
  }
  isSyntactic() {
    return common.isSyntactic(this.ctorName);
  }
}

// ===== CST construction =====

/**
 * Returns the root of the CST for a successful match.
 *
 * The nodes produced by the interpreter are memoized, and with incremental parsing they can be
 * reused at a different position in the input. So, they only store relative offsets. This
 * creates a tree of nodes with absolute positions.
 */
export function getCstRoot(matchResult) {
  if (!matchResult.succeeded()) {
    throw new Error('Cannot get CST root: no successful match');
  }
  if (!matchResult.matcher.grammar.isV18) {
    throw new Error(
      "getCstRoot() requires a grammar that was created with the 'ohm-js/v18' entry point"
    );
  }
  const rootStart = matchResult._cstOffset;
  return toCstNode(matchResult._cst, rootStart, rootStart, matchResult.input);
}

/**
 * - absStart: absolute start index of `node` in the input
 * - baseStart: absolute start of the closest enclosing nonterminal, which is what the
 *   `childOffsets` of lists, optionals, and sequences are relative to
 */
function toCstNode(node, absStart, baseStart, input) {
  const absEnd = absStart + node.matchLength;
  if (node.isTerminal()) {
    return new TerminalAdapter(absStart, absEnd, input);
  }

  // For nonterminals, childOffsets are relative to the node's own start.
  const base = node.isNonterminal() ? absStart : baseStart;
  const children = node.children.map((child, i) =>
    toCstNode(child, base + node.childOffsets[i], base, input)
  );
  if (node.isNonterminal()) {
    return new NonterminalAdapter(
      node.ctorName,
      absStart,
      absEnd,
      input,
      node.matchLength,
      children
    );
  }

  const source = {startIdx: absStart, endIdx: absEnd};
  const sourceString = input.slice(absStart, absEnd);
  if (node.isList()) {
    return new ListNode(children, source, sourceString);
  }
  if (node.isOptional()) {
    return new OptNode(children[0], source, sourceString);
  }
  common.assert(node.isSeq(), `unexpected node type: ${node.ctorName}`);
  return new SeqNode(children, source, sourceString);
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
