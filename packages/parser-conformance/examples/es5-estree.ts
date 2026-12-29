// Convert a match of the ES5 grammar to a JSON tree for comparison with Acorn.
//
// We use https://github.com/estree/estree/blob/master/es5.md with `raw` for
// literal source text and half-open UTF-16 offsets (`start`, `end`).
//
// - Parentheses belong to the enclosing node. In `(a).b`, `a` starts at 1
//   and the member expression starts at 0.
// - A statement includes an explicit semicolon. With automatic semicolon
//   insertion it ends at the last token, before any whitespace or comments.
// - Program spans the entire input, including leading and trailing whitespace.
// - A getter or setter's function starts at the opening parenthesis.
// - Regular expressions and non-finite numbers have `value: null`. We keep
//   the pattern and flags in `regex`.

import fs from 'node:fs';

import * as ohm from 'ohm-js-legacy';
import type {Node as CST} from 'ohm-js-legacy';

const grammarUrl = new URL('../../../examples/ecmascript/src/es5.ohm', import.meta.url);

/** ES5Lax uses the reserved words for non-strict code. */
export const es5 = ohm.grammars(fs.readFileSync(grammarUrl, 'utf-8')).ES5Lax;

interface Node {
  type: string;
  start: number;
  end: number;
  [prop: string]: any;
}

const startOf = (n: CST): number => n.source.startIdx;
const endOf = (n: CST): number => n.source.endIdx;

/** Most AST nodes span the same text as the corresponding Ohm node. */
const node = (n: CST, type: string, props: object, end = endOf(n)): Node => ({
  type,
  start: startOf(n),
  end,
  ...props,
});

const statement = (n: CST, type: string, last: CST, sc: CST, props: object): Node =>
  node(n, type, props, endOf(sc.isSemicolon() ? sc : last));

/** For an optional CST node: its AST, or null. */
const optional = (opt: CST): Node | null => opt.children[0]?.toESTree() ?? null;
const all = (nodes: CST[]): Node[] => nodes.map(n => n.toESTree());
const items = (list: CST): Node[] => all(list.asIteration().children);

const binary = (type: string): ohm.Action<Node> =>
  function (left, op, right) {
    const operator = op.sourceString;
    return node(this, type, {operator, left: left.toESTree(), right: right.toESTree()});
  };
const binaryExpression = binary('BinaryExpression');
const unary = (type: string): ohm.Action<Node> =>
  function (op, argument) {
    const operator = op.sourceString;
    return node(this, type, {operator, prefix: true, argument: argument.toESTree()});
  };
const postfix: ohm.Action<Node> = function (argument, _spaces, op) {
  const operator = op.sourceString;
  return node(this, 'UpdateExpression', {
    operator,
    prefix: false,
    argument: argument.toESTree(),
  });
};
const member = (n: CST, object: CST, property: CST, computed: boolean) =>
  node(n, 'MemberExpression', {
    object: object.toESTree(),
    property: property.toESTree(),
    computed,
  });
const computedMember: ohm.Action<Node> = function (object, _open, prop, _close) {
  return member(this, object, prop, true);
};
const namedMember: ohm.Action<Node> = function (object, _dot, prop) {
  return member(this, object, prop, false);
};
const call: ohm.Action<Node> = function (callee, args) {
  const props = {callee: callee.toESTree(), arguments: args.toList()};
  return node(this, 'CallExpression', props);
};
/** A statement that ends with another one, which is its `body`. */
const withBody = (n: CST, type: string, props: object, bodyNode: CST): Node => {
  const body = bodyNode.toESTree();
  return node(n, type, {...props, body}, body.end);
};
const forStatement = (n: CST, init: Node | null, test: CST, update: CST, body: CST): Node => {
  const props = {init, test: optional(test), update: optional(update)};
  return withBody(n, 'ForStatement', props, body);
};
const jump = (type: string): ohm.Action<Node> =>
  function (keyword, _spaces, label, sc) {
    const last = label.children[0] ?? keyword;
    return statement(this, type, last, sc, {label: optional(label)});
  };

const switchCase = (n: CST, test: Node | null, colon: CST, body: CST): Node => {
  const consequent = all(body.children);
  const end = consequent.at(-1)?.end ?? endOf(colon);
  return node(n, 'SwitchCase', {test, consequent}, end);
};

