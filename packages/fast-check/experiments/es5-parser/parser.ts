// A hand-written recursive-descent parser for the Ohm ES5 grammar
// (examples/ecmascript/src/es5.ohm).
//
// Written as an experiment: what's it like to build a parser against an Ohm
// grammar, using the grammar as the reference model? See LOG.md.
//
// It produces a concrete syntax tree, with the grammar's names for its nodes:
// `[label, ...children]`, where the children are nodes, tokens like
// `["identifier", "x"]`, and terminals like `"("`. (`spans.ts` converts it to
// spans, for checking against the grammar.)

export interface Tree extends Array<Tree | string> {
  0: string;
}

type T = Tree | string;

// --- Character classes (see the corresponding rules in es5.ohm) ---

const isZs = (c: string) =>
  c === ' ' ||
  c === '\u00A0' ||
  c === '\u1680' ||
  (c >= '\u2000' && c <= '\u200A') ||
  c === '\u202F' ||
  c === '\u205F' ||
  c === '\u3000';
const isWhitespace = (c: string) =>
  c === '\t' || c === '\x0B' || c === '\x0C' || c === '\uFEFF' || isZs(c);
const isLineTerminator = (c: string) =>
  c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';

const reLetter = /\p{L}/u; // Ohm's built-in `letter` (Lu, Ll, Lt, Lm, Lo), on code points.
const reNl = /\p{Nl}/u;
const reCombiningMark = /[\p{Mn}\p{Mc}]/u;
const reDigit = /\p{Nd}/u;
const rePc = /\p{Pc}/u;
const isHex = (c: string) => /^[0-9a-fA-F]$/.test(c);

const KEYWORDS = [
  'break',
  'do',
  'instanceof',
  'typeof',
  'case',
  'else',
  'new',
  'var',
  'catch',
  'finally',
  'return',
  'void',
  'continue',
  'for',
  'switch',
  'while',
  'debugger',
  'function',
  'this',
  'with',
  'default',
  'if',
  'throw',
  'delete',
  'in',
  'try',
];
const FUTURE_RESERVED = [
  'class',
  'enum',
  'extends',
  'super',
  'const',
  'export',
  'import',
  // Strict mode (the `ES5` grammar, not `ES5Lax`).
  'implements',
  'let',
  'private',
  'public',
  'interface',
  'package',
  'protected',
  'static',
  'yield',
];
const RESERVED = new Set([...KEYWORDS, ...FUTURE_RESERVED, 'null', 'true', 'false']);

const ASSIGNMENT_OPERATORS = [
  '=',
  '>>>=',
  '<<=',
  '>>=',
  '*=',
  '/=',
  '%=',
  '+=',
  '-=',
  '&=',
  '^=',
  '|=',
];

type BinaryLevel = {ops: [string, string][]; next: string};

class Parser {
  private src: string;
  private pos = 0;
  private memo = new Map<string, {tree: T | null; end: number}>();

  constructor(src: string) {
    this.src = src;
  }

  // --- Helpers ---

  private fail<X>(start: number): X | null {
    this.pos = start;
    return null;
  }

  /** Memoizes `f` at the current position, like a packrat parser would. */
  private memoized(key: string, f: () => T | null): T | null {
    const k = `${key}@${this.pos}`;
    const hit = this.memo.get(k);
    if (hit) {
      if (hit.tree !== null) this.pos = hit.end;
      return hit.tree;
    }
    const start = this.pos;
    const tree = f();
    if (tree === null) this.pos = start;
    this.memo.set(k, {tree, end: this.pos});
    return tree;
  }

  private cp(i: number): string {
    if (i >= this.src.length) return '';
    return String.fromCodePoint(this.src.codePointAt(i)!);
  }

  // --- Lexical rules ---

  /** `spaces` (in syntactic rules): whitespace, line terminators and comments. */
  private skipSpaces() {
    for (;;) {
      const c = this.src[this.pos];
      if (c !== undefined && (isWhitespace(c) || isLineTerminator(c))) {
        this.pos++;
      } else if (this.src.startsWith('/*', this.pos)) {
        const end = this.src.indexOf('*/', this.pos + 2);
        if (end === -1) return;
        this.pos = end + 2;
      } else if (this.src.startsWith('//', this.pos)) {
        this.pos += 2;
        while (this.pos < this.src.length && !isLineTerminator(this.src[this.pos])) this.pos++;
      } else {
        return;
      }
    }
  }

  /** `spacesNoNL`: spaces with no line terminators, not even inside comments. */
  private spacesNoNL(): string {
    const start = this.pos;
    for (;;) {
      const c = this.src[this.pos];
      if (c !== undefined && isWhitespace(c)) {
        this.pos++;
      } else if (this.src.startsWith('//', this.pos)) {
        this.pos += 2;
        while (this.pos < this.src.length && !isLineTerminator(this.src[this.pos])) this.pos++;
      } else if (this.src.startsWith('/*', this.pos)) {
        const end = this.src.indexOf('*/', this.pos + 2);
        if (end === -1) break;
        const body = this.src.slice(this.pos + 2, end);
        if ([...body].some(isLineTerminator)) break;
        this.pos = end + 2;
      } else {
        break;
      }
    }
    return this.src.slice(start, this.pos);
  }

