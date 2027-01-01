import {_grammar, _grammars} from './main.js';
import {MatchResult} from './MatchResult.js';

const buildOptions = {v18: true, eliminateLookaheads: true};

export * from './main.js';

export function grammar(source, optNamespace) {
  return _grammar(source, optNamespace, buildOptions);
}

export function grammars(source, optNamespace) {
  return _grammars(source, optNamespace, buildOptions);
}

export function getCstRoot(matchResult) {
  if (!matchResult.succeeded()) {
    throw new Error('Cannot get CST root: no successful match');
  }
  return matchResult._cst;
}

function patchProto(proto, name, value) {
  if (!proto[name]) {
    Object.defineProperty(proto, name, {value, configurable: true, writable: true});
  }
}

patchProto(MatchResult.prototype, 'getCstRoot', function () {
  return getCstRoot(this);
});
patchProto(MatchResult.prototype, 'use', function (cb) {
  return cb(this);
});
patchProto(MatchResult.prototype, 'detach', () => {});
