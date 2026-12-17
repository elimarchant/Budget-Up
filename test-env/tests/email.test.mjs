import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fresh, user, add, cat, tool, setClock } from './helpers.mjs';

let u;
beforeEach(async () => { await fresh(); u = await user('dana'); });
const cronOn = async (day) => { await setClock(`${day}T05:00:00Z`); await tool('cron', {}); return tool('outbox'); };

// The monthly email is sent once on the 1st with last month's correct totals, and never includes entry comments.
test('summary goes out once, on the 1st, for last month', async () => {
  await add(u, { type: 'income', amount: 1000 });
  await add(u, { type: 'expense', amount: 80, category_id: (await cat(u, 'Snacks')).id, comment: 'SECRET' });
  assert.equal((await cronOn('2026-03-31')).length, 0);
  assert.equal((await cronOn('2026-04-01')).length, 1);
  const out = await cronOn('2026-04-01');
  assert.equal(out.length, 1);
  assert.match(out[0].subject, /March 2026/);
  for (const s of [/Income: +₪1,000/, /Expenses: ₪80/, /Food: ₪80/, /Snacks: ₪80/, /left to give: ₪100/]) assert.match(out[0].text, s);
  assert.doesNotMatch(out[0].html + out[0].text, /SECRET/);
});

// Someone who picked day 31 gets the email on the 30th in a month that has only 30 days.
test('day 31 is sent on the last day of a shorter month', async () => {
  await u.call('PATCH', '/api/me', { email_day: 31 });
  await add(u, { type: 'income', amount: 1000 });
  assert.equal((await cronOn('2026-04-29')).length, 0);
  assert.equal((await cronOn('2026-04-30')).length, 1);
});

// No monthly email goes to someone who turned it off, or to someone with no entries.
test('no email when turned off or when nothing happened', async () => {
  const quiet = await user('quiet');
  await add(u, { type: 'income', amount: 1000 });
  await u.call('PATCH', '/api/me', { email_summary: false });
  assert.equal((await cronOn('2026-04-01')).length, 0);
  assert.ok(quiet);
});

// A name containing HTML code can't change how the email looks.
test('names with HTML in them are escaped in the email', async () => {
  await u.call('PATCH', '/api/me', { display_name: '<img src=x>' });
  await u.call('POST', '/api/me/test-summary');
  assert.doesNotMatch((await tool('outbox'))[0].html, /<img/);
});

// Sending yourself "this month so far" doesn't stop the regular monthly email.
test('"summary so far" does not replace the real one', async () => {
  await add(u, { type: 'income', amount: 1000 });
  await u.call('POST', '/api/me/test-summary');
  assert.equal((await cronOn('2026-04-01')).length, 2);
});

// A budget with maaser turned off has no maaser line in its email.
test('maaser line is left out when maaser is off', async () => {
  await add(u, { type: 'income', amount: 1000 });
  await u.call('PATCH', `/api/ledgers/${u.L}/maaser`, { enabled: false });
  assert.doesNotMatch((await cronOn('2026-04-01'))[0].text, /maaser/i);
});

// If the monthly email fails to send, it is sent the next day, and only once.
test('if email is down on the summary day, it is sent once email works again', async () => {
  await add(u, { type: 'income', amount: 1000 });
  await tool('email-failure', { on: true });
  await cronOn('2026-04-01');
  await tool('email-failure', { on: false });
  assert.equal((await cronOn('2026-04-02')).length, 1);
  assert.equal((await cronOn('2026-04-03')).length, 1, 'only once');
});

// If a day-31 email fails, it is sent on the 1st of the next month and still covers the right month.
test('a failed email for day 31 is retried in the next month, for the right month', async () => {
  await u.call('PATCH', '/api/me', { email_day: 31 });
  await add(u, { type: 'income', amount: 1000 });
  await tool('email-failure', { on: true });
  await cronOn('2026-04-30');
  await tool('email-failure', { on: false });
  const out = await cronOn('2026-05-01');
  assert.equal(out.length, 1);
  assert.match(out[0].subject, /March 2026/);
});