  /** `sc`: an explicit or automatically-inserted semicolon. Returns the token. */
  private sc(): T | null {
    const start = this.pos;
    // space* (";" | end)
    this.skipSpaces();
    if (this.src[this.pos] === ';') {
      this.pos++;
      return ['sc', this.src.slice(start, this.pos)];
    }
    if (this.pos === this.src.length) return ['sc', this.src.slice(start, this.pos)];
    this.pos = start;
    // spacesNoNL (lineTerminator | ~multiLineCommentNoNL multiLineComment | &"}")
    this.spacesNoNL();
    const c = this.src[this.pos];
    if (c !== undefined && isLineTerminator(c)) {
      this.pos++;
      return ['sc', this.src.slice(start, this.pos)];
    }
    if (this.src.startsWith('/*', this.pos)) {
      const end = this.src.indexOf('*/', this.pos + 2);
      // (spacesNoNL already consumed any comment *without* a line terminator.)
      if (end !== -1) {
        this.pos = end + 2;
        return ['sc', this.src.slice(start, this.pos)];
      }
    }
    if (c === '}') return ['sc', this.src.slice(start, this.pos)];
    return this.fail(start);
  }

  /** Length of an `identifierStart` at `i`, or 0. */
  private idStartLen(i: number): number {
    const c = this.cp(i);
    if (c === '') return 0;
    if (c === '$' || c === '_' || reLetter.test(c)) return c.length;
    if (c.length === 1 && reNl.test(c)) return 1;
    if (
      c === '\\' &&
      this.src[i + 1] === 'u' &&
      [2, 3, 4, 5].every(k => isHex(this.src[i + k] ?? ''))
    ) {
      return 6;
    }
    return 0;
  }

  /** Length of an `identifierPart` at `i`, or 0. */
  private idPartLen(i: number): number {
    const n = this.idStartLen(i);
    if (n > 0) return n;
    const c = this.src[i] ?? '';
    if (c === '') return 0;
    // These classes only include BMP characters.
    if (reCombiningMark.test(c) || reDigit.test(c) || rePc.test(c)) return 1;
    if (c === '\u30FB' || c === '\uFF65' || c === '\u200C' || c === '\u200D') return 1;
    return 0;
  }

  /** `identifierName`, without skipping spaces. Returns its text. */
  private identifierNameText(): string | null {
    const start = this.pos;
    const n = this.idStartLen(this.pos);
    if (n === 0) return null;
    this.pos += n;
    for (let m; (m = this.idPartLen(this.pos)) > 0; ) this.pos += m;
    return this.src.slice(start, this.pos);
  }

  private identifierName(): T | null {
    this.skipSpaces();
    const text = this.identifierNameText();
    return text === null ? null : ['identifierName', text];
  }

  /** `identifier` = ~reservedWord identifierName. */
  private identifier(): T | null {
    const start = this.pos;
    this.skipSpaces();
    const text = this.identifierNameText();
    if (text === null || RESERVED.has(text)) return this.fail(start);
    return ['identifier', text];
  }

  /** A keyword rule: `"word" ~identifierPart`. */
  private keyword(word: string): T | null {
    const start = this.pos;
    this.skipSpaces();
    if (this.src.startsWith(word, this.pos) && this.idPartLen(this.pos + word.length) === 0) {
      this.pos += word.length;
      return [word, word];
    }
    return this.fail(start);
  }

  private peekKeyword(word: string): boolean {
    const start = this.pos;
    const ok = this.keyword(word) !== null;
    this.pos = start;
    return ok;
  }

  /** A terminal in a syntactic rule. */
  private eat(s: string): boolean {
    const start = this.pos;
    this.skipSpaces();
    if (this.src.startsWith(s, this.pos)) {
      this.pos += s.length;
      return true;
    }
    this.pos = start;
    return false;
  }

  private peek(s: string): boolean {
    const start = this.pos;
    const ok = this.eat(s);
    this.pos = start;
    return ok;
  }

  private digits(pred: (c: string) => boolean, min: number): boolean {
    const start = this.pos;
    while (this.pos < this.src.length && pred(this.src[this.pos])) this.pos++;
    if (this.pos - start >= min) return true;
    this.pos = start;
    return false;
  }

