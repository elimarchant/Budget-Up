import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomOtp, otpHash, validEmail, HttpError } from '../src/lib.js';

// A reset code always has exactly 6 digits, including when it starts with zeros.
test('randomOtp is always 6 digits', () => {
  for (let i = 0; i < 500; i++) assert.match(randomOtp(), /^\d{6}$/);
});

// The stored form of a reset code is different for each person and doesn't reveal the code.
test('otpHash is stable, tied to the user, and does not contain the code', async () => {
  const a = await otpHash('user-1', '123456');
  assert.equal(a, await otpHash('user-1', '123456'));
  assert.notEqual(a, await otpHash('user-2', '123456'));
  assert.notEqual(a, await otpHash('user-1', '654321'));
  assert.ok(!a.includes('123456'));
});

// An empty email is refused only where one is required, and a badly written one is always refused.
test('validEmail: required mode rejects empty, optional mode allows it, bad format always fails', () => {
  assert.throws(() => validEmail('', { required: true }), HttpError);
  assert.throws(() => validEmail(undefined, { required: true }), HttpError);
  assert.equal(validEmail(''), '');
  assert.equal(validEmail(' me@example.com ', { required: true }), 'me@example.com');
  assert.throws(() => validEmail('nope', { required: true }), HttpError);
});
