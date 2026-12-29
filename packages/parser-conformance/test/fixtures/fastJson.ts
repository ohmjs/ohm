// A JSON parser with the kinds of optimisations (and optional bugs in them) that
// you'd find in a fast parser. Its AST is the same as `toAST` in json.ts.

const BUGS = {
  chunkedStrings: 'misses the end of a string at a multiple of 16 characters',
  chunkedSpaces: 'skips at most 16 whitespace characters',
  asciiTable: 'truncates characters to 7 bits, to look them up in a table',
  keywordHash: 'recognises `true` by its first and last character',
  hexBitTrick: 'accepts `g` as a hex digit',
  fixedStack: 'has a stack with a fixed size',
  listBuffer: 'loses an element when it grows a buffer',
  numberFastPath: 'forgets the exponent of a number with more than 15 digits',
  internedNumbers: 'treats a string of digits as a number',
  codePointOffsets: 'counts code points in positions',
};
export type JsonBug = keyof typeof BUGS;
export const JSON_BUGS = Object.keys(BUGS) as JsonBug[];

export interface JsonNode {
  type: string;
  start: number;
  end: number;
  [prop: string]: unknown;
}

class ParseError extends Error {}
const fail = (): never => {
  throw new ParseError();
};

export function fastJson(input: string, bug?: JsonBug): JsonNode | null {
  let pos = 0;
  let depth = 0;

  const isDigit = (i: number) => /^[0-9]$/.test(input[i] ?? '');
  const isHex = (i: number) => {
    const c = input[i] ?? '';
    return /^[0-9a-fA-F]$/.test(c) || (bug === 'hexBitTrick' && c === 'g');
  };
  const skipSpaces = () => {
    const start = pos;
    while (input[pos] <= ' ' && !(bug === 'chunkedSpaces' && pos - start === 16)) pos++;
  };
  const expect = (c: string) => (skipSpaces(), input[pos] === c ? pos++ : fail());
  const node = (type: string, start: number, props = {}): JsonNode => {
    const at = (i: number) => (bug === 'codePointOffsets' ? [...input.slice(0, i)].length : i);
    return {type, start: at(start), end: at(pos), ...props};
  };

  const string = (): JsonNode => {
    skipSpaces();
    const start = pos;
    expect('"');
    for (;;) {
      if (pos >= input.length) fail();
      let c = input.charCodeAt(pos);
      if (bug === 'asciiTable') c &= 0x7f;
      const length = pos - start - 1;
      pos++;
      if (c === 0x22) {
        if (!(bug === 'chunkedStrings' && length > 0 && length % 16 === 0)) break;
      } else if (c === 0x5c) {
        const e = input[pos++] ?? fail();
        if (e === 'u') {
          for (let i = 0; i < 4; i++) if (!isHex(pos++)) fail();
        } else if (!'"\\/bfnrt'.includes(e)) fail();
      }
    }
    const raw = input.slice(start + 1, pos - 1);
    if (bug === 'internedNumbers' && /^\d+$/.test(raw)) return node('Number', start, {raw});
    return node('String', start, {raw});
  };

  const number = (): JsonNode => {
    const start = pos;
    const digits = () => {
      if (!isDigit(pos)) fail();
      while (isDigit(pos)) pos++;
    };
    if (input[pos] === '-') pos++;
    if (input[pos] === '0') pos++;
    else digits();
    if (input[pos] === '.') pos++, digits();
    if (/^e$/i.test(input[pos]) && !(bug === 'numberFastPath' && pos - start > 15)) {
      pos++;
      if (/^[+-]$/.test(input[pos])) pos++;
      digits();
    }
    return node('Number', start, {raw: input.slice(start, pos)});
  };

  const list = <T>(close: string, elem: () => T): T[] => {
    pos++;
    if (bug === 'fixedStack' && ++depth > 64) fail();
    const ans: T[] = [];
    skipSpaces();
    if (input[pos] !== close) {
      do ans.push(elem());
      while ((skipSpaces(), input[pos] === ',' && ++pos));
    }
    expect(close);
    depth--;
    if (bug === 'listBuffer' && ans.length > 64) ans.splice(64, 1);
    return ans;
  };

  const value = (): JsonNode => {
    skipSpaces();
    const start = pos;
    if (input[pos] === '"') return string();
    if (input[pos] === '[') {
      const elements = list(']', value);
      return node('Array', start, {elements});
    }
    if (input[pos] === '{') {
      const members = list('}', () => {
        const key = string();
        expect(':');
        const val = value();
        return {type: 'Pair', start: key.start, end: val.end, key, value: val};
      });
      return node('Object', start, {members});
    }
    for (const word of ['true', 'false', 'null']) {
      const hashMatches =
        bug === 'keywordHash' &&
        word === 'true' &&
        input[pos] === 't' &&
        input[pos + word.length - 1] === 'e';
      if (input.startsWith(word, pos) || hashMatches) {
        pos += word.length;
        return node('Literal', start, {raw: word});
      }
    }
    return number();
  };

  try {
    const ans = value();
    skipSpaces();
    return pos === input.length ? ans : null;
  } catch (e) {
    if (e instanceof ParseError) return null;
    throw e;
  }
}
