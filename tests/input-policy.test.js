import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptsTrustedInput } from '../input-policy.js';

test('only browser-trusted events pass the input check', () => {
  assert.equal(acceptsTrustedInput({ isTrusted: true }), true);
  assert.equal(acceptsTrustedInput({ isTrusted: false }), false);
  assert.equal(acceptsTrustedInput({}), false);
  assert.equal(acceptsTrustedInput(null), false);
  assert.equal(acceptsTrustedInput(undefined), false);
});

test('the previous compatibility preference cannot enable synthetic input', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let reads = 0;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem(key) { reads++; return key === 'gomoku-assisted-input' ? 'true' : null; }
  } });
  try {
    assert.equal(acceptsTrustedInput({ isTrusted: false }), false);
    assert.equal(reads, 0);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});
