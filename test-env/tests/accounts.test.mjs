import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fresh, user, anon, tool, sql, setClock, PW } from './helpers.mjs';

beforeEach(fresh);
const login = (username, password = PW) => anon().raw('POST', '/api/login', { username, password });
const codeFrom = (mail) => mail.text.match(/is: (\d{6})/)[1];
const wrong = (code) => (code === '111111' ? '222222' : '111111');

// A new account can be created, logged out of and logged in to; the username works in capitals and a wrong password is refused.
test('sign up, log out, log in', async () => {
  const u = await user('dana');
  assert.equal((await u.call('GET', '/api/me')).user.username, 'dana');
  await u.call('POST', '/api/logout');
  assert.equal((await u.call('GET', '/api/me')).user, null);
  assert.equal((await login('DANA')).status, 200);
  assert.equal((await login('dana', 'not-the-password')).status, 401);
});

// Sign-up refuses a taken or invalid username, a short password, a missing or invalid email, and a fake invite.
test('bad sign-ups are refused', async () => {
  await user('dana');
  const ok = { username: 'new', password: PW, email: 'a@b.co' };
  for (const [bad, status] of [[{ username: 'Dana' }, 409], [{ username: 'a b c' }, 400], [{ password: 'short' }, 400], [{ email: '' }, 400],
    [{ email: 'nope' }, 400], [{ username: 12345 }, 400], [{ invite: 'fake' }, 410]]) {
    assert.equal((await anon().raw('POST', '/api/signup', { ...ok, ...bad })).status, status, JSON.stringify(bad));
  }
});

// A 2-letter username or 7-letter password gets a "too short" message, not "is required".
test('a too-short username or password says it is too short', async () => {
  const name = await anon().raw('POST', '/api/signup', { username: 'ab', password: PW, email: 'a@b.co' });
  const pass = await anon().raw('POST', '/api/signup', { username: 'abc', password: 'seven77', email: 'a@b.co' });
  assert.doesNotMatch(name.data.error, /is required/);
  assert.doesNotMatch(pass.data.error, /is required/);
});

// 40 wrong passwords over several minutes are allowed, but the 11th try within one minute has to wait, by username or by email.
test('wrong passwords: no total limit, only a pause after 10 in a minute', async () => {
  await user('dana');
  for (let minute = 0; minute < 4; minute++) {
    await setClock(`2026-03-15T10:0${minute * 2}:00Z`);
    for (let i = 0; i < 10; i++) assert.equal((await login('dana', 'wrong-password')).status, 401);
  }
  assert.equal((await login('dana')).status, 429);
  assert.equal((await login('dana@example.test')).status, 429, 'the email is not a way around it');
  await setClock('2026-03-15T10:07:30Z');
  assert.equal((await login('dana')).status, 200);
});

// 30 wrong logins and 30 wrong codes sent at the same instant: only 10 of each are checked, so a program can't rush past the limit.
test('guesses sent all at once cannot get past the pause', async () => {
  await user('dana');
  await anon().call('POST', '/api/forgot', { identifier: 'dana' });
  const code = codeFrom((await tool('outbox'))[0]);
  const logins = await Promise.all(Array.from({ length: 30 }, () => login('dana', 'wrong-password')));
  const resets = await Promise.all(Array.from({ length: 30 }, () =>
    anon().raw('POST', '/api/reset', { identifier: 'dana', code: wrong(code), password: PW })));
  assert.equal(logins.filter((r) => r.status === 401).length, 10);
  assert.equal(resets.filter((r) => r.status === 400).length, 10);
});

// Someone told to wait after too many wrong passwords can still reset it by email and log in straight away.
test('forgot password still works while the login is paused, and ends the pause', async () => {
  await user('dana');
  for (let i = 0; i < 11; i++) await login('dana', 'wrong-password');
  await anon().call('POST', '/api/forgot', { identifier: 'dana' });
  const code = codeFrom((await tool('outbox'))[0]);
  assert.equal((await anon().raw('POST', '/api/reset', { identifier: 'dana', code, password: 'brand-new-pass' })).status, 200);
  assert.equal((await login('dana', 'brand-new-pass')).status, 200);
});

// Typing the wrong current password when changing it gives a clear message and does not log you out.
test('a wrong current password says so and keeps you logged in', async () => {
  const u = await user('dana');
  const r = await u.raw('POST', '/api/me/password', { current: 'not-it', next: 'another-password' });
  assert.equal(r.status, 400); // 401 would make the app show the login page
  assert.match(r.data.error, /current password is wrong/i);
  assert.equal((await u.call('GET', '/api/me')).user.username, 'dana');
});

// Two accounts can't have the same email: not at sign-up, not by editing the account, not in capitals, and not when both sign up at once.
test('one account per email', async () => {
  const dana = await user('dana');
  const r = await anon().raw('POST', '/api/signup', { username: 'other', password: PW, email: 'DANA@example.test' });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /already has an account/);
  const yossi = await user('yossi');
  assert.equal((await yossi.raw('PATCH', '/api/me', { email: 'Dana@Example.test' })).status, 409);
  assert.equal((await dana.raw('PATCH', '/api/me', { email: 'Dana@Example.test', display_name: 'D' })).status, 200);
  const both = await Promise.all(['one', 'two'].map((username) =>
    anon().raw('POST', '/api/signup', { username, password: PW, email: 'same@example.test' })));
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
});

