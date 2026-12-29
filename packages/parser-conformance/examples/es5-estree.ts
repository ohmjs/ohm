// A reference implementation of an ES5 parser: the grammar in examples/ecmascript,
// and an operation that produces an ESTree AST.
//
// It follows the ESTree spec for ES5 (https://github.com/estree/estree/blob/master/es5.md),
// with positions as `start` and `end`, and the source text of literals as `raw`,
// like most parsers. Some details that the spec leaves open:
//
// - Parentheses aren't part of the expression inside them, but they are part of
//   the nodes around it. E.g. in `(a).b`, `a` starts at 1, and `(a).b` at 0.
// - A statement ends after its semicolon. If that was inserted automatically, it
//   ends at its last token.
// - A `Program` is the entire input, including any space around it.
// - The function of a getter or setter starts at its parameter list.
// - The value of a literal is null if JSON can't represent it: for regular
//   expressions, and numbers that are too big (like `1e999`).

import fs from 'node:fs';

import * as ohm from 'ohm-js-legacy';

const grammarUrl = new URL('../../../examples/ecmascript/src/es5.ohm', import.meta.url);

/** With the reserved words of non-strict code. */
export const es5 = ohm.grammars(fs.readFileSync(grammarUrl, 'utf-8')).ES5Lax;

interface Node {
  type: string;
  start: number;
  end: number;
  [prop: string]: any;
}

const startOf = (n: any): number => n.source.startIdx;
const endOf = (n: any): number => n.source.endIdx;

/** An AST node that starts and ends where the CST node `n` does. */
const node = (n: any, type: string, props: object): Node => ({
  type,
  start: startOf(n),
  end: endOf(n),
  ...props,
});

/** A statement that ends with the semicolon `sc`, or else after `last`. */
const statement = (n: any, type: string, last: any, sc: any, props: object): Node => ({
  ...node(n, type, props),
  end: sc.isSemicolon() ? endOf(sc) : endOf(last),
});

/** A node that ends where its last child does, e.g. a statement with a body. */
const endingWith = (last: Node, n: any, type: string, props: object): Node => ({
  ...node(n, type, props),
  end: last.end,
});

/** For an optional CST node: its AST, or null. */
const optional = (opt: any): Node | null => opt.children[0]?.toESTree() ?? null;
const all = (nodes: any[]): Node[] => nodes.map(n => n.toESTree());
const items = (list: any): Node[] => all(list.asIteration().children);

const binary = (type: string) =>
  function (this: any, left: any, op: any, right: any) {
    const operator = op.sourceString;
    return node(this, type, {operator, left: left.toESTree(), right: right.toESTree()});
  };
const unary = (type: string) =>
  function (this: any, op: any, argument: any) {
    const operator = op.sourceString;
    return node(this, type, {operator, prefix: true, argument: argument.toESTree()});
  };
const postfix = function (this: any, argument: any, _spaces: any, op: any) {
  const operator = op.sourceString;
  return node(this, 'UpdateExpression', {
    operator,
    prefix: false,
    argument: argument.toESTree(),
  });
};
const member = (computed: boolean) =>
  function (this: any, object: any, _open: any, property: any, _close?: any) {
    const props = {object: object.toESTree(), property: property.toESTree(), computed};
    return node(this, 'MemberExpression', props);
  };
const computedMember = function (this: any, object: any, open: any, prop: any, close: any) {
  return member(true).call(this, object, open, prop, close);
};
const namedMember = function (this: any, object: any, dot: any, prop: any) {
  return member(false).call(this, object, dot, prop);
};
const call = function (this: any, callee: any, args: any) {
  const props = {callee: callee.toESTree(), arguments: args.toList()};
  return node(this, 'CallExpression', props);
};
/** A statement that ends with another one, which is its `body`. */
const withBody = (n: any, type: string, props: object, bodyNode: any): Node => {
  const body = bodyNode.toESTree();
  return endingWith(body, n, type, {...props, body});
};
const forStatement = (n: any, init: Node | null, test: any, update: any, body: any): Node => {
  const props = {init, test: optional(test), update: optional(update)};
  return withBody(n, 'ForStatement', props, body);
};
const jump = (type: string) =>
  function (this: any, keyword: any, _spaces: any, label: any, sc: any) {
    const last = label.children[0] ?? keyword;
    return statement(this, type, last, sc, {label: optional(label)});
  };