  /** `numericLiteral`, without skipping spaces. Returns success. */
  private numericLiteral(): boolean {
    const start = this.pos;
    const s = this.src;
    const dec = (c: string) => c >= '0' && c <= '9';
    const oct = (c: string) => c >= '0' && c <= '7';
    // octalIntegerLiteral = "0" octalDigit+
    if (s[this.pos] === '0') {
      this.pos++;
      if (this.digits(oct, 1)) return true;
      this.pos = start;
    }
    // hexIntegerLiteral
    if (s.startsWith('0x', this.pos) || s.startsWith('0X', this.pos)) {
      this.pos += 2;
      if (this.digits(isHex, 1)) return true;
      this.pos = start;
    }
    // decimalLiteral
    const decimalIntegerLiteral = () => {
      if (s[this.pos] >= '1' && s[this.pos] <= '9') {
        this.pos++;
        this.digits(dec, 0);
        return true;
      }
      if (s[this.pos] === '0') {
        this.pos++;
        return true;
      }
      return false;
    };
    const exponentPart = () => {
      const p = this.pos;
      if (s[this.pos] === 'e' || s[this.pos] === 'E') {
        this.pos++;
        if (s[this.pos] === '+' || s[this.pos] === '-') this.pos++;
        if (this.digits(dec, 1)) return;
      }
      this.pos = p; // -- absent
    };
    // bothParts: decimalIntegerLiteral "." decimalDigit* exponentPart
    if (decimalIntegerLiteral()) {
      if (s[this.pos] === '.') {
        this.pos++;
        this.digits(dec, 0);
        exponentPart();
        return true;
      }
      this.pos = start;
    }
    // decimalsOnly: "." decimalDigit+ exponentPart
    if (s[this.pos] === '.') {
      this.pos++;
      if (this.digits(dec, 1)) {
        exponentPart();
        return true;
      }
      this.pos = start;
    }
    // integerOnly: decimalIntegerLiteral exponentPart
    if (decimalIntegerLiteral()) {
      exponentPart();
      return true;
    }
    return this.fail(start) ?? false;
  }

  /** `escapeSequence` (after a backslash in a string). */
  private escapeSequence(): boolean {
    const s = this.src;
    const p = this.pos;
    const isOct = (c: string | undefined) => c !== undefined && c >= '0' && c <= '7';
    const isDec = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9';
    // unicodeEscapeSequence
    if (s[p] === 'u' && [1, 2, 3, 4].every(k => isHex(s[p + k] ?? ''))) {
      this.pos += 5;
      return true;
    }
    // hexEscapeSequence
    if (s[p] === 'x' && isHex(s[p + 1] ?? '') && isHex(s[p + 2] ?? '')) {
      this.pos += 3;
      return true;
    }
    // octalEscapeSequence
    const z3 = (c: string | undefined) => c !== undefined && c >= '0' && c <= '3';
    const f7 = (c: string | undefined) => c !== undefined && c >= '4' && c <= '7';
    if (z3(s[p]) && isOct(s[p + 1]) && isOct(s[p + 2])) return (this.pos += 3), true;
    if (f7(s[p]) && isOct(s[p + 1])) return (this.pos += 2), true;
    if (z3(s[p]) && isOct(s[p + 1]) && !isDec(s[p + 2])) return (this.pos += 2), true;
    if (isOct(s[p]) && !isDec(s[p + 1])) return (this.pos += 1), true;
    // characterEscapeSequence
    const c = this.cp(p);
    if (c === '') return false;
    if ('\'"\\bfnrtv'.includes(c)) return (this.pos += 1), true;
    // nonEscapeCharacter = ~(escapeCharacter | lineTerminator) sourceCharacter
    if (isDec(c) || c === 'x' || c === 'u' || isLineTerminator(c)) return false;
    this.pos += c.length;
    return true;
  }

  /** `stringLiteral`, without skipping spaces. */
  private stringLiteral(): boolean {
    const start = this.pos;
    const s = this.src;
    const q = s[this.pos];
    if (q !== '"' && q !== "'") return false;
    this.pos++;
    for (;;) {
      const c = this.cp(this.pos);
      if (c === q) {
        this.pos++;
        return true;
      }
      if (c === '') return this.fail(start) ?? false;
      if (c === '\\') {
        this.pos++;
        if (this.escapeSequence()) continue;
        // lineContinuation = "\\" lineTerminatorSequence
        if (s.startsWith('\r\n', this.pos)) {
          // "\r" ~"\n" comes before "\r\n", but fails here; same result.
          this.pos += 2;
          continue;
        }
        if (isLineTerminator(s[this.pos] ?? '')) {
          this.pos++;
          continue;
        }
        return this.fail(start) ?? false;
      }
      if (isLineTerminator(c)) return this.fail(start) ?? false;
      this.pos += c.length;
    }
  }

  /** `regularExpressionLiteral`, without skipping spaces. */
  private regularExpressionLiteral(): boolean {
    const start = this.pos;
    const s = this.src;
    if (s[this.pos] !== '/') return false;
    this.pos++;
    const nonTerminator = () => {
      const c = this.cp(this.pos);
      if (c === '' || isLineTerminator(c)) return false;
      this.pos += c.length;
      return true;
    };
    const backslashSeq = () => {
      if (s[this.pos] !== '\\') return false;
      const p = this.pos;
      this.pos++;
      if (nonTerminator()) return true;
      this.pos = p;
      return false;
    };
    const klass = () => {
      if (s[this.pos] !== '[') return false;
      const p = this.pos;
      this.pos++;
      for (;;) {
        if (s[this.pos] === ']') {
          this.pos++;
          return true;
        }
        if (backslashSeq()) continue;
        if (s[this.pos] !== '\\' && nonTerminator()) continue;
        this.pos = p;
        return false;
      }
    };
    const char = (first: boolean) => {
      const c = s[this.pos];
      const excluded = first ? '*\\/[' : '\\/[';
      if (c !== undefined && !excluded.includes(c) && nonTerminator()) return true;
      return backslashSeq() || klass();
    };
    if (!char(true)) return this.fail(start) ?? false;
    while (char(false));
    if (s[this.pos] !== '/') return this.fail(start) ?? false;
    this.pos++;
    for (let m; (m = this.idPartLen(this.pos)) > 0; ) this.pos += m; // flags
    return true;
  }

