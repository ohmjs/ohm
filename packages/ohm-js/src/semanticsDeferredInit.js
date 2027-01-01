import operationsAndAttributesGrammar from '../dist/operations-and-attributes.js';
import {Grammar} from './Grammar.js';
import {Semantics} from './Semantics.js';

initBuiltInSemantics(Grammar.BuiltInRules);
initPrototypeParser(operationsAndAttributesGrammar); // requires BuiltInSemantics

function initBuiltInSemantics(builtInRules) {
  const actions = {
    empty() {
      return this.iteration();
    },
    nonEmpty(first, sepOrRest, rest) {
      const elements =
        sepOrRest && sepOrRest.isList && sepOrRest.isList()
          ? sepOrRest.collect((_, elem) => elem)
          : rest.children;
      return this.iteration([first].concat(elements));
    },
    self(..._children) {
      return this;
    },
  };

  const builtInSemantics = Semantics.createSemantics(builtInRules, null).addOperation(
    'asIteration',
    {
      emptyListOf: actions.empty,
      nonemptyListOf: actions.nonEmpty,
      EmptyListOf: actions.empty,
      NonemptyListOf: actions.nonEmpty,
      _iter: actions.self,
    }
  );
  builtInSemantics._getSemantics().operations.asIteration.isBuiltIn = true;
  Semantics.BuiltInSemantics = builtInSemantics;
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
