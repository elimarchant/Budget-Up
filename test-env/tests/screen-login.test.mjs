// Signing up, logging in and getting back in after forgetting the password, done on the screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { user, setClock, tool } from './helpers.mjs';
import { screenTests, visitor, open, logIn, error, onHome, emailedCode, settings, toastSays, go, PW } from './ui.mjs';

screenTests();
const signUp = async (p, v) => {
  await p.click('[data-mode=signup]');
  for (const k of ['display_name', 'username', 'password', 'email']) if (v[k] !== undefined) await p.fill(`[name=${k}]`, v[k]);
  await p.click('form [type=submit]');
  await p.settled();
};
const good = { display_name: 'Dana', username: 'dana', password: PW, email: 'dana@example.test' };
const forgot = async (p, who) => {
  await p.click('#forgot');
  await p.fill('[name=identifier]', who);
  await p.click('form [type=submit]');
  await p.settled();
};

// A new person can sign up, sees their own budget on Home, logs out and logs back in.
test('sign up, land on Home, log out, log in again', async () => {
  const p = await visitor();
  await p.goto();
  await signUp(p, good);
  await onHome(p);
  assert.equal(await p.text('#hey'), 'Hey Dana');
  assert.match(await p.text('#led'), /Dana's budget/);
  await p.click('#menu-btn');
  await p.click('#logout');
  await p.see('Forgot password?');
  await logIn(p, 'dana');
  await onHome(p);
});

// Reloading the page doesn't log you out.
test('you stay logged in after a reload', async () => {
  const p = await open('dana');
  await p.reload();
  await onHome(p);
});

// After logging out, the back button and a reload show the login page and none of the budget.
test('after logging out, going back or reloading does not show the budget', async () => {
  const p = await open('dana');
  await go(p, 'view');
  await p.click('#menu-btn');
  await p.click('#logout');
  await p.see('Forgot password?');
  await p.run(() => history.back());
  await p.reload();
  await p.see('Forgot password?');
  assert.equal(await p.count('.tile'), 0);
});

// Signing up with an email that is already used shows why, and keeps what was typed.
test('sign-up with an email that already has an account is refused and explained', async () => {
  await user('dana');
  const p = await visitor();
  await p.goto();
  await signUp(p, { ...good, username: 'someone', email: 'DANA@Example.test' });
  assert.match(await error(p), /email already has an account/i);
  assert.equal(await p.value('[name=username]'), 'someone', 'what they typed is still there');
});

// Signing up with a username that is already used shows that it is taken.
test('sign-up with a username that is taken is refused', async () => {
  await user('dana');
  const p = await visitor();
  await p.goto();
  await signUp(p, { ...good, username: 'Dana', email: 'new@example.test' });
  assert.match(await error(p), /username is taken/i);
});

// Sign-up with several mistakes lists all of them at once, and works once they are corrected.
test('sign-up with everything wrong lists every problem', async () => {
  const p = await visitor();
  await p.goto();
  await signUp(p, { display_name: 'Dana', username: 'dana levi', password: 'short', email: '' });
  const e = await error(p);
  for (const problem of [/english letters/i, /at least 8/i, /email is required/i]) assert.match(e, problem);
  for (const [k, v] of Object.entries(good)) await p.fill(`[name=${k}]`, v);
  await p.click('form [type=submit]');
  await onHome(p);
});

// Pressing Create account on an empty form says what is missing.
test('an empty sign-up form explains what is missing', async () => {
  const p = await visitor();
  await p.goto();
  await signUp(p, {});
  assert.match(await error(p), /username is required/i);
});

// A wrong password shows a message and keeps the username, and then the right password logs in.
test('wrong password: says so, keeps the username, and the right one then works', async () => {
  await user('dana');
  const p = await visitor();
  await p.goto();
  await logIn(p, 'dana', 'not-my-password');
  assert.match(await error(p), /wrong username or password/i);
  assert.equal(await p.value('[name=username]'), 'dana');
  await logIn(p, 'dana');
  await onHome(p);
});

// Logging in works with the email in capital letters and the Enter key.
test('log in with the email, in capitals, pressing Enter', async () => {
  await user('dana');
  const p = await visitor();
  await p.goto();
  await p.fill('[name=username]', 'DANA@EXAMPLE.TEST');
  await p.fill('[name=password]', PW);
  await p.key('Enter');
  await onHome(p);
});

// After 10 wrong passwords the screen says to wait a minute; after waiting, the right password logs in.
test('too many wrong passwords: asked to wait a minute, then the right one works', async () => {
  await user('dana');
  const p = await visitor();
  await p.goto();
  for (let i = 0; i < 10; i++) { await logIn(p, 'dana', `wrong-password-${i}`); assert.match(await error(p), /wrong username/i); }
  await logIn(p, 'dana');
  assert.match(await error(p), /wait a minute/i);
  await setClock('2026-03-15T10:02:00Z');
  await logIn(p, 'dana');
  await onHome(p);
});

// The whole forgot-password path: take the code from the email, set a new password, log in with it, and the old one fails.
test('forgot password: code from the email, new password, logged in; the old password stops working', async () => {
  await user('dana');
  const p = await visitor();
  await p.goto();
  await forgot(p, 'dana@example.test');
  await p.fill('[name=code]', await emailedCode('dana@example.test'));
  await p.fill('[name=password]', 'my-new-password');
  await p.click('form [type=submit]');
  await onHome(p);
  await p.click('#menu-btn');
  await p.click('#logout');
  await logIn(p, 'dana', PW);
  assert.match(await error(p), /wrong username or password/i);
  await logIn(p, 'dana', 'my-new-password');
  await onHome(p);
});

// After 7 wrong codes, the right code still works, even pasted with a space in the middle.
test('forgot password: wrong code many times, then the right one with a space in it', async () => {
  await user('dana');
  const p = await visitor();
  await p.goto();
  await forgot(p, 'dana');
  const code = await emailedCode('dana@example.test');
  await p.fill('[name=password]', 'my-new-password');
  for (let i = 0; i < 7; i++) {
    await p.fill('[name=code]', code === '000000' ? '111111' : '000000');
    await p.click('form [type=submit]');
    await p.settled();
    assert.match(await error(p), /code is wrong/i);
  }
  await p.fill('[name=code]', `${code.slice(0, 3)} ${code.slice(3)}`);
  await p.click('form [type=submit]');
  await onHome(p);
});

// Using a reset code after 16 minutes says that it has expired.
test('forgot password: an expired code says it expired', async () => {
  await user('dana');
  const p = await visitor();
  await p.goto();
  await forgot(p, 'dana');
  await setClock('2026-03-15T10:16:00Z');
  await p.fill('[name=code]', await emailedCode('dana@example.test'));
  await p.fill('[name=password]', 'my-new-password');
  await p.click('form [type=submit]');
  await p.settled();
  assert.match(await error(p), /expired/i);
});

// Forgot password explains itself when the box is empty, when the email can't be sent, and when a code was just sent.
test('forgot password: nothing typed, email not working, and asking twice are all explained', async () => {
  await user('dana');
  const p = await visitor();
  await p.goto();
  await forgot(p, '');
  assert.match(await error(p), /type your username or email/i);
  await tool('email-failure', { on: true });
  await p.fill('[name=identifier]', 'dana');
  await p.click('form [type=submit]');
  await p.settled();
  assert.match(await error(p), /could not send/i);
  await tool('email-failure', { on: false });
  await p.click('form [type=submit]');
  await p.find('[name=code]');
  await p.click('#resend');
  await p.click('form [type=submit]');
  await p.see('already sent you a code');
});

// Moving between Log in and Create account doesn't clear the username, password or email.
test('switching between Log in and Create account keeps what was typed', async () => {
  const p = await visitor();
  await p.goto();
  await p.fill('[name=username]', 'dana');
  await p.fill('[name=password]', PW);
  await p.click('[data-mode=signup]');
  await p.fill('[name=email]', 'dana@example.test');
  await p.click('[data-mode=login]');
  await p.click('[data-mode=signup]');
  assert.deepEqual([await p.value('[name=username]'), await p.value('[name=password]'), await p.value('[name=email]')], ['dana', PW, 'dana@example.test']);
});

// In Account, a wrong current password shows a message on the same page, and the right one changes it.
test('changing the password: a wrong current one keeps you on the page, the right one works', async () => {
  const p = await open('dana');
  await settings(p, 'account');
  await p.fill('#pw [name=current]', 'not-it-at-all');
  await p.fill('#pw [name=next]', 'my-new-password');
  await p.click('#pw [type=submit]');
  await p.settled();
  assert.match(await error(p), /current password is wrong/i);
  await p.fill('#pw [name=current]', PW);
  await p.click('#pw [type=submit]');
  await toastSays(p, 'Password changed');
  await p.reload();
  await p.see('Change password');
});

// If the password was changed on another device, this one is sent to the login page with an explanation.
test('being logged out on another device asks you to log in again', async () => {
  const p = await open('dana');
  const laptop = await visitor();
  await laptop.goto();
  await logIn(laptop, 'dana');
  await onHome(laptop);
  await p.api.call('POST', '/api/me/password', { current: PW, next: 'my-new-password' });
  await go(laptop, 'maaser').catch(() => {}); // a page that asks the server
  await laptop.see('Please log in again');
});

// With no internet, logging in says you're offline, and works once the internet is back.
test('no internet: a clear message, and Try again works', async () => {
  await user('dana');
  const p = await visitor();
  await p.goto();
  await p.network('/api/', { offline: true });
  await logIn(p, 'dana');
  assert.match(await error(p), /offline/i);
  await p.network('/nothing');
  await logIn(p, 'dana');
  await onHome(p);
});