  /** `literal`: null, boolean, numeric, string or regular expression. */
  private literal(): T | null {
    const start = this.pos;
    this.skipSpaces();
    const p = this.pos;
    const word = (w: string) => {
      if (this.src.startsWith(w, this.pos) && this.idPartLen(this.pos + w.length) === 0) {
        this.pos += w.length;
        return true;
      }
      return false;
    };
    if (
      word('null') ||
      word('true') ||
      word('false') ||
      this.numericLiteral() ||
      this.stringLiteral() ||
      this.regularExpressionLiteral()
    ) {
      return ['literal', this.src.slice(p, this.pos)];
    }
    return this.fail(start);
  }

  private lexicalToken(name: string, f: () => boolean): T | null {
    const start = this.pos;
    this.skipSpaces();
    const p = this.pos;
    if (f()) return [name, this.src.slice(p, this.pos)];
    return this.fail(start);
  }

  // --- Programs and functions ---

  parseProgram(): Tree | null {
    const elements: T[] = [];
    for (let e; (e = this.sourceElement()) !== null; ) elements.push(e);
    this.skipSpaces();
    if (this.pos !== this.src.length) return null;
    return ['Program', ...elements];
  }

  private sourceElement(): T | null {
    return this.functionDeclaration() ?? this.statement();
  }

  private functionBody(): T {
    const elements: T[] = [];
    for (let e; (e = this.sourceElement()) !== null; ) elements.push(e);
    return ['FunctionBody', ...elements];
  }

  /** `ListOf<elem, ",">`, which becomes `NonemptyListOf` or `EmptyListOf`. */
  private listOf(elem: () => T | null): T {
    const first = elem();
    if (first === null) return ['EmptyListOf'];
    const items: T[] = [first];
    for (;;) {
      const p = this.pos;
      if (!this.eat(',')) break;
      const e = elem();
      if (e === null) {
        this.pos = p;
        break;
      }
      items.push(',', e);
    }
    return ['NonemptyListOf', ...items];
  }

  /** function [identifier] "(" FormalParameterList ")" "{" FunctionBody "}" */
  private functionRest(start: number, kw: T, name: T | null, node: string): T | null {
    if (!this.eat('(')) return this.fail(start);
    const params = this.listOf(() => this.identifier());
    if (!this.eat(')') || !this.eat('{')) return this.fail(start);
    const body = this.functionBody();
    if (!this.eat('}')) return this.fail(start);
    return [node, kw, ...(name ? [name] : []), '(', params, ')', '{', body, '}'];
  }

  private functionDeclaration(): T | null {
    const start = this.pos;
    const kw = this.keyword('function');
    if (!kw) return null;
    const name = this.identifier();
    if (!name) return this.fail(start);
    return this.functionRest(start, kw, name, 'FunctionDeclaration');
  }

  private functionExpression(): T | null {
    const start = this.pos;
    const kw = this.keyword('function');
    if (!kw) return null;
    const p = this.pos;
    const name = this.identifier();
    if (name) {
      const named = this.functionRest(start, kw, name, 'FunctionExpression_named');
      if (named) return named;
      this.pos = p;
    }
    return this.functionRest(start, kw, null, 'FunctionExpression_anonymous');
  }

  // --- Statements ---

  private statement(): T | null {
    return (
      this.block() ??
      this.variableStatement() ??
      this.emptyStatement() ??
      this.labelledStatement() ??
      this.expressionStatement() ??
      this.ifStatement() ??
      this.iterationStatement() ??
      this.continueOrBreak('continue', 'ContinueStatement') ??
      this.continueOrBreak('break', 'BreakStatement') ??
      this.returnStatement() ??
      this.withStatement() ??
      this.switchStatement() ??
      this.throwStatement() ??
      this.tryStatement() ??
      this.debuggerStatement()
    );
  }

  private block(): T | null {
    const start = this.pos;
    if (!this.eat('{')) return null;
    const stmts: T[] = [];
    for (let s; (s = this.statement()) !== null; ) stmts.push(s);
    if (!this.eat('}')) return this.fail(start);
    return ['Block', '{', ['StatementList', ...stmts], '}'];
  }

  private variableDeclaration(noIn: boolean): T | null {
    const start = this.pos;
    const id = this.identifier();
    if (!id) return null;
    const p = this.pos;
    if (this.eat('=')) {
      const e = this.assignmentExpression(noIn);
      if (e) return ['VariableDeclaration', id, ['Initialiser', '=', e]];
      this.pos = p;
    }
    void start;
    return ['VariableDeclaration', id];
  }

  private variableDeclarationList(noIn: boolean): T | null {
    const list = this.listOf(() => this.variableDeclaration(noIn));
    return list[0] === 'EmptyListOf' ? null : list;
  }

  private variableStatement(): T | null {
    const start = this.pos;
    const kw = this.keyword('var');
    if (!kw) return null;
    const list = this.variableDeclarationList(false);
    const sc = list && this.sc();
    if (!list || !sc) return this.fail(start);
    return ['VariableStatement', kw, list, sc];
  }

