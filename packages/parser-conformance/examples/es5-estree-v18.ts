// A v18-compatible port of the ES5 ESTree reference in es5-estree.ts.
//
// This is intentionally a separate implementation: it uses the v18 CST node
// shapes (lists, optionals, sequences, and no lookahead bindings) and the v18
// operation API. Comparing its output with the v17 reference and Acorn checks
// that the same grammar and semantics can be migrated to v18.

import fs from 'node:fs';

import {grammars as v18Grammars} from '@ohm-js/compiler/compat';
import {createOperation} from '@ohm-js/semantics';
import type {CstNode as CST} from 'ohm-js';

const grammarUrl = new URL('../../../examples/ecmascript/src/es5.ohm', import.meta.url);

/** ES5Lax uses the reserved words for non-strict code. */
export const es5V18 = v18Grammars(fs.readFileSync(grammarUrl, 'utf-8')).ES5Lax;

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

const isSemicolon = (sc: CST): boolean => sc.children.at(-1)?.sourceString === ';';

const statement = (n: CST, type: string, last: CST, sc: CST, props: object): Node =>
  node(n, type, props, endOf(isSemicolon(sc) ? sc : last));

const optional = (opt: CST): Node | null => {
  const child = opt.children[0];
  return child ? toESTree(child) : null;
};
const all = (nodes: readonly CST[]): Node[] => nodes.map(n => toESTree(n)!);
const listItems = (list: CST): (Node | null)[] => {
  if (list.ctorName === 'ListOf') return listItems(list.children[0]);
  if (list.ctorName === 'EmptyListOf') return [];
  if (list.ctorName === 'NonemptyListOf') {
    const [first, rest] = list.children;
    return [
      toESTree(first),
      ...(rest as any).collect((_sep: CST, elem: CST) => toESTree(elem)),
    ];
  }
  if (list.isList()) return list.children.map(n => toESTree(n));
  return [];
};

const binary = (type: string) =>
  function (ctx: any, left: CST, op: CST, right: CST) {
    const operator = op.sourceString;
    return node(ctx.thisNode, type, {
      operator,
      left: toESTree(left),
      right: toESTree(right),
    });
  };
const binaryExpression = binary('BinaryExpression');
const unary = (type: string) =>
  function (ctx: any, op: CST, argument: CST) {
    const operator = op.sourceString;
    return node(ctx.thisNode, type, {
      operator,
      prefix: true,
      argument: toESTree(argument),
    });
  };
const postfix = function (ctx: any, argument: CST, _spaces: CST, op: CST) {
  const operator = op.sourceString;
  return node(ctx.thisNode, 'UpdateExpression', {
    operator,
    prefix: false,
    argument: toESTree(argument),
  });
};
const member = (n: CST, object: CST, property: CST, computed: boolean) =>
  node(n, 'MemberExpression', {
    object: toESTree(object),
    property: toESTree(property),
    computed,
  });
const computedMember = function (ctx: any, object: CST, _open: CST, prop: CST, _close: CST) {
  return member(ctx.thisNode, object, prop, true);
};
const namedMember = function (ctx: any, object: CST, _dot: CST, prop: CST) {
  return member(ctx.thisNode, object, prop, false);
};
const call = function (ctx: any, callee: CST, args: CST) {
  const props = {callee: toESTree(callee), arguments: argumentsItems(args)};
  return node(ctx.thisNode, 'CallExpression', props);
};
/** A statement that ends with another one, which is its `body`. */
const withBody = (n: CST, type: string, props: object, bodyNode: CST): Node => {
  const body = toESTree(bodyNode)!;
  return node(n, type, {...props, body}, body.end);
};
const forStatement = (n: CST, init: Node | null, test: CST, update: CST, body: CST): Node => {
  const props = {init, test: optional(test), update: optional(update)};
  return withBody(n, 'ForStatement', props, body);
};
const jump = (type: string) =>
  function (ctx: any, keyword: CST, labelOpt: CST, sc: CST) {
    const seq = labelOpt.children[0];
    const labelNode = seq?.children[1];
    const label = labelNode ? toESTree(labelNode) : null;
    return statement(ctx.thisNode, type, labelNode ?? keyword, sc, {label});
  };

