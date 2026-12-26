import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {URL} from 'node:url';

import * as ohm from 'ohm-js';

test('ES2022 postfix updates', () => {
  const path = new URL('../gen/es2022.grammar.ohm', import.meta.url);
  const grammar = ohm.grammar(readFileSync(path, 'utf8'));
  for (const input of ['i++;', 'i--;', 'obj.value++;', 'x=i++;']) {
    const result = grammar.match(input, 'Script');
    assert.ok(result.succeeded(), result.message);
  }
});
