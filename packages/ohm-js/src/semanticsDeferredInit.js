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
    nonEmpty(first, _, rest) {
      return this.iteration([first].concat(rest.children));
    },
    self(..._children) {
      return this;
    },
  };

  Semantics.BuiltInSemantics = Semantics.createSemantics(builtInRules, null).addOperation(
    'asIteration',
    {
      emptyListOf: actions.empty,
      nonemptyListOf: actions.nonEmpty,
      EmptyListOf: actions.empty,
      NonemptyListOf: actions.nonEmpty,
      _iter: actions.self,
    }
  );

  const v18Actions = {
    empty() {
      return this.iteration();
    },
    nonEmpty(first, rest) {
      const elements = [first];
      for (const row of rest.children) {
        elements.push(row.isSeq() ? row.children[1] : row);
      }
      return this.iteration(elements);
    },
    self(..._children) {
      return this;
    },
  };
  Semantics.V18BuiltInSemantics = Semantics.createSemantics(
    builtInRules,
    null,
    true
  ).addOperation('asIteration', {
    emptyListOf: v18Actions.empty,
    nonemptyListOf: v18Actions.nonEmpty,
    EmptyListOf: v18Actions.empty,
    NonemptyListOf: v18Actions.nonEmpty,
    _iter: v18Actions.self,
  });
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
