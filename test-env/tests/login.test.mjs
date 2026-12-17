// Login, sign-up and forgot-password problems people actually run into.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fresh, user, anon, tool, setClock, PW } from './helpers.mjs';

beforeEach(fresh);
const forgot = (identifier) => anon().raw('POST', '/api/forgot', { identifier });
const reset = (identifier, code, password = 'brand-new-pass') => anon().raw('POST', '/api/reset', { identifier, code, password });
const codes = async () => (await tool('outbox')).map((m) => m.text.match(/is: (\d{6})/)[1]);
const signup = (b) => anon().raw('POST', '/api/signup', { username: 'new', password: PW, email: 'a@b.co', display_name: 'New', ...b });

// Signing up with a bad username and no email mentions both problems, not just the username.
test('sign-up: no email AND a bad username mentions the email too', async () => {
  assert.match((await signup({ username: 'dana levi', email: '' })).data.error, /email/i);
});

// A Hebrew username is either accepted or refused with a message that mentions English letters.
test('sign-up: the username error makes clear that only English letters work', async () => {
  const r = await signup({ username: 'דנה' });
  assert.ok(r.status === 200 || /english/i.test(r.data.error), r.data.error);
});

// You can log in with your email address instead of your username.
test('log in with the email address instead of the username', async () => {
  await user('dana');
  assert.equal((await anon().raw('POST', '/api/login', { username: 'dana@example.test', password: PW })).status, 200);
});

// A very long email in the login box gets the normal "wrong login" answer, not a technical error.
test('a long email typed as the username gets the normal wrong-login answer', async () => {
  const r = await anon().raw('POST', '/api/login', { username: 'a.very.long.address@some-company.example', password: PW });
  assert.doesNotMatch(r.data.error, /^value/, r.data.error);
});

// Resetting a password works when the email has capitals or spaces around it, and when the code has spaces in it.
test('forgot: capitals and spaces around the email are fine', async () => {
  await user('dana');
  await forgot('  Dana@Example.TEST ');
  const [code] = await codes();
  assert.equal((await reset('DANA', ` ${code.slice(0, 3)} ${code.slice(3)} `)).status, 200);
});

// After asking for a second reset code, the first one stops working and the second one works.
test('forgot: only the newest code works', async () => {
  await user('dana');
  await forgot('dana');
  await setClock('2026-03-15T10:02:00Z');
  await forgot('dana');
  const [a, b] = await codes();
  if (a !== b) assert.equal((await reset('dana', a)).status, 400);
  assert.equal((await reset('dana', b)).status, 200);
});

// If the reset email couldn't be sent, you can ask again immediately and get one.
test('forgot: if sending fails, asking again straight away sends a code', async () => {
  await user('dana');
  await tool('email-failure', { on: true });
  await forgot('dana');
  await tool('email-failure', { on: false });
  await forgot('dana');
  assert.equal((await codes()).length, 1);
});

// If sending a second code fails, the app says so and the first code can still be used.
test('forgot: a failed send says so, and the previous code keeps working', async () => {
  await user('dana');
  await forgot('dana');
  await setClock('2026-03-15T10:02:00Z');
  await tool('email-failure', { on: true });
  const r = await forgot('dana');
  assert.equal(r.status, 502);
  assert.match(r.data.error, /could not send/);
  assert.equal((await reset('dana', (await codes())[0])).status, 200);
});

// Asking for another code within a minute tells you that no new one was sent.
test('forgot: asking again within a minute says no new code was sent', async () => {
  await user('dana');
  assert.equal((await forgot('dana')).data.note, undefined);
  assert.match((await forgot('dana')).data.note, /already sent/);
});

// Asking for a reset code without typing a username or email is refused.
test('forgot: an empty box is refused', async () => {
  assert.equal((await forgot('  ')).status, 400);
});

// Someone who resets their password from an invite link also joins the budget, and keeps their own.
test('forgot: resetting from an invite link also joins the budget', async () => {
  const dana = await user('dana');
  await user('yossi');
  const { token } = await dana.call('POST', `/api/ledgers/${dana.L}/invites`);
  await forgot('yossi');
  const r = await anon().raw('POST', '/api/reset', { identifier: 'yossi', code: (await codes())[0], password: PW, invite: token });
  assert.equal(r.data.joined_ledger, dana.L);
  assert.equal(r.data.ledgers.length, 2);
});

// An invite link that was cancelled doesn't stop someone with the right password from logging in.
test('a cancelled invite link does not block a correct login', async () => {
  const dana = await user('dana');
  await user('yossi');
  const { token } = await dana.call('POST', `/api/ledgers/${dana.L}/invites`);
  await dana.call('DELETE', `/api/ledgers/${dana.L}/invites/${token}`);
  const r = await anon().raw('POST', '/api/login', { username: 'yossi', password: PW, invite: token });
  assert.equal(r.status, 200, r.data.error);
  assert.match(r.data.invite_error, /expired/);
});