const switchCase = (n: any, test: Node | null, colon: any, body: any): Node => {
  const consequent = all(body.children);
  const end = consequent.at(-1)?.end ?? endOf(colon);
  return {...node(n, 'SwitchCase', {test, consequent}), end};
};

/** A `VariableDeclaration`, without its semicolon. */
const variables = (keyword: any, last: any, declarations: Node[]): Node => ({
  type: 'VariableDeclaration',
  start: startOf(keyword),
  end: endOf(last),
  declarations,
  kind: 'var',
});

/** The body of a program or function, with its directives marked. */
function withDirectives(body: Node[]): Node[] {
  for (const s of body) {
    const e = s.type === 'ExpressionStatement' ? s.expression : null;
    // It isn't a directive if it has parentheses around it.
    if (typeof e?.value !== 'string' || e.start !== s.start) break;
    s.directive = e.raw.slice(1, -1);
  }
  return body;
}

const functionBody = (open: any, body: any, close: any): Node => ({
  type: 'BlockStatement',
  start: startOf(open),
  end: endOf(close),
  body: body.toList(),
});

/** A getter or setter. */
const accessor = (
  n: any,
  kind: string,
  key: any,
  paren: any,
  params: Node[],
  body: Node
): Node => {
  const value = {
    type: 'FunctionExpression',
    start: startOf(paren),
    end: body.end,
    id: null,
    params,
    body,
  };
  return node(n, 'Property', {key: key.toESTree(), value, kind});
};

const functionNode = (n: any, type: string, id: any, params: any, body: Node): Node =>
  node(n, type, {id: id?.toESTree() ?? null, params: items(params), body});

const literal = (n: any, value: unknown): Node =>
  node(n, 'Literal', {value, raw: n.sourceString});

const ESCAPES: Record<string, string> = {
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
};

const semantics = es5.createSemantics();

/** Whether a semicolon is really there, i.e., it isn't inserted automatically. */
semantics.addOperation<boolean>('isSemicolon', {
  sc(_spaces, end) {
    return end.sourceString === ';';
  },
});

/** The value of (part of) a string, or an identifier's name. */
semantics.addOperation<string>('cooked', {
  _terminal() {
    return this.sourceString;
  },
  _nonterminal(...children) {
    return children.map(c => c.cooked()).join('');
  },
  _iter(...children) {
    return children.map(c => c.cooked()).join('');
  },
  stringLiteral(_open, chars, _close) {
    return chars.cooked();
  },
  lineContinuation(_backslash, _newline) {
    return '';
  },
  identifierStart_escaped(_backslash, escape) {
    return escape.cooked();
  },
  doubleStringCharacter_escaped(_backslash, escape) {
    return escape.cooked();
  },
  singleStringCharacter_escaped(_backslash, escape) {
    return escape.cooked();
  },
  singleEscapeCharacter(c) {
    return ESCAPES[c.sourceString] ?? c.sourceString;
  },
  octalEscapeSequence(_) {
    return String.fromCharCode(parseInt(this.sourceString, 8));
  },
  hexEscapeSequence(_x, _1, _2) {
    return String.fromCharCode(parseInt(this.sourceString.slice(1), 16));
  },
  unicodeEscapeSequence(_u, _1, _2, _3, _4) {
    return String.fromCharCode(parseInt(this.sourceString.slice(1), 16));
  },
});

/** For rules that produce a list of nodes, rather than a single one. */
semantics.addOperation<Node[]>('toList', {
  Arguments(_open, args, _close) {
    return items(args);
  },
  FunctionBody(_directives, elements) {
    return withDirectives(all(elements.children));
  },
});

