import operationsAndAttributesGrammar from '../dist/operations-and-attributes.js';
import {Grammar} from './Grammar.js';
import {Semantics} from './Semantics.js';

initBuiltInSemantics(Grammar.BuiltInRules);
initPrototypeParser(operationsAndAttributesGrammar); // requires BuiltInSemantics

function initBuiltInSemantics(builtInRules) {
  Semantics.BuiltInSemantics = createBuiltInSemantics(builtInRules, false);
  Semantics.BuiltInSemanticsV18 = createBuiltInSemantics(builtInRules, true);
}

function createBuiltInSemantics(builtInRules, v18) {
  const actions = v18
    ? {
        empty() {
          return this.iteration();
        },
        nonEmpty(first, rest) {
          return this.iteration([first].concat(rest.collect((_, elem) => elem)));
        },
        self(..._children) {
          return this;
        },
      }
    : {
        empty() {
          return this.iteration();
        },
        nonEmpty(first, _, rest) {
          return this.iteration([first].concat(rest.children));
        },
        self(..._children) {
          return this;
        },
      };

  const prevV18 = builtInRules._v18;
  builtInRules._v18 = v18;
  try {
    const proxy = Semantics.createSemantics(builtInRules, null).addOperation('asIteration', {
      emptyListOf: actions.empty,
      nonemptyListOf: actions.nonEmpty,
      EmptyListOf: actions.empty,
      NonemptyListOf: actions.nonEmpty,
      _iter: actions.self,
    });
    // The action dict was validated above against the version-specific arity.
    proxy._getSemantics().checkedActionDicts = true;
    return proxy;
  } finally {
    builtInRules._v18 = prevV18;
  }
}

function initPrototypeParser(grammar) {
  Semantics.prototypeGrammarSemantics = grammar.createSemantics().addOperation('parse', {
    AttributeSignature(name) {
      return {
        name: name.parse(),
        formals: [],
      };
    },
    OperationSignature(name, optFormals) {
      return {
        name: name.parse(),
        formals: optFormals.children.map(c => c.parse())[0] || [],
      };
    },
    Formals(oparen, fs, cparen) {
      return fs.asIteration().children.map(c => c.parse());
    },
    name(first, rest) {
      return this.sourceString;
    },
  });
  Semantics.prototypeGrammar = grammar;
}
