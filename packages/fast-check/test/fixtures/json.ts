// A reference implementation of a JSON parser: a grammar, and an operation that
// produces an AST.

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import * as ohm from 'ohm-js-legacy';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const json = ohm.grammar(
  fs.readFileSync(path.join(__dirname, '../../../lang-json/json.ohm'), 'utf-8')
);

const position = (node: any) => ({start: node.source.startIdx, end: node.source.endIdx});
const list = (first: any, rest: any) => [first, ...rest.children].map((c: any) => c.toAST());

const semantics = json.createSemantics().addOperation<unknown>('toAST', {
  Object_empty(_open, _close) {
    return {type: 'Object', ...position(this), members: []};
  },
  Object_nonEmpty(_open, first, _commas, rest, _close) {
    return {type: 'Object', ...position(this), members: list(first, rest)};
  },
  Pair(key, _colon, value) {
    return {type: 'Pair', ...position(this), key: key.toAST(), value: value.toAST()};
  },
  Array_empty(_open, _close) {
    return {type: 'Array', ...position(this), elements: []};
  },
  Array_nonEmpty(_open, first, _commas, rest, _close) {
    return {type: 'Array', ...position(this), elements: list(first, rest)};
  },
  String(str) {
    return {type: 'String', ...position(this), raw: str.sourceString.slice(1, -1)};
  },
  Number(num) {
    return {type: 'Number', ...position(this), raw: num.sourceString};
  },
  True(_) {
    return {type: 'Literal', ...position(this), raw: 'true'};
  },
  False(_) {
    return {type: 'Literal', ...position(this), raw: 'false'};
  },
  Null(_) {
    return {type: 'Literal', ...position(this), raw: 'null'};
  },
});

export const toAST = (match: ohm.MatchResult) => semantics(match).toAST();