const tryStatement = (n: CST, block: CST, handler: CST | null, finalizer: CST | null) =>
  node(n, 'TryStatement', {
    block: block.toESTree(),
    handler: handler?.toESTree() ?? null,
    finalizer: finalizer?.toESTree() ?? null,
  });

/** A `VariableDeclaration`, without its semicolon. */
const variables = (keyword: CST, last: CST, declarations: Node[]): Node => ({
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

const functionBody = (open: CST, body: CST, close: CST): Node => ({
  type: 'BlockStatement',
  start: startOf(open),
  end: endOf(close),
  body: body.toList(),
});

/** A getter or setter. */
const accessor = (
  n: CST,
  kind: string,
  key: CST,
  paren: CST,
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

const functionNode = (n: CST, type: string, id: CST | null, params: CST, body: Node): Node =>
  node(n, type, {id: id?.toESTree() ?? null, params: items(params), body});

const literal = (n: CST, value: unknown): Node =>
  node(n, 'Literal', {value, raw: n.sourceString});

const numberLiteral = (n: CST, value = Number(n.sourceString)) =>
  literal(n, Number.isFinite(value) ? value : null);

const ESCAPES: Record<string, string> = {
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
};

const semantics = es5.createSemantics();

/** Only an explicit semicolon contributes to the statement's end offset. */
semantics.addOperation<boolean>('isSemicolon', {
  sc(_spaces, end) {
    return end.sourceString === ';';
  },
});

/** Decode escapes in strings and identifiers. */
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

/** Rules that produce a list of nodes. */
semantics.addOperation<Node[]>('toList', {
  Arguments(_open, args, _close) {
    return items(args);
  },
  FunctionBody(_directives, elements) {
    return withDirectives(all(elements.children));
  },
  CaseBlock_withDefault(_open, before, fallback, after, _close) {
    return all([...before.children, fallback, ...after.children]);
  },
  CaseBlock_withoutDefault(_open, cases, _close) {
    return all(cases.children);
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
    return numberLiteral(this, parseInt(digits.sourceString, 8));
  },
  hexIntegerLiteral(_prefix, _digits) {
    return numberLiteral(this);
  },
  decimalLiteral(_) {
    return numberLiteral(this);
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
    // A trailing comma adds no element. Earlier elisions are holes.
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

  MultiplicativeExpression_mul: binaryExpression,
  MultiplicativeExpression_div: binaryExpression,
  MultiplicativeExpression_mod: binaryExpression,
  AdditiveExpression_add: binaryExpression,
  AdditiveExpression_sub: binaryExpression,
  ShiftExpression_lsl: binaryExpression,
  ShiftExpression_lsr: binaryExpression,
  ShiftExpression_asr: binaryExpression,
  RelationalExpression_lt: binaryExpression,
  RelationalExpression_gt: binaryExpression,
  RelationalExpression_le: binaryExpression,
  RelationalExpression_ge: binaryExpression,
  RelationalExpression_instanceOfExp: binaryExpression,
  RelationalExpression_inExp(left, _guard, op, right) {
    return binaryExpression.call(this, left, op, right);
  },
  EqualityExpression_equal: binaryExpression,
  EqualityExpression_notEqual: binaryExpression,
  EqualityExpression_eq: binaryExpression,
  EqualityExpression_notEq: binaryExpression,
  BitwiseANDExpression_band: binaryExpression,
  BitwiseXORExpression_bxor: binaryExpression,
  BitwiseORExpression_bor: binaryExpression,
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
    return node(this, 'IfStatement', props, (props.alternate ?? props.consequent).end);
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
    return node(this, 'SwitchStatement', {
      discriminant: discriminant.toESTree(),
      cases: block.toList(),
    });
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
    return tryStatement(this, block, handler, finalizer);
  },
  TryStatement_tryFinally(_try, block, finalizer) {
    return tryStatement(this, block, null, finalizer);
  },
  TryStatement_tryCatch(_try, block, handler) {
    return tryStatement(this, block, handler, null);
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

/** The `toAST` option for `assertConformance` and `buildCorpus`. */
export const toESTree = (match: ohm.MatchResult): unknown => semantics(match).toESTree();