const switchCase = (n: CST, test: Node | null, colon: CST, body: CST): Node => {
  const consequent = all(body.children);
  const end = consequent.at(-1)?.end ?? endOf(colon);
  return node(n, 'SwitchCase', {test, consequent}, end);
};

const tryStatement = (n: CST, block: CST, handler: CST | null, finalizer: CST | null) =>
  node(n, 'TryStatement', {
    block: toESTree(block),
    handler: handler ? toESTree(handler) : null,
    finalizer: finalizer ? toESTree(finalizer) : null,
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
  body: functionBodyItems(body),
});

const functionBodyItems = (body: CST): Node[] => {
  const list = body.children[0];
  return withDirectives(all(list?.children ?? []));
};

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
  return node(n, 'Property', {key: toESTree(key), value, kind});
};

const functionNode = (n: CST, type: string, id: CST | null, params: CST, body: Node): Node =>
  node(n, type, {id: id ? toESTree(id) : null, params: items(params), body});

const items = (list: CST): Node[] => listItems(list) as Node[];

const argumentsItems = (args: CST): Node[] => items(args.children[1]);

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

function cooked(n: CST): string {
  if (n.isTerminal()) return n.sourceString;
  switch (n.ctorName) {
    case 'stringLiteral':
      return cooked(n.children[1]);
    case 'lineContinuation':
      return '';
    case 'identifierStart_escaped':
    case 'doubleStringCharacter_escaped':
    case 'singleStringCharacter_escaped':
      return cooked(n.children[1]);
    case 'singleEscapeCharacter':
      return ESCAPES[n.sourceString] ?? n.sourceString;
    case 'octalEscapeSequence':
      return String.fromCharCode(parseInt(n.sourceString, 8));
    case 'hexEscapeSequence':
      return String.fromCharCode(parseInt(n.sourceString.slice(1), 16));
    case 'unicodeEscapeSequence':
      return String.fromCharCode(parseInt(n.sourceString.slice(1), 16));
  }
  return n.children.map(cooked).join('');
}