  private emptyStatement(): T | null {
    return this.eat(';') ? ['EmptyStatement', ';'] : null;
  }

  private labelledStatement(): T | null {
    const start = this.pos;
    const id = this.identifier();
    if (!id || !this.eat(':')) return this.fail(start);
    const s = this.statement();
    if (!s) return this.fail(start);
    return ['LabelledStatement', id, ':', s];
  }

  private expressionStatement(): T | null {
    const start = this.pos;
    if (this.peek('{') || this.peekKeyword('function')) return null;
    const e = this.expression(false);
    const sc = e && this.sc();
    if (!e || !sc) return this.fail(start);
    return ['ExpressionStatement', e, sc];
  }

  private ifStatement(): T | null {
    const start = this.pos;
    const kw = this.keyword('if');
    if (!kw) return null;
    if (!this.eat('(')) return this.fail(start);
    const e = this.expression(false);
    if (!e || !this.eat(')')) return this.fail(start);
    const s = this.statement();
    if (!s) return this.fail(start);
    const p = this.pos;
    const elseKw = this.keyword('else');
    if (elseKw) {
      const s2 = this.statement();
      if (s2) return ['IfStatement', kw, '(', e, ')', s, elseKw, s2];
      this.pos = p;
    }
    return ['IfStatement', kw, '(', e, ')', s];
  }

  private iterationStatement(): T | null {
    return this.doWhile() ?? this.whileDo() ?? this.forStatement();
  }

  private doWhile(): T | null {
    const start = this.pos;
    const kw = this.keyword('do');
    if (!kw) return null;
    const s = this.statement();
    const w = s && this.keyword('while');
    if (!s || !w || !this.eat('(')) return this.fail(start);
    const e = this.expression(false);
    if (!e || !this.eat(')')) return this.fail(start);
    const sc = this.sc();
    if (!sc) return this.fail(start);
    return ['IterationStatement_doWhile', kw, s, w, '(', e, ')', sc];
  }

  private whileDo(): T | null {
    const start = this.pos;
    const kw = this.keyword('while');
    if (!kw || !this.eat('(')) return this.fail(start);
    const e = this.expression(false);
    if (!e || !this.eat(')')) return this.fail(start);
    const s = this.statement();
    if (!s) return this.fail(start);
    return ['IterationStatement_whileDo', kw, '(', e, ')', s];
  }

  private forStatement(): T | null {
    const start = this.pos;
    const kw = this.keyword('for');
    if (!kw || !this.eat('(')) return this.fail(start);
    const afterParen = this.pos;
    const optExpr = (noIn: boolean) => this.expression(noIn);
    // Common tail: ";" Expression? ";" Expression? ")" Statement
    const for3Tail = (head: T[], node: string): T | null => {
      if (!this.eat(';')) return null;
      const test = optExpr(false);
      if (!this.eat(';')) return null;
      const update = optExpr(false);
      if (!this.eat(')')) return null;
      const body = this.statement();
      if (!body) return null;
      return [
        node,
        kw,
        '(',
        ...head,
        ';',
        ...(test ? [test] : []),
        ';',
        ...(update ? [update] : []),
        ')',
        body,
      ];
    };
    const inTail = (head: T[], node: string): T | null => {
      const inKw = this.keyword('in');
      const e = inKw && this.expression(false);
      if (!e || !this.eat(')')) return null;
      const body = this.statement();
      if (!body) return null;
      return [node, kw, '(', ...head, inKw!, e, ')', body];
    };
    const attempt = (f: () => T | null): T | null => {
      this.pos = afterParen;
      return f();
    };
    return (
      attempt(() => {
        const init = optExpr(true);
        return for3Tail(init ? [init] : [], 'IterationStatement_for3');
      }) ??
      attempt(() => {
        const v = this.keyword('var');
        const list = v && this.variableDeclarationList(true);
        return list ? for3Tail([v!, list], 'IterationStatement_for3var') : null;
      }) ??
      attempt(() => {
        const lhs = this.leftHandSideExpression();
        return lhs ? inTail([lhs], 'IterationStatement_forIn') : null;
      }) ??
      attempt(() => {
        const v = this.keyword('var');
        const decl = v && this.variableDeclaration(true);
        return decl ? inTail([v!, decl], 'IterationStatement_forInVar') : null;
      }) ??
      this.fail(start)
    );
  }

  /** continue #((spacesNoNL identifier)? sc), and the same for break. */
  private continueOrBreak(word: string, node: string): T | null {
    const start = this.pos;
    const kw = this.keyword(word);
    if (!kw) return null;
    const p = this.pos;
    const sp = this.spacesNoNL();
    const label = this.identifierNameAt();
    if (!label) this.pos = p;
    const sc = this.sc();
    if (!sc) return this.fail(start);
    return [node, kw, ...(label ? [['spacesNoNL', sp] as T, label] : []), sc];
  }

  /** `identifier` in a lexical context (no space skipping). */
  private identifierNameAt(): T | null {
    const start = this.pos;
    const text = this.identifierNameText();
    if (text === null || RESERVED.has(text)) return this.fail(start);
    return ['identifier', text];
  }