semantics.addOperation<Node | null>('toESTree', {
  Program(_directives, elements) {
    const body = withDirectives(all(elements.children));
    return {type: 'Program', start: 0, end: this.source.sourceString.length, body};
  },

  // Tokens

  identifier(name) {
    return name.toESTree();
  },
  identifierName(_first, _rest) {
    return node(this, 'Identifier', {name: this.cooked()});
  },
  this(_) {
    return node(this, 'ThisExpression', {});
  },
  nullLiteral(_) {
    return literal(this, null);
  },
  booleanLiteral(value) {
    return literal(this, value.sourceString === 'true');
  },
  octalIntegerLiteral(_zero, digits) {
    const value = [...digits.sourceString].reduce((n, d) => n * 8 + Number(d), 0);
    return literal(this, Number.isFinite(value) ? value : null);
  },
  hexIntegerLiteral(_prefix, _digits) {
    const value = Number(this.sourceString);
    return literal(this, Number.isFinite(value) ? value : null);
  },
  decimalLiteral(_) {
    const value = Number(this.sourceString);
    return literal(this, Number.isFinite(value) ? value : null);
  },
  stringLiteral(_open, _chars, _close) {
    return literal(this, this.cooked());
  },
  regularExpressionLiteral(_open, body, _close, flags) {
    const regex = {pattern: body.sourceString, flags: flags.sourceString};
    return {...literal(this, null), regex};
  },

  // Expressions

  PrimaryExpression_parenExpr(_open, expr, _close) {
    return expr.toESTree();
  },
  ArrayLiteral(_open, list, _close) {
    const elements = items(list);
    // What follows the last comma isn't an element, if there's nothing there.
    if (elements.at(-1) === null) elements.pop();
    return node(this, 'ArrayExpression', {elements});
  },
  AssignmentExpressionOrElision_elision() {
    return null;
  },
  ObjectLiteral_noTrailingComma(_open, properties, _close) {
    return node(this, 'ObjectExpression', {properties: items(properties)});
  },
  ObjectLiteral_trailingComma(_open, properties, _comma, _close) {
    return node(this, 'ObjectExpression', {properties: items(properties)});
  },
  PropertyAssignment_getter(_get, key, paren, _close, open, body, close) {
    return accessor(this, 'get', key, paren, [], functionBody(open, body, close));
  },
  PropertyAssignment_setter(_set, key, paren, param, _close, open, body, close) {
    return accessor(this, 'set', key, paren, all([param]), functionBody(open, body, close));
  },
  PropertyAssignment_simple(key, _colon, value) {
    const props = {key: key.toESTree(), value: value.toESTree(), kind: 'init'};
    return node(this, 'Property', props);
  },

  MemberExpression_arrayRefExp: computedMember,
  MemberExpression_propRefExp: namedMember,
  MemberExpression_newExp(_new, callee, args) {
    const props = {callee: callee.toESTree(), arguments: args.toList()};
    return node(this, 'NewExpression', props);
  },
  NewExpression_newExp(_new, callee) {
    return node(this, 'NewExpression', {callee: callee.toESTree(), arguments: []});
  },
  CallExpression_arrayRefExp: computedMember,
  CallExpression_propRefExp: namedMember,
  CallExpression_callExpExp: call,
  CallExpression_memberExpExp: call,

  PostfixExpression_postIncrement: postfix,
  PostfixExpression_postDecrement: postfix,
  UnaryExpression_deleteExp: unary('UnaryExpression'),
  UnaryExpression_voidExp: unary('UnaryExpression'),
  UnaryExpression_typeofExp: unary('UnaryExpression'),
  UnaryExpression_preIncrement: unary('UpdateExpression'),
  UnaryExpression_preDecrement: unary('UpdateExpression'),
  UnaryExpression_unaryPlus: unary('UnaryExpression'),
  UnaryExpression_unaryMinus: unary('UnaryExpression'),
  UnaryExpression_bnot: unary('UnaryExpression'),
  UnaryExpression_lnot: unary('UnaryExpression'),

  MultiplicativeExpression_mul: binary('BinaryExpression'),
  MultiplicativeExpression_div: binary('BinaryExpression'),
  MultiplicativeExpression_mod: binary('BinaryExpression'),
  AdditiveExpression_add: binary('BinaryExpression'),
  AdditiveExpression_sub: binary('BinaryExpression'),
  ShiftExpression_lsl: binary('BinaryExpression'),
  ShiftExpression_lsr: binary('BinaryExpression'),
  ShiftExpression_asr: binary('BinaryExpression'),
  RelationalExpression_lt: binary('BinaryExpression'),
  RelationalExpression_gt: binary('BinaryExpression'),
  RelationalExpression_le: binary('BinaryExpression'),
  RelationalExpression_ge: binary('BinaryExpression'),
  RelationalExpression_instanceOfExp: binary('BinaryExpression'),
  RelationalExpression_inExp(left, _guard, op, right) {
    return binary('BinaryExpression').call(this, left, op, right);
  },
  EqualityExpression_equal: binary('BinaryExpression'),
  EqualityExpression_notEqual: binary('BinaryExpression'),
  EqualityExpression_eq: binary('BinaryExpression'),
  EqualityExpression_notEq: binary('BinaryExpression'),
  BitwiseANDExpression_band: binary('BinaryExpression'),
  BitwiseXORExpression_bxor: binary('BinaryExpression'),
  BitwiseORExpression_bor: binary('BinaryExpression'),
  LogicalANDExpression_land: binary('LogicalExpression'),
  LogicalORExpression_lor: binary('LogicalExpression'),
  ConditionalExpression_conditional(test, _question, consequent, _colon, alternate) {
    return node(this, 'ConditionalExpression', {
      test: test.toESTree(),
      consequent: consequent.toESTree(),
      alternate: alternate.toESTree(),
    });
  },
  AssignmentExpression_assignment: binary('AssignmentExpression'),
  Expression_commaExp(left, _comma, right) {
    // Flatten `a, b, c`, but not `(a, b), c`.
    const isSequence = left.children[0].ctorName === 'Expression_commaExp';
    const first = left.toESTree();
    const expressions = [...(isSequence ? first.expressions : [first]), right.toESTree()];
    return node(this, 'SequenceExpression', {expressions});
  },

  // Statements

  Block(_open, list, _close) {
    return node(this, 'BlockStatement', {body: all(list.children[0].children)});
  },
  VariableStatement(keyword, list, sc) {
    const ans = variables(keyword, list, items(list.children[0]));
    return sc.isSemicolon() ? {...ans, end: endOf(sc)} : ans;
  },
  VariableDeclaration(id, init) {
    return node(this, 'VariableDeclarator', {id: id.toESTree(), init: optional(init)});
  },
  Initialiser(_equals, value) {
    return value.toESTree();
  },
  EmptyStatement(_semicolon) {
    return node(this, 'EmptyStatement', {});
  },
  ExpressionStatement(expr, sc) {
    return statement(this, 'ExpressionStatement', expr, sc, {expression: expr.toESTree()});
  },
  IfStatement(_if, _open, test, _close, consequent, _else, alternate) {
    const props = {
      test: test.toESTree(),
      consequent: consequent.toESTree(),
      alternate: optional(alternate),
    };
    return endingWith(props.alternate ?? props.consequent, this, 'IfStatement', props);
  },
  IterationStatement_doWhile(_do, body, _while, _open, test, close, sc) {
    const props = {body: body.toESTree(), test: test.toESTree()};
    return statement(this, 'DoWhileStatement', close, sc, props);
  },
  IterationStatement_whileDo(_while, _open, test, _close, body) {
    return withBody(this, 'WhileStatement', {test: test.toESTree()}, body);
  },
  IterationStatement_for3(_for, _open, init, _semi1, test, _semi2, update, _close, body) {
    return forStatement(this, optional(init), test, update, body);
  },
  IterationStatement_for3var(
    _for,
    _open,
    v,
    list,
    _semi1,
    test,
    _semi2,
    update,
    _close,
    body
  ) {
    const init = variables(v, list, items(list.children[0]));
    return forStatement(this, init, test, update, body);
  },
  IterationStatement_forIn(_for, _open, left, _in, right, _close, body) {
    const props = {left: left.toESTree(), right: right.toESTree()};
    return withBody(this, 'ForInStatement', props, body);
  },
  IterationStatement_forInVar(_for, _open, v, declaration, _in, right, _close, body) {
    const left = variables(v, declaration, all([declaration]));
    return withBody(this, 'ForInStatement', {left, right: right.toESTree()}, body);
  },
  ContinueStatement: jump('ContinueStatement'),
  BreakStatement: jump('BreakStatement'),
  ReturnStatement(keyword, _spaces, argument, sc) {
    const last = argument.children[0] ?? keyword;
    return statement(this, 'ReturnStatement', last, sc, {argument: optional(argument)});
  },
  WithStatement(_with, _open, object, _close, body) {
    return withBody(this, 'WithStatement', {object: object.toESTree()}, body);
  },
  SwitchStatement(_switch, _open, discriminant, _close, block) {
    const cases = all(block.children[0].children.slice(1, -1).flatMap(caseNodes));
    return node(this, 'SwitchStatement', {discriminant: discriminant.toESTree(), cases});
  },
  CaseClause(_case, test, colon, body) {
    return switchCase(this, test.toESTree(), colon, body);
  },
  DefaultClause(_default, colon, body) {
    return switchCase(this, null, colon, body);
  },
  LabelledStatement(label, _colon, body) {
    return withBody(this, 'LabeledStatement', {label: label.toESTree()}, body);
  },
  ThrowStatement_throwExpr(_throw, _spaces, argument, sc) {
    return statement(this, 'ThrowStatement', argument, sc, {argument: argument.toESTree()});
  },
  TryStatement_tryCatchFinally(_try, block, handler, finalizer) {
    return node(this, 'TryStatement', {
      block: block.toESTree(),
      handler: handler.toESTree(),
      finalizer: finalizer.toESTree(),
    });
  },
  TryStatement_tryFinally(_try, block, finalizer) {
    return node(this, 'TryStatement', {
      block: block.toESTree(),
      handler: null,
      finalizer: finalizer.toESTree(),
    });
  },
  TryStatement_tryCatch(_try, block, handler) {
    return node(this, 'TryStatement', {
      block: block.toESTree(),
      handler: handler.toESTree(),
      finalizer: null,
    });
  },
  Catch(_catch, _open, param, _close, body) {
    return node(this, 'CatchClause', {param: param.toESTree(), body: body.toESTree()});
  },
  Finally(_finally, block) {
    return block.toESTree();
  },
  DebuggerStatement(keyword, sc) {
    return statement(this, 'DebuggerStatement', keyword, sc, {});
  },

  // Functions

  FunctionDeclaration(_function, id, _open, params, _close, open, body, close) {
    const block = functionBody(open, body, close);
    return functionNode(this, 'FunctionDeclaration', id, params.children[0], block);
  },
  FunctionExpression_named(_function, id, _open, params, _close, open, body, close) {
    const block = functionBody(open, body, close);
    return functionNode(this, 'FunctionExpression', id, params.children[0], block);
  },
  FunctionExpression_anonymous(_function, _open, params, _close, open, body, close) {
    const block = functionBody(open, body, close);
    return functionNode(this, 'FunctionExpression', null, params.children[0], block);
  },
});

/** For the cases in a `CaseBlock`: either a `DefaultClause`, or repeated `CaseClause`s. */
const caseNodes = (n: any): any[] => (n.isIteration() ? n.children : [n]);

/** The `toAST` option for `assertConformance` and `buildCorpus`. */
export const toESTree = (match: ohm.MatchResult): unknown => semantics(match).toESTree();