const toESTree = createOperation<Node | null, any>('toESTree', {
  Program(ctx: any, elements: CST) {
    const body = withDirectives(all(elements?.children ?? []));
    return {type: 'Program', start: 0, end: ctx.thisNode.source.endIdx, body};
  },

  // Tokens

  identifier(_ctx: any, name: CST) {
    return toESTree(name);
  },
  identifierName(ctx: any, _first: CST, _rest: CST) {
    return node(ctx.thisNode, 'Identifier', {name: cooked(ctx.thisNode)});
  },
  this(ctx: any, _: CST) {
    return node(ctx.thisNode, 'ThisExpression', {});
  },
  nullLiteral(ctx: any, _: CST) {
    return literal(ctx.thisNode, null);
  },
  booleanLiteral(ctx: any, value: CST) {
    return literal(ctx.thisNode, value.sourceString === 'true');
  },
  octalIntegerLiteral(ctx: any, _zero: CST, digits: CST) {
    return numberLiteral(ctx.thisNode, parseInt(digits.sourceString, 8));
  },
  hexIntegerLiteral(ctx: any, _prefix: CST, _digits: CST) {
    return numberLiteral(ctx.thisNode);
  },
  decimalLiteral(ctx: any, _: CST) {
    return numberLiteral(ctx.thisNode);
  },
  stringLiteral(ctx: any, _open: CST, _chars: CST, _close: CST) {
    return literal(ctx.thisNode, cooked(ctx.thisNode));
  },
  regularExpressionLiteral(ctx: any, _open: CST, body: CST, _close: CST, flags: CST) {
    const regex = {pattern: body.sourceString, flags: flags.sourceString};
    return {...literal(ctx.thisNode, null), regex};
  },

  // Expressions

  PrimaryExpression_parenExpr(_ctx: any, _open: CST, expr: CST, _close: CST) {
    return toESTree(expr);
  },
  ArrayLiteral(ctx: any, _open: CST, list: CST, _close: CST) {
    const elements = items(list);
    // A trailing comma adds no element. Earlier elisions are holes.
    if (elements.at(-1) === null) elements.pop();
    return node(ctx.thisNode, 'ArrayExpression', {elements});
  },
  AssignmentExpressionOrElision_elision() {
    return null;
  },
  ObjectLiteral_noTrailingComma(ctx: any, _open: CST, properties: CST, _close: CST) {
    return node(ctx.thisNode, 'ObjectExpression', {properties: items(properties)});
  },
  ObjectLiteral_trailingComma(
    ctx: any,
    _open: CST,
    properties: CST,
    _comma: CST,
    _close: CST
  ) {
    return node(ctx.thisNode, 'ObjectExpression', {properties: items(properties)});
  },
  PropertyAssignment_getter(
    ctx: any,
    _get: CST,
    key: CST,
    paren: CST,
    _close: CST,
    open: CST,
    body: CST,
    close: CST
  ) {
    return accessor(ctx.thisNode, 'get', key, paren, [], functionBody(open, body, close));
  },
  PropertyAssignment_setter(
    ctx: any,
    _set: CST,
    key: CST,
    paren: CST,
    param: CST,
    _close: CST,
    open: CST,
    body: CST,
    close: CST
  ) {
    return accessor(
      ctx.thisNode,
      'set',
      key,
      paren,
      all([param]),
      functionBody(open, body, close)
    );
  },
  PropertyAssignment_simple(ctx: any, key: CST, _colon: CST, value: CST) {
    const props = {key: toESTree(key), value: toESTree(value), kind: 'init'};
    return node(ctx.thisNode, 'Property', props);
  },

  MemberExpression_arrayRefExp: computedMember,
  MemberExpression_propRefExp: namedMember,
  MemberExpression_newExp(ctx: any, _new: CST, callee: CST, args: CST) {
    const props = {callee: toESTree(callee), arguments: argumentsItems(args)};
    return node(ctx.thisNode, 'NewExpression', props);
  },
  NewExpression_newExp(ctx: any, _new: CST, callee: CST) {
    return node(ctx.thisNode, 'NewExpression', {
      callee: toESTree(callee),
      arguments: [],
    });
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
  RelationalExpression_inExp: function (
    ctx: any,
    left: CST,
    _guard: CST,
    op: CST,
    right: CST
  ) {
    return binaryExpression(ctx, left, op, right);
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
  ConditionalExpression_conditional(
    ctx: any,
    test: CST,
    _question: CST,
    consequent: CST,
    _colon: CST,
    alternate: CST
  ) {
    return node(ctx.thisNode, 'ConditionalExpression', {
      test: toESTree(test),
      consequent: toESTree(consequent),
      alternate: toESTree(alternate),
    });
  },
  AssignmentExpression_assignment: binary('AssignmentExpression'),
  Expression_commaExp(ctx: any, left: CST, _comma: CST, right: CST) {
    // Flatten `a, b, c`, but not `(a, b), c`.
    const isSequence = left.children[0]!.ctorName === 'Expression_commaExp';
    const first = toESTree(left);
    const expressions = [...(isSequence ? first!.expressions : [first]), toESTree(right)];
    return node(ctx.thisNode, 'SequenceExpression', {expressions});
  },

  // Statements

  Block(ctx: any, _open: CST, list: CST, _close: CST) {
    return node(ctx.thisNode, 'BlockStatement', {
      body: all(list.children[0]?.children ?? []),
    });
  },
  VariableStatement(ctx: any, keyword: CST, list: CST, sc: CST) {
    const ans = variables(keyword, list, items(list.children[0]!));
    return isSemicolon(sc) ? {...ans, end: endOf(sc)} : ans;
  },
  VariableDeclaration(ctx: any, id: CST, init: CST) {
    return node(ctx.thisNode, 'VariableDeclarator', {
      id: toESTree(id),
      init: optional(init),
    });
  },
  Initialiser(_ctx: any, _equals: CST, value: CST) {
    return toESTree(value);
  },
  EmptyStatement(ctx: any, _semicolon: CST) {
    return node(ctx.thisNode, 'EmptyStatement', {});
  },
  ExpressionStatement(ctx: any, expr: CST, sc: CST) {
    return statement(ctx.thisNode, 'ExpressionStatement', expr, sc, {
      expression: toESTree(expr),
    });
  },
  IfStatement(
    ctx: any,
    _if: CST,
    _open: CST,
    test: CST,
    _close: CST,
    consequent: CST,
    alternateOpt: CST
  ) {
    const alternate = alternateOpt.children[0]
      ? (alternateOpt.children[0] as any).children[1]
      : null;
    const props = {
      test: toESTree(test),
      consequent: toESTree(consequent),
      alternate: alternate ? toESTree(alternate) : null,
    };
    return node(
      ctx.thisNode,
      'IfStatement',
      props,
      (props.alternate ?? props.consequent)!.end
    );
  },
  IterationStatement_doWhile(
    ctx: any,
    _do: CST,
    body: CST,
    _while: CST,
    _open: CST,
    test: CST,
    close: CST,
    sc: CST
  ) {
    const props = {body: toESTree(body), test: toESTree(test)};
    return statement(ctx.thisNode, 'DoWhileStatement', close, sc, props);
  },
  IterationStatement_whileDo(
    ctx: any,
    _while: CST,
    _open: CST,
    test: CST,
    _close: CST,
    body: CST
  ) {
    return withBody(ctx.thisNode, 'WhileStatement', {test: toESTree(test)}, body);
  },
  IterationStatement_for3(
    ctx: any,
    _for: CST,
    _open: CST,
    init: CST,
    _semi1: CST,
    test: CST,
    _semi2: CST,
    update: CST,
    _close: CST,
    body: CST
  ) {
    return forStatement(ctx.thisNode, optional(init), test, update, body);
  },
  IterationStatement_for3var(
    ctx: any,
    _for: CST,
    _open: CST,
    v: CST,
    list: CST,
    _semi1: CST,
    test: CST,
    _semi2: CST,
    update: CST,
    _close: CST,
    body: CST
  ) {
    const init = variables(v, list, items(list.children[0]!));
    return forStatement(ctx.thisNode, init, test, update, body);
  },
  IterationStatement_forIn(
    ctx: any,
    _for: CST,
    _open: CST,
    left: CST,
    _in: CST,
    right: CST,
    _close: CST,
    body: CST
  ) {
    const props = {left: toESTree(left), right: toESTree(right)};
    return withBody(ctx.thisNode, 'ForInStatement', props, body);
  },
  IterationStatement_forInVar(
    ctx: any,
    _for: CST,
    _open: CST,
    v: CST,
    declaration: CST,
    _in: CST,
    right: CST,
    _close: CST,
    body: CST
  ) {
    const left = variables(v, declaration, all([declaration]));
    return withBody(ctx.thisNode, 'ForInStatement', {left, right: toESTree(right)}, body);
  },
  ContinueStatement: jump('ContinueStatement'),
  BreakStatement: jump('BreakStatement'),
  ReturnStatement(ctx: any, keyword: CST, argumentOpt: CST, sc: CST) {
    const seq = argumentOpt.children[0];
    const argumentNode = seq?.children[1];
    return statement(ctx.thisNode, 'ReturnStatement', argumentNode ?? keyword, sc, {
      argument: argumentNode ? toESTree(argumentNode) : null,
    });
  },
  WithStatement(ctx: any, _with: CST, _open: CST, object: CST, _close: CST, body: CST) {
    return withBody(ctx.thisNode, 'WithStatement', {object: toESTree(object)}, body);
  },
  SwitchStatement(
    ctx: any,
    _switch: CST,
    _open: CST,
    discriminant: CST,
    _close: CST,
    block: CST
  ) {
    return node(ctx.thisNode, 'SwitchStatement', {
      discriminant: toESTree(discriminant),
      cases: caseBlockCases(block),
    });
  },
  CaseClause(ctx: any, _case: CST, test: CST, colon: CST, body: CST) {
    return switchCase(ctx.thisNode, toESTree(test), colon, body);
  },
  DefaultClause(ctx: any, _default: CST, colon: CST, body: CST) {
    return switchCase(ctx.thisNode, null, colon, body);
  },
  LabelledStatement(ctx: any, label: CST, _colon: CST, body: CST) {
    return withBody(ctx.thisNode, 'LabeledStatement', {label: toESTree(label)}, body);
  },
  ThrowStatement_throwExpr(ctx: any, _throw: CST, _spaces: CST, argument: CST, sc: CST) {
    return statement(ctx.thisNode, 'ThrowStatement', argument, sc, {
      argument: toESTree(argument),
    });
  },
  TryStatement_tryCatchFinally(ctx: any, _try: CST, block: CST, handler: CST, finalizer: CST) {
    return tryStatement(ctx.thisNode, block, handler, finalizer);
  },
  TryStatement_tryFinally(ctx: any, _try: CST, block: CST, finalizer: CST) {
    return tryStatement(ctx.thisNode, block, null, finalizer);
  },
  TryStatement_tryCatch(ctx: any, _try: CST, block: CST, handler: CST) {
    return tryStatement(ctx.thisNode, block, handler, null);
  },
  Catch(ctx: any, _catch: CST, _open: CST, param: CST, _close: CST, body: CST) {
    return node(ctx.thisNode, 'CatchClause', {
      param: toESTree(param),
      body: toESTree(body),
    });
  },
  Finally(_ctx: any, _finally: CST, block: CST) {
    return toESTree(block);
  },
  DebuggerStatement(ctx: any, keyword: CST, sc: CST) {
    return statement(ctx.thisNode, 'DebuggerStatement', keyword, sc, {});
  },

  // Functions

  FunctionDeclaration(
    ctx: any,
    _function: CST,
    id: CST,
    _open: CST,
    params: CST,
    _close: CST,
    open: CST,
    body: CST,
    close: CST
  ) {
    const block = functionBody(open, body, close);
    return functionNode(ctx.thisNode, 'FunctionDeclaration', id, params.children[0]!, block);
  },
  FunctionExpression_named(
    ctx: any,
    _function: CST,
    id: CST,
    _open: CST,
    params: CST,
    _close: CST,
    open: CST,
    body: CST,
    close: CST
  ) {
    const block = functionBody(open, body, close);
    return functionNode(ctx.thisNode, 'FunctionExpression', id, params.children[0]!, block);
  },
  FunctionExpression_anonymous(
    ctx: any,
    _function: CST,
    _open: CST,
    params: CST,
    _close: CST,
    open: CST,
    body: CST,
    close: CST
  ) {
    const block = functionBody(open, body, close);
    return functionNode(ctx.thisNode, 'FunctionExpression', null, params.children[0]!, block);
  },
});

const caseBlockCases = (block: CST): Node[] => {
  if (block.ctorName === 'CaseBlock') return caseBlockCases(block.children[0]!);
  if (block.ctorName === 'CaseBlock_withDefault') {
    const [, before, fallback, after] = block.children as readonly CST[];
    return [...all(before.children), toESTree(fallback)!, ...all(after.children)];
  }
  if (block.ctorName === 'CaseBlock_withoutDefault') {
    const [, cases] = block.children as readonly CST[];
    return all(cases.children);
  }
  throw new Error(`Unexpected switch block: ${block.ctorName}`);
};

export function parseWithV18(input: string): unknown {
  return es5V18.match(input).use(result => {
    if (!result.succeeded()) return null;
    const ast = toESTree(result.cstView().rootNode());
    // Program spans the whole input, including leading and trailing whitespace.
    return ast ? {...ast, start: 0, end: input.length} : null;
  });
}