  /** #(spacesNoNL ~space): spaces on the same line, not followed by a space. */
  private sameLineSpaces(): string | null {
    const p = this.pos;
    const sp = this.spacesNoNL();
    const q = this.pos;
    this.skipSpaces();
    if (this.pos !== q) {
      this.pos = p;
      return null;
    }
    return sp;
  }

  private returnStatement(): T | null {
    const start = this.pos;
    const kw = this.keyword('return');
    if (!kw) return null;
    const p = this.pos;
    const sp = this.sameLineSpaces();
    const e = sp !== null ? this.expression(false) : null;
    if (!e) this.pos = p;
    const sc = this.sc();
    if (!sc) return this.fail(start);
    return ['ReturnStatement', kw, ...(e ? [['spacesNoNL', sp!] as T, e] : []), sc];
  }

  private withStatement(): T | null {
    const start = this.pos;
    const kw = this.keyword('with');
    if (!kw || !this.eat('(')) return this.fail(start);
    const e = this.expression(false);
    if (!e || !this.eat(')')) return this.fail(start);
    const s = this.statement();
    if (!s) return this.fail(start);
    return ['WithStatement', kw, '(', e, ')', s];
  }

  private caseClause(): T | null {
    const start = this.pos;
    const kw = this.keyword('case');
    if (!kw) return null;
    const e = this.expression(false);
    if (!e || !this.eat(':')) return this.fail(start);
    const stmts: T[] = [];
    for (let s; (s = this.statement()) !== null; ) stmts.push(s);
    return ['CaseClause', kw, e, ':', ...stmts];
  }

  private defaultClause(): T | null {
    const start = this.pos;
    const kw = this.keyword('default');
    if (!kw || !this.eat(':')) return this.fail(start);
    const stmts: T[] = [];
    for (let s; (s = this.statement()) !== null; ) stmts.push(s);
    return ['DefaultClause', kw, ':', ...stmts];
  }

  private switchStatement(): T | null {
    const start = this.pos;
    const kw = this.keyword('switch');
    if (!kw || !this.eat('(')) return this.fail(start);
    const e = this.expression(false);
    if (!e || !this.eat(')') || !this.eat('{')) return this.fail(start);
    const before: T[] = [];
    for (let c; (c = this.caseClause()) !== null; ) before.push(c);
    const d = this.defaultClause();
    const after: T[] = [];
    if (d) for (let c; (c = this.caseClause()) !== null; ) after.push(c);
    if (!this.eat('}')) return this.fail(start);
    const block = d
      ? ['CaseBlock_withDefault', '{', ...before, d, ...after, '}']
      : ['CaseBlock_withoutDefault', '{', ...before, '}'];
    return ['SwitchStatement', kw, '(', e, ')', block as T];
  }

  private throwStatement(): T | null {
    const start = this.pos;
    const kw = this.keyword('throw');
    if (!kw) return null;
    const sp = this.sameLineSpaces();
    const e = sp !== null ? this.expression(false) : null;
    const sc = e && this.sc();
    if (!sc) return this.fail(start);
    return ['ThrowStatement_throwExpr', kw, ['spacesNoNL', sp!], e!, sc];
  }

  private tryStatement(): T | null {
    const start = this.pos;
    const kw = this.keyword('try');
    if (!kw) return null;
    const b = this.block();
    if (!b) return this.fail(start);
    const catchClause = (): T | null => {
      const p = this.pos;
      const c = this.keyword('catch');
      if (!c || !this.eat('(')) return this.fail(p);
      const id = this.identifier();
      if (!id || !this.eat(')')) return this.fail(p);
      const cb = this.block();
      if (!cb) return this.fail(p);
      return ['Catch', c, '(', id, ')', cb];
    };
    const finallyClause = (): T | null => {
      const p = this.pos;
      const f = this.keyword('finally');
      const fb = f && this.block();
      if (!fb) return this.fail(p);
      return ['Finally', f!, fb];
    };
    const afterBlock = this.pos;
    const c = catchClause();
    if (c) {
      const f = finallyClause();
      if (f) return ['TryStatement_tryCatchFinally', kw, b, c, f];
    }
    this.pos = afterBlock;
    const f = finallyClause();
    if (f) return ['TryStatement_tryFinally', kw, b, f];
    this.pos = afterBlock;
    const c2 = catchClause();
    if (c2) return ['TryStatement_tryCatch', kw, b, c2];
    return this.fail(start);
  }

  private debuggerStatement(): T | null {
    const start = this.pos;
    const kw = this.keyword('debugger');
    const sc = kw && this.sc();
    if (!sc) return this.fail(start);
    return ['DebuggerStatement', kw!, sc];
  }

  // --- Expressions ---

  private expression(noIn: boolean): T | null {
    let left = this.assignmentExpression(noIn);
    if (!left) return null;
    for (;;) {
      const p = this.pos;
      if (!this.eat(',')) break;
      const right = this.assignmentExpression(noIn);
      if (!right) {
        this.pos = p;
        break;
      }
      left = ['Expression_commaExp', left, ',', right];
    }
    return left;
  }

