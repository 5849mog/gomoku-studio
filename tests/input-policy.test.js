import test from 'node:test';
import assert from 'node:assert/strict';
import { createInputPolicy, INPUT_COMPATIBILITY_KEY } from '../input-policy.js';

test('normal input is accepted while synthetic events require explicit compatibility', () => {
  const values = new Map(), storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const policy = createInputPolicy(storage);
  assert.equal(policy.accepts({ isTrusted: true }), true);
  assert.equal(policy.accepts({ isTrusted: false }), false);
  assert.equal(policy.accepts(undefined), false);
  policy.setCompatible(true);
  assert.equal(values.get(INPUT_COMPATIBILITY_KEY), 'true');
  assert.equal(policy.accepts({ isTrusted: false }), true);
  assert.equal(createInputPolicy(storage).compatible, true);
  policy.setCompatible(false);
  assert.equal(policy.accepts({ isTrusted: false }), false);
});

test('blocked storage leaves a usable in-memory compatibility choice', () => {
  const storage = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); } };
  const policy = createInputPolicy(storage);
  assert.equal(policy.accepts({ isTrusted: false }), false);
  policy.setCompatible(true);
  assert.equal(policy.accepts({ isTrusted: false }), true);
});
