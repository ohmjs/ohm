/**
 * Forward compatibility layer: provides v18-style API on top of the v17 engine.
 *
 * Grammars created by this module use v18 arity rules, and matching them builds
 * v18-style CST nodes directly. Importing it also patches MatchResult with v18
 * methods (getCstRoot, etc.). Usage:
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

const buildOptions = {eliminateLookaheads: true, v18: true};

const v18Grammars = new WeakSet();

function toV18Grammar(g) {
  v18Grammars.add(g);

  const inheritedInitializer = g._matchStateInitializer;
  g._matchStateInitializer = function (state) {
    if (inheritedInitializer) inheritedInitializer.call(this, state);
    // Initializers are inherited by subgrammars, which may be ordinary v17 grammars.
    if (v18Grammars.has(state.grammar)) {
      state._rowBasedIteration = true;
    }
  };

  // TODO: Support semantics on the v18 CST. The v17 implementation assumes column-based
  // iteration, and would silently pass the wrong children to semantic actions.
  g.createSemantics = g.extendSemantics = () => {
    throw new Error(
      "Semantics are not yet supported for grammars created with 'ohm-js/v18'. " +
        'Use getCstRoot() on the match result to access the CST.'
    );
  };
  return g;
}

export function grammar(source, optNamespace) {
  return toV18Grammar(_grammar(source, optNamespace, buildOptions));
}

export function grammars(source, optNamespace) {
  const ns = _grammars(source, optNamespace, buildOptions);
  Object.values(ns).forEach(toV18Grammar);
  return ns;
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

// ===== CST adapter =====

/**
 * Build a v18-style CST from a successful match of a v18 grammar. The interpreter
 * has already built the tree in the right shape; this resolves relative offsets to
 * absolute source positions, and wraps the nodes in the v18 API.
 */
export function getCstRoot(matchResult) {
  if (!matchResult.succeeded()) {
    throw new Error('Cannot get CST root: no successful match');
  }
  if (!v18Grammars.has(matchResult.matcher.grammar)) {
    throw new Error(
      "Cannot get CST root: the grammar was not created with 'ohm-js/v18'. " +
        "Use grammar() or grammars() from 'ohm-js/v18' instead."
    );
  }
  const {input, _cst, _cstOffset} = matchResult;
  return adaptNode(_cst, _cstOffset, _cstOffset, input);
}

/**
 * - absStart: absolute start index of `node` in the input
 * - enclosingStart: absolute start index of the closest enclosing nonterminal
 */
function adaptNode(node, absStart, enclosingStart, input) {
  const absEnd = absStart + node.matchLength;

  if (node.isTerminal()) {
    return new TerminalAdapter(absStart, absEnd, input);
  }

  // Offsets are always relative to the closest nonterminal, which may be `node` itself.
  const base = node.isNonterminal() ? absStart : enclosingStart;
  const children = node.children.map((child, i) =>
    adaptNode(child, base + node.childOffsets[i], base, input)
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
  if (node.isOptional()) {
    return new OptNode(children[0], source, sourceString);
  }
  if (node.isList()) {
    return new ListNode(children, source, sourceString);
  }
  if (node.isSeq()) {
    return new SeqNode(children, source, sourceString);
  }
  throw new Error(`Unexpected CST node: ${node.ctorName}`);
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