  private assignmentExpression(noIn: boolean): T | null {
    const start = this.pos;
    const lhs = this.leftHandSideExpression();
    if (lhs) {
      this.skipSpaces();
      const op = ASSIGNMENT_OPERATORS.find(o => this.src.startsWith(o, this.pos));
      if (op) {
        const opStart = this.pos;
        this.pos += op.length;
        const right = this.assignmentExpression(noIn);
        if (right) {
          return ['AssignmentExpression_assignment', lhs, ['assignmentOperator', op], right];
        }
        void opStart;
      }
      this.pos = start;
    }
    return this.conditionalExpression(noIn);
  }

  private conditionalExpression(noIn: boolean): T | null {
    const start = this.pos;
    const test = this.binary('LogicalORExpression', noIn);
    if (!test) return null;
    const p = this.pos;
    if (this.eat('?')) {
      const a = this.assignmentExpression(false);
      if (a && this.eat(':')) {
        const b = this.assignmentExpression(noIn);
        if (b) return ['ConditionalExpression_conditional', test, '?', a, ':', b];
      }
      this.pos = p;
    }
    void start;
    return test;
  }

  private static LEVELS: Record<string, BinaryLevel> = {
    LogicalORExpression: {ops: [['||', 'lor']], next: 'LogicalANDExpression'},
    LogicalANDExpression: {ops: [['&&', 'land']], next: 'BitwiseORExpression'},
    BitwiseORExpression: {ops: [['|', 'bor']], next: 'BitwiseXORExpression'},
    BitwiseXORExpression: {ops: [['^', 'bxor']], next: 'BitwiseANDExpression'},
    BitwiseANDExpression: {ops: [['&', 'band']], next: 'EqualityExpression'},
    EqualityExpression: {
      ops: [
        ['==', 'equal'],
        ['!=', 'notEqual'],
        ['===', 'eq'],
        ['!==', 'notEq'],
      ],
      next: 'RelationalExpression',
    },
    RelationalExpression: {
      ops: [
        ['<', 'lt'],
        ['>', 'gt'],
        ['<=', 'le'],
        ['>=', 'ge'],
        ['instanceof', 'instanceOfExp'],
        ['in', 'inExp'],
      ],
      next: 'ShiftExpression',
    },
    ShiftExpression: {
      ops: [
        ['<<', 'lsl'],
        ['>>>', 'lsr'],
        ['>>', 'asr'],
      ],
      next: 'AdditiveExpression',
    },
    AdditiveExpression: {
      ops: [
        ['+', 'add'],
        ['-', 'sub'],
      ],
      next: 'MultiplicativeExpression',
    },
    MultiplicativeExpression: {
      ops: [
        ['*', 'mul'],
        ['/', 'div'],
        ['%', 'mod'],
      ],
      next: 'UnaryExpression',
    },
  };

  // Left-recursive binary operators, e.g. `AddExp = AddExp "+" MulExp -- add | ...`,
  // as a loop. As in the PEG, an operator only counts if its right operand parses
  // (e.g. `|` followed by `|` is not `BitwiseOR`).
  private binary(level: string, noIn: boolean): T | null {
    const {ops, next} = Parser.LEVELS[level];
    const operand = (): T | null =>
      next === 'UnaryExpression' ? this.unaryExpression() : this.binary(next, noIn);
    // Relational and shift operands don't depend on noIn, but the others do.
    let left = operand();
    if (!left) return null;
    outer: for (;;) {
      for (const [op, name] of ops) {
        const p = this.pos;
        let opItems: T[];
        if (op === 'instanceof' || op === 'in') {
          if (op === 'in' && noIn) continue;
          const kw = this.keyword(op);
          if (!kw) continue;
          opItems = op === 'in' ? [['withIn', ''], kw] : [kw];
        } else {
          if (!this.eat(op)) continue;
          opItems = [op];
        }
        const right = operand();
        if (right) {
          left = [`${level}_${name}`, left, ...opItems, right];
          continue outer;
        }
        this.pos = p;
      }
      return left;
    }
  }

  private unaryExpression(): T | null {
    const start = this.pos;
    for (const [word, name] of [
      ['delete', 'deleteExp'],
      ['void', 'voidExp'],
      ['typeof', 'typeofExp'],
    ]) {
      const kw = this.keyword(word);
      if (kw) {
        const e = this.unaryExpression();
        if (e) return [`UnaryExpression_${name}`, kw, e];
        this.pos = start;
      }
    }
    for (const [op, name] of [
      ['++', 'preIncrement'],
      ['--', 'preDecrement'],
      ['+', 'unaryPlus'],
      ['-', 'unaryMinus'],
      ['~', 'bnot'],
      ['!', 'lnot'],
    ]) {
      if (this.eat(op)) {
        const e = this.unaryExpression();
        if (e) return [`UnaryExpression_${name}`, op, e];
        this.pos = start;
      }
    }
    return this.postfixExpression();
  }

  private postfixExpression(): T | null {
    const lhs = this.leftHandSideExpression();
    if (!lhs) return null;
    const p = this.pos;
    const sp = this.spacesNoNL();
    for (const [op, name] of [
      ['++', 'postIncrement'],
      ['--', 'postDecrement'],
    ]) {
      if (this.src.startsWith(op, this.pos)) {
        this.pos += op.length;
        return [`PostfixExpression_${name}`, lhs, ['spacesNoNL', sp], op];
      }
    }
    this.pos = p;
    return lhs;
  }