// If two old accounts already share an email, they can still change their name and other details.
test('older accounts that already share an email can still save their other details', async () => {
  await user('dana'); const yossi = await user('yossi');
  await sql("UPDATE users SET email='dana@example.test' WHERE username='yossi'");
  assert.equal((await yossi.raw('PATCH', '/api/me', { display_name: 'Y', email: 'dana@example.test' })).status, 200);
});

// After changing the password, this device stays logged in and the others are logged out.
test('changing the password signs out other devices', async () => {
  const phone = await user('dana');
  const laptop = anon();
  await laptop.call('POST', '/api/login', { username: 'dana', password: PW });
  await phone.call('POST', '/api/me/password', { current: PW, next: 'another-password' });
  assert.ok((await phone.call('GET', '/api/me')).user);
  assert.equal((await laptop.call('GET', '/api/me')).user, null);
});

// You are still logged in after almost a year, and logged out after more than a year.
test('session lasts a year, then ends', async () => {
  const u = await user('dana');
  await setClock('2027-03-10T10:00:00Z');
  assert.ok((await u.call('GET', '/api/me')).user);
  await setClock('2028-03-20T10:00:00Z');
  assert.equal((await u.call('GET', '/api/me')).user, null);
});

// The emailed reset code goes to the right address, sets the new password, and can't be used a second time.
test('forgot password: emailed code works once', async () => {
  await user('dana');
  await anon().call('POST', '/api/forgot', { identifier: 'dana@example.test' });
  const [mail] = await tool('outbox');
  assert.deepEqual(mail.to, ['dana@example.test']);
  const body = { identifier: 'dana', code: codeFrom(mail), password: 'brand-new-pass' };
  assert.equal((await anon().raw('POST', '/api/reset', body)).status, 200);
  assert.equal((await anon().raw('POST', '/api/reset', body)).status, 400);
  assert.equal((await login('dana', 'brand-new-pass')).status, 200);
});

// A reset code is refused 16 minutes after it was sent.
test('reset code expires after 15 minutes', async () => {
  await user('dana');
  await anon().call('POST', '/api/forgot', { identifier: 'dana' });
  const code = codeFrom((await tool('outbox'))[0]);
  await setClock('2026-03-15T10:16:00Z');
  assert.equal((await anon().raw('POST', '/api/reset', { identifier: 'dana', code, password: PW })).status, 400);
});

// Asking for a reset code 3 times in a row sends only one email.
test('at most one reset code a minute', async () => {
  await user('dana');
  for (let i = 0; i < 3; i++) await anon().call('POST', '/api/forgot', { identifier: 'dana' });
  assert.equal((await tool('outbox')).length, 1);
});

// Entering wrong codes doesn't get around the limits of one email a minute and five an hour.
test('wrong codes do not lift the limits on how many codes are emailed', async () => {
  await user('dana');
  for (let round = 0; round < 8; round++) {
    await anon().call('POST', '/api/forgot', { identifier: 'dana' });
    const code = codeFrom((await tool('outbox')).at(-1));
    for (let i = 0; i < 6; i++) await anon().raw('POST', '/api/reset', { identifier: 'dana', code: wrong(code), password: PW });
  }
  assert.equal((await tool('outbox')).length, 1, 'codes sent within one minute');
  for (let m = 1; m < 10; m++) {
    await setClock(`2026-03-15T10:${String(m * 2).padStart(2, '0')}:00Z`);
    await anon().call('POST', '/api/forgot', { identifier: 'dana' });
  }
  assert.equal((await tool('outbox')).length, 5, 'codes sent within one hour');
});

// Any number of wrong codes is allowed over time, with a pause after 10 in a minute; the right code then still works.
test('wrong reset codes: no total limit, only a pause after 10 in a minute', async () => {
  await user('dana');
  await anon().call('POST', '/api/forgot', { identifier: 'dana' });
  const code = codeFrom((await tool('outbox'))[0]);
  const send = (c) => anon().raw('POST', '/api/reset', { identifier: 'dana', code: c, password: PW });
  for (let minute = 0; minute < 3; minute++) {
    await setClock(`2026-03-15T10:0${minute * 2}:00Z`);
    for (let i = 0; i < 10; i++) assert.equal((await send(wrong(code))).status, 400);
    assert.equal((await send(code)).status, 429);
  }
  await setClock('2026-03-15T10:05:30Z');
  assert.equal((await send(code)).status, 200);
});

// Resetting the password logs out every other device and logs in the one that did the reset.
test('resetting a forgotten password logs out every other device', async () => {
  const phone = await user('dana');
  await anon().call('POST', '/api/forgot', { identifier: 'dana' });
  const code = codeFrom((await tool('outbox'))[0]), laptop = anon();
  await laptop.call('POST', '/api/reset', { identifier: 'dana', code, password: 'brand-new-pass' });
  assert.equal((await phone.call('GET', '/api/me')).user, null);
  assert.ok((await laptop.call('GET', '/api/me')).user);
});

// Anyone can ask whether the app is working, without logging in.
test('the health check answers without a login', async () => {
  const { status, data } = await anon().raw('GET', '/api/health');
  assert.equal(status, 200);
  assert.equal(data.ok, true);
});
