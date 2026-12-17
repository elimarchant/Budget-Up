// Several people, each in their own browser window, using the same budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { user, add, cat, list } from './helpers.mjs';
import { screenTests, visitor, open, go, settings, tiles, sheets, pressX, addEntry, toastSays, error, logIn, onHome, emailedCode, PW } from './ui.mjs';

screenTests();
const invite = async (u) => (await u.call('POST', `/api/ledgers/${u.L}/invites`)).token;
/** Dana and Yossi share a budget holding one ₪100 entry. */
async function couple() {
  const dana = await user('dana');
  const yossi = await user('yossi', { invite: await invite(dana) });
  await add(dana, { type: 'expense', amount: 100, category_id: (await cat(dana, 'Rent')).id, comment: 'the entry' });
  return { dana, yossi };
}
const editAmount = async (p, amount) => { await p.fill('.sheet [name=amount]', amount); await p.click('.sheet [type=submit]'); await p.settled(); };

// Someone who signs up from an invite link sees the same budget, and each sees what the other added and by whom.
test('invite someone on screen: they sign up from the link and both see the same budget', async () => {
  const dana = await open('dana');
  await addEntry(dana, 'income', { amount: 500 });
  await toastSays(dana, 'Income added');
  await settings(dana, 'sharing');
  await dana.click('[data-act=invite]');
  const link = await dana.value('.sheet .linkbox input');
  await pressX(dana);
  const yossi = await visitor();
  await yossi.goto(new URL(link).pathname);
  await yossi.see('invited you to join');
  for (const [k, v] of Object.entries({ display_name: 'Yossi', username: 'yossi', password: PW, email: 'yossi@example.test' })) await yossi.fill(`[name=${k}]`, v);
  await yossi.click('form [type=submit]');
  await onHome(yossi);
  assert.match(await yossi.text('#led'), /dana's budget/);
  assert.deepEqual(await tiles(yossi), ['₪500', '₪0', '₪500']);
  await addEntry(yossi, 'expense', { amount: 20, category: 'Rent' });
  await toastSays(yossi, 'Expense added');
  await go(dana, 'home');
  await dana.reload();
  assert.deepEqual(await tiles(dana), ['₪500', '₪20', '₪480']);
  assert.ok((await dana.text('.tx.expense')).includes('Yossi'), 'shows who added it');
});

// People who already have an account can join from a link, both by logging in and when already logged in.
test('an existing account joins from a link, by logging in or while already logged in', async () => {
  const dana = await user('dana');
  await user('yossi');
  const link = `/join/${await invite(dana)}`;
  const yossi = await visitor();
  await yossi.goto(link);
  await yossi.click('[data-mode=login]');
  await logIn(yossi, 'yossi');
  await onHome(yossi);
  assert.match(await yossi.text('#led'), /dana's budget/);
  const noa = await open('noa');
  await noa.goto(link);
  await noa.click('#join');
  await onHome(noa);
  assert.match(await noa.text('#led'), /dana's budget/);
});

// Someone who opens an invite and then uses "Forgot password?" still ends up in the shared budget.
test('an invited person who forgot their password still joins', async () => {
  const dana = await user('dana');
  await user('yossi');
  const p = await visitor();
  await p.goto(`/join/${await invite(dana)}`);
  await p.click('[data-mode=login]');
  await p.click('#forgot');
  await p.fill('[name=identifier]', 'yossi');
  await p.click('form [type=submit]');
  await p.find('[name=code]');
  await p.fill('[name=code]', await emailedCode('yossi@example.test'));
  await p.fill('[name=password]', 'my-new-password');
  await p.click('form [type=submit]');
  await onHome(p);
  assert.match(await p.text('#led'), /dana's budget/);
});

// Opening an invite link that doesn't work shows a message, and the person can still log in normally.
test('a link that no longer works says so and still lets you log in', async () => {
  await user('yossi');
  const p = await visitor();
  await p.goto('/join/not-a-real-link');
  await toastSays(p, 'expired');
  await logIn(p, 'yossi');
  await onHome(p);
});

// When two people edit one entry, the second sees the first's change, nothing is overwritten, and closing keeps the first's version.
test('two people edit the same entry: the first is kept, the second is told and can keep theirs', async () => {
  const { dana, yossi } = await couple();
  const d = await open(dana), y = await open(yossi);
  await d.click('.tx');
  await y.click('.tx');
  await d.fill('.sheet [name=amount]', 150);
  await y.fill('.sheet [name=amount]', 175);
  await d.click('.sheet [type=submit]');
  await toastSays(d, 'Saved');
  await y.click('.sheet [type=submit]');
  await y.settled();
  const message = await error(y);
  assert.match(message, /someone else changed this entry/i);
  assert.ok(message.includes('₪150'), 'it shows the other version');
  assert.equal(await y.value('.sheet [name=amount]'), '175', 'what they typed is still there');
  assert.equal((await list(dana))[0].amount, 15000, 'nothing was overwritten behind their back');
  await pressX(y);
  await y.until(() => document.querySelector('.tx')?.innerText.includes('₪150'), 'the other version in the list');
  await d.reload();
  await y.reload();
  assert.deepEqual(await tiles(d), ['₪0', '₪150', '-₪150']);
  assert.deepEqual(await tiles(y), await tiles(d), 'after a reload both see the same');
});

// After being told about the other person's change, pressing Save again saves your version.
test('two people edit the same entry: saving a second time uses your version', async () => {
  const { dana, yossi } = await couple();
  const y = await open(yossi);
  await y.click('.tx');
  await y.find('.sheet');
  await dana.call('PATCH', `/api/transactions/${(await list(dana))[0].id}`, { amount: 150 });
  await editAmount(y, 175);
  assert.match(await error(y), /someone else/i);
  await y.click('.sheet [type=submit]');
  await toastSays(y, 'Saved');
  assert.equal((await list(dana))[0].amount, 17500);
  assert.equal(await sheets(y), 0);
});

// Saving an entry that your partner just deleted tells you, closes the window and removes it from the list.
test('editing an entry the other person just deleted: told so, and the list is refreshed', async () => {
  const { dana, yossi } = await couple();
  const y = await open(yossi);
  await y.click('.tx');
  await y.find('.sheet');
  await dana.call('DELETE', `/api/transactions/${(await list(dana))[0].id}`);
  await editAmount(y, 175);
  await toastSays(y, 'already deleted');
  await y.see('Nothing yet this month');
  assert.equal(await sheets(y), 0);
});

// Deleting an entry that your partner already deleted tells you so and refreshes the list.
test('both delete the same entry: the second is told it is gone', async () => {
  const { dana, yossi } = await couple();
  const y = await open(yossi);
  await y.click('.tx');
  await y.click('.sheet [data-del]');
  await dana.call('DELETE', `/api/transactions/${(await list(dana))[0].id}`);
  await y.click('.sheet [data-yes]');
  await toastSays(y, 'already deleted');
  await y.see('Nothing yet this month');
});

// Entries in one budget never show up in another when switching between them.
test('two budgets stay separate when switching between them', async () => {
  const p = await open('dana');
  await addEntry(p, 'income', { amount: 500 });
  await toastSays(p, 'Income added');
  await p.click('#who');
  await p.click('.sheet [data-new]');
  await p.fill('.sheet [name=v]', 'Parents');
  await p.click('.sheet [type=submit]');
  await p.until(() => document.querySelector('#led').innerText.includes('Parents'), 'the new budget');
  await p.settled();
  assert.deepEqual(await tiles(p), ['₪0', '₪0', '₪0']);
  await p.click('#who');
  await p.click(".sheet .list-btn >> dana's budget");
  await p.until(() => document.querySelector('.tile .amt')?.textContent === '₪500', 'the first budget');
});

// Removing someone in Settings takes away their access and cancels the budget's open invite links.
test('removing someone on screen takes away their access and cancels open links', async () => {
  const { dana, yossi } = await couple();
  const d = await open(dana), y = await open(yossi);
  await y.see('the entry');
  await settings(d, 'sharing');
  assert.equal(await d.count('[data-act=revoke]'), 1);
  await d.click('[data-act=remove]');
  await d.click('.sheet [data-yes]');
  await toastSays(d, 'Removed');
  await d.until(() => !document.querySelector('[data-act=remove]') && !document.querySelector('[data-act=revoke]'), 'the person and the link to disappear');
  await y.reload();
  await y.gone('the entry');
});

// After switching budgets, the category list belongs to the new budget, and the expense is saved there.
test('each budget offers its own categories after switching', async () => {
  const u = await user('dana');
  const { id } = await u.call('POST', '/api/ledgers', { name: 'Parents' });
  await u.call('POST', `/api/ledgers/${id}/categories`, { name: 'Nurse' });
  const p = await open(u);
  const offered = async () => { await p.click('[data-act="add-expense"]'); await p.find('.sheet .chip >> Rent'); const c = await p.texts('.sheet .chip'); await pressX(p); return c; };
  assert.ok(!(await offered()).includes('Nurse'));
  await p.click('#who');
  await p.click('.sheet .list-btn >> Parents');
  await p.until(() => document.querySelector('#led').innerText.includes('Parents'), 'the other budget');
  await p.settled();
  assert.ok((await offered()).includes('Nurse'));
  await addEntry(p, 'expense', { amount: 10, category: 'Nurse' });
  await toastSays(p, 'Expense added');
  assert.equal((await list(u, undefined, undefined, id)).length, 1);
});

// The "someone changed this" message shows the other person's name and their new amount.
test('two people edit the same entry: the message names the person who changed it', async () => {
  const { dana, yossi } = await couple();
  await dana.call('PATCH', '/api/me', { display_name: 'דנה' });
  const y = await open(yossi);
  await y.click('.tx');
  await y.find('.sheet');
  await dana.call('PATCH', `/api/transactions/${(await list(dana))[0].id}`, { amount: 150 });
  await editAmount(y, 175);
  assert.match(await error(y), /דנה changed it to: ₪150/);
});

// The "already deleted" message shows the name of the person who deleted the entry.
test('editing an entry someone deleted: the message names who deleted it', async () => {
  const { dana, yossi } = await couple();
  const y = await open(yossi);
  await y.click('.tx');
  await y.find('.sheet');
  await dana.call('DELETE', `/api/transactions/${(await list(dana))[0].id}`);
  await editAmount(y, 175);
  await toastSays(y, 'dana already deleted this entry');
});