  private leftHandSideExpression(): T | null {
    return this.memoized('LHS', () => this.callExpression() ?? this.newExpression());
  }

  private callExpression(): T | null {
    const start = this.pos;
    const m = this.memberExpression();
    const args = m && this.arguments();
    if (!args) return this.fail(start);
    let e: T = ['CallExpression_memberExpExp', m!, args];
    for (;;) {
      const next = this.memberSuffix(e, 'CallExpression');
      if (next) {
        e = next;
        continue;
      }
      const a = this.arguments();
      if (a) {
        e = ['CallExpression_callExpExp', e, a];
        continue;
      }
      return e;
    }
  }

  /** `X "[" Expression "]"` or `X "." identifierName`, for X = Member/CallExpression. */
  private memberSuffix(obj: T, prefix: string): T | null {
    const p = this.pos;
    if (this.eat('[')) {
      const e = this.expression(false);
      if (e && this.eat(']')) return [`${prefix}_arrayRefExp`, obj, '[', e, ']'];
      this.pos = p;
    }
    if (this.eat('.')) {
      const name = this.identifierName();
      if (name) return [`${prefix}_propRefExp`, obj, '.', name];
      this.pos = p;
    }
    return null;
  }

  private memberExpression(): T | null {
    return this.memoized('Member', () => {
      let e = this.memberBase();
      if (!e) return null;
      for (let next; (next = this.memberSuffix(e, 'MemberExpression')) !== null; ) e = next;
      return e;
    });
  }

  private memberBase(): T | null {
    const start = this.pos;
    const kw = this.keyword('new');
    if (kw) {
      const m = this.memberExpression();
      const args = m && this.arguments();
      if (args) return ['MemberExpression_newExp', kw, m!, args];
      this.pos = start;
    }
    return this.functionExpression() ?? this.primaryExpression();
  }

  private newExpression(): T | null {
    const m = this.memberExpression();
    if (m) return m;
    const start = this.pos;
    const kw = this.keyword('new');
    const e = kw && this.newExpression();
    if (!e) return this.fail(start);
    return ['NewExpression_newExp', kw!, e];
  }

  private arguments(): T | null {
    const start = this.pos;
    if (!this.eat('(')) return null;
    const list = this.listOf(() => this.assignmentExpression(false));
    if (!this.eat(')')) return this.fail(start);
    return ['Arguments', '(', list, ')'];
  }

  private primaryExpression(): T | null {
    const start = this.pos;
    const t = this.keyword('this');
    if (t) return t;
    const id = this.identifier();
    if (id) return id;
    const lit = this.literal();
    if (lit) return lit;
    const arr = this.arrayLiteral();
    if (arr) return arr;
    const obj = this.objectLiteral();
    if (obj) return obj;
    if (this.eat('(')) {
      const e = this.expression(false);
      if (e && this.eat(')')) return ['PrimaryExpression_parenExpr', '(', e, ')'];
    }
    return this.fail(start);
  }

  private arrayLiteral(): T | null {
    const start = this.pos;
    if (!this.eat('[')) return null;
    const list = this.listOf(
      () => this.assignmentExpression(false) ?? ['AssignmentExpressionOrElision_elision']
    );
    if (!this.eat(']')) return this.fail(start);
    return ['ArrayLiteral', '[', list, ']'];
  }

  private propertyName(): T | null {
    return (
      this.identifierName() ??
      this.lexicalToken('stringLiteral', () => this.stringLiteral()) ??
      this.lexicalToken('numericLiteral', () => this.numericLiteral())
    );
  }

  private propertyAssignment(): T | null {
    const start = this.pos;
    for (const word of ['get', 'set']) {
      const kw = this.keyword(word);
      if (!kw) continue;
      const name = this.propertyName();
      if (name && this.eat('(')) {
        const param = word === 'set' ? this.identifier() : null;
        if ((word === 'get' || param) && this.eat(')') && this.eat('{')) {
          const body = this.functionBody();
          if (this.eat('}')) {
            return [
              `PropertyAssignment_${word === 'get' ? 'getter' : 'setter'}`,
              kw,
              name,
              '(',
              ...(param ? [param] : []),
              ')',
              '{',
              body,
              '}',
            ];
          }
        }
      }
      this.pos = start;
    }
    const name = this.propertyName();
    if (name && this.eat(':')) {
      const e = this.assignmentExpression(false);
      if (e) return ['PropertyAssignment_simple', name, ':', e];
    }
    return this.fail(start);
  }

  private objectLiteral(): T | null {
    const start = this.pos;
    if (!this.eat('{')) return null;
    const afterBrace = this.pos;
    const list = this.listOf(() => this.propertyAssignment());
    if (this.eat('}')) return ['ObjectLiteral_noTrailingComma', '{', list, '}'];
    this.pos = afterBrace;
    const nonEmpty = this.listOf(() => this.propertyAssignment());
    if (nonEmpty[0] === 'NonemptyListOf' && this.eat(',') && this.eat('}')) {
      return ['ObjectLiteral_trailingComma', '{', nonEmpty, ',', '}'];
    }
    return this.fail(start);
  }
}

/** Parses an ES5 program. Returns its tree, or null on a syntax error. */
export function parse(src: string): Tree | null {
  return new Parser(src).parseProgram();
}
