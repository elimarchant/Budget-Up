// View, categories, defaults, maaser, account and help pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { user, add, cat, cats, list, tool, setClock } from './helpers.mjs';
import { screenTests, open, go, settings, tiles, sheets, pressX, toastSays, error } from './ui.mjs';

screenTests();
const spend = async (u, amount, name, date = '2026-03-15', comment = '') => add(u, { type: 'expense', amount, category_id: (await cat(u, name)).id, date, comment });
const spentIs = (p, amount) => p.until((a) => document.querySelectorAll('.tile .amt')[1]?.textContent === a, `Spent ${amount}`, amount);

// View shows the right totals for a month, a year, a category and its subcategories, and opens the right entries.
test('View: totals per category and subcategory, month and year', async () => {
  const u = await user('dana');
  await add(u, { type: 'income', amount: 1000 });
  await spend(u, 60, 'Shopping');
  await spend(u, 40, 'Snacks');
  await spend(u, 100, 'Rent');
  await spend(u, 500, 'Rent', '2026-01-05');
  const p = await open(u);
  await go(p, 'view');
  assert.deepEqual(await tiles(p), ['₪1,000', '₪200', '₪800']);
  assert.ok((await p.text('.cat-main >> Food')).includes('₪100'));
  await p.click('.cat-main >> Food');
  assert.ok((await p.text('.cat-sub >> Shopping')).includes('₪60'));
  await p.click('.cat-sub >> Snacks');
  await p.see('1 entry · March 2026');
  await pressX(p);
  await p.click('[data-act=period][data-v=year]');
  await spentIs(p, '₪700');
  await p.click('tr >> January');
  await spentIs(p, '₪500');
});

// In View, the Expenses, Income and Choose buttons change the totals to only what was picked.
test('View: Expenses, Income and Choose filter the totals', async () => {
  const u = await user('dana');
  await add(u, { type: 'income', amount: 1000 });
  await spend(u, 60, 'Shopping');
  await spend(u, 100, 'Rent');
  const p = await open(u);
  await go(p, 'view');
  await p.click('[data-act=show][data-v=expenses]');
  assert.deepEqual(await tiles(p), ['₪160']);
  await p.click('[data-act=show][data-v=income]');
  assert.deepEqual(await tiles(p), ['₪1,000']);
  await p.click('[data-act=pick]');
  await p.click('.sheet .list-btn >> Rent');
  await p.click('.sheet [data-apply]');
  assert.deepEqual(await tiles(p), ['₪100']);
});

// Changing an entry opened from View updates the totals in View straight away.
test('editing an entry from View updates View', async () => {
  const u = await user('dana');
  await spend(u, 100, 'Rent');
  const p = await open(u);
  await go(p, 'view');
  await p.click('.cat-main >> Rent');
  await p.click('.sheet .tx');
  await p.fill('.sheet [name=amount]', 150);
  await p.click('.sheet [type=submit]');
  await spentIs(p, '₪150');
  assert.equal(await sheets(p), 0);
});

// Categories can be added, renamed, moved and removed, and a removed one can no longer be picked for an expense.
test('categories: add, rename, add a subcategory, move and remove', async () => {
  const p = await open('dana');
  await settings(p, 'categories');
  const name = async (text) => { await p.fill('.sheet [name=v]', text); await p.click('.sheet [type=submit]'); };
  const menu = async (n, what) => { await p.click(`.dots[aria-label="Options for ${n}"]`); await p.click(`.sheet [data-do=${what}]`); };
  await p.click('[data-act=add-main]');
  await name('Pets');
  await toastSays(p, 'Added');
  await menu('Pets', 'rename');
  await name('Animals');
  await toastSays(p, 'Renamed');
  await menu('Animals', 'addsub');
  await name('Vet');
  await p.see('Vet');
  await menu('Clothes', 'move');
  await p.click('.sheet .list-btn >> Animals');
  await toastSays(p, 'Moved');
  await menu('Vet', 'delete');
  await p.click('.sheet [data-yes]');
  await toastSays(p, 'Removed');
  const all = await cats(p.api), by = (n) => all.find((c) => c.name === n);
  assert.equal(by('Clothes').parent_id, by('Animals').id);
  assert.ok(by('Vet').archived);
  assert.ok(!by('Pets'));
  await go(p, 'home');
  await p.click('[data-act="add-expense"]');
  await p.find('.sheet .chip >> Clothes');
  assert.ok(!(await p.texts('.sheet .chip')).includes('Vet'), 'a removed category cannot be picked');
});

// An old entry keeps the name of its removed category, and View still counts it.
test('a removed category stays on its old entries and in the totals', async () => {
  const u = await user('dana');
  await spend(u, 80, 'Snacks');
  await u.call('DELETE', `/api/categories/${(await cat(u, 'Food')).id}`);
  const p = await open(u);
  assert.ok((await p.text('.tx')).includes('Food › Snacks'));
  await go(p, 'view');
  assert.ok((await p.text('.cat-main >> Food')).includes('₪80'));
});

// A default expense is added right away and next month at its new amount; deleting it keeps the entries already added.
test('default expenses: added right away, again next month, editable and removable', async () => {
  const p = await open('dana');
  await settings(p, 'defaults');
  await p.click('[data-act=add][data-type=expense]');
  await p.fill('.sheet [name=amount]', 4500);
  await p.click('.sheet .chip >> Rent');
  await p.click('.sheet [type=submit]');
  await toastSays(p, 'Saved');
  await go(p, 'home');
  assert.deepEqual(await tiles(p), ['₪0', '₪4,500', '-₪4,500']);
  await p.find('.tx .auto');
  await settings(p, 'defaults');
  await p.click('[data-act=edit]');
  await p.fill('.sheet [name=amount]', 5000);
  await p.click('.sheet [type=submit]');
  await p.until(() => document.querySelector('[data-act=edit]')?.innerText.includes('₪5,000'), 'the new amount');
  await setClock('2026-04-01T06:00:00Z');
  assert.deepEqual((await list(p.api)).map((t) => [t.date, t.amount]), [['2026-04-01', 500000], ['2026-03-01', 450000]]);
  await p.click('[data-act=edit]');
  await p.click('.sheet [data-del]');
  await p.click('.sheet [data-yes]');
  await p.see('No default expenses yet');
  assert.equal((await list(p.api)).length, 2, 'entries already added stay');
});

// Maaser starts at 10% of income, goes down when you give, shows extra as credit, and goes back up if a payment is removed.
test('maaser: 10% of income, giving lowers it, extra is remembered, removing a payment restores it', async () => {
  const p = await open('dana');
  await add(p.api, { type: 'income', amount: 2000 });
  await go(p, 'maaser');
  const headline = (text) => p.until((t) => document.querySelector('.maaser-card')?.innerText.includes(t), `"${text}" at the top`, text);
  const give = async (amount) => { await p.click('[data-act=give]'); await p.fill('.sheet [name=amount]', amount); await p.click('.sheet [type=submit]'); };
  await headline('₪200');
  await give(50);
  await headline('₪150');
  await give(200);
  await headline('Extra given: ₪50');
  await p.click('[data-act=del-give]'); // the newest payment is first
  await p.click('.sheet [data-yes]');
  await headline('₪150');
  await go(p, 'home');
  await p.until(() => document.querySelector('#maaser-amt')?.innerText === '₪150', 'maaser on Home');
});

// Changing the maaser % on screen, with and without past months, shows the amounts worked out by hand.
test('maaser: changing the % on screen gives the expected amounts', async () => {
  const u = await user('dana');
  await add(u, { type: 'income', amount: 1000, date: '2026-02-10' });
  await add(u, { type: 'income', amount: 1000, date: '2026-03-10' });
  const p = await open(u);
  const setPct = async (pct, past) => {
    await settings(p, 'maaser');
    await p.fill('#mf [name=pct]', pct);
    if (past) await p.click('#mf [name=apply_past]');
    await p.click('#mf [type=submit]');
    await toastSays(p, 'Saved');
    await p.settled();
    await go(p, 'maaser');
    return p.text('.maaser-card .big');
  };
  assert.equal(await setPct(20), '₪300', '10% of February + 20% of March');
  assert.equal(await setPct(20, true), '₪400', '20% of both');
  assert.equal(await setPct(5, true), '₪100', '5% of both');
});

// A % of 0, 101 or 12.5 is refused on screen, and turning maaser off hides it from the menu and Home.
test('maaser: an impossible % is refused, and it can be turned off', async () => {
  const p = await open('dana');
  await settings(p, 'maaser');
  for (const bad of [0, 101, 12.5]) {
    await p.fill('#mf [name=pct]', bad);
    await p.click('#mf [type=submit]');
    await p.settled();
    assert.match(await error(p), /1 to 100/);
  }
  await p.fill('#mf [name=pct]', 10);
  await p.click('#mf [name=enabled]');
  await p.click('#mf [type=submit]');
  await toastSays(p, 'Saved');
  await p.reload();
  await p.click('#menu-btn');
  await p.find('.drawer.open');
  assert.equal(await p.count('.drawer nav a[href="#/maaser"]'), 0, 'hidden from the menu');
  await p.click('.drawer nav a[href="#/"]');
  await p.find('[data-act="add-income"]');
  assert.equal(await p.count('#maaser-link'), 0, 'hidden from Home');
});

// In Account, an email used by someone else or an invalid one is refused, and a new name and email are saved.
test('account: name and email can be changed, and bad ones are refused', async () => {
  await user('yossi');
  const p = await open('dana');
  await settings(p, 'account');
  const save = async (v) => { for (const [k, x] of Object.entries(v)) await p.fill(`#profile [name=${k}]`, x); await p.click('#profile [type=submit]'); await p.settled(); };
  await save({ email: 'yossi@example.test' });
  assert.match(await error(p), /another account/i);
  await save({ email: 'nope' });
  assert.match(await error(p), /does not look right/i);
  await save({ email: 'new@example.test', display_name: 'דנה' });
  await toastSays(p, 'Saved');
  await p.reload();
  assert.equal(await p.text('#hey'), 'Hey דנה');
  assert.equal(await p.value('#profile [name=email]'), 'new@example.test');
});

// The "summary so far" button sends an email to the right address with the right income.
test('account: "summary so far" arrives in the inbox with the right numbers', async () => {
  const u = await user('dana');
  await add(u, { type: 'income', amount: 1234.5 });
  const p = await open(u);
  await settings(p, 'account');
  await p.click('#sample');
  await toastSays(p, 'dana@example.test');
  const [mail] = await tool('outbox');
  assert.deepEqual(mail.to, ['dana@example.test']);
  assert.match(mail.text, /Income: +₪1,234\.50/);
});

// Each Settings page opens with the right title, and a Help question opens and closes.
test('every Settings page opens, and Help questions open and close', async () => {
  const p = await open('dana');
  for (const [sub, title] of [['categories', 'Categories'], ['defaults', 'Default expenses'], ['sharing', 'Sharing & budgets'], ['account', 'Account'], ['help', 'Help']]) {
    await settings(p, sub);
    assert.equal(await p.text('#main h1'), title);
  }
  const opened = () => p.run(() => document.querySelectorAll('details[open]').length);
  await p.click('details summary');
  assert.equal(await opened(), 1);
  await p.click('details summary');
  assert.equal(await opened(), 0);
});

// Light mode turns the page light blue with black words, is still on after a reload, and can be turned off again.
test('light mode: turns on, stays on after a reload, and turns off', async () => {
  const p = await open('dana');
  const colors = () => p.run(() => { const s = getComputedStyle(document.body); return [s.backgroundColor, s.color]; });
  const normal = await colors(), light = ['rgb(227, 242, 255)', 'rgb(0, 0, 0)'];
  assert.notDeepEqual(normal, light);
  await go(p, 'settings');
  await p.click('#light');
  assert.deepEqual(await colors(), light);
  await p.reload();
  assert.deepEqual(await colors(), light, 'still on after a reload');
  assert.equal(await p.value('#light'), true, 'the switch shows it is on');
  await p.click('#light');
  assert.deepEqual(await colors(), normal);
  await p.reload();
  assert.deepEqual(await colors(), normal, 'still off after a reload');
});

// On a phone that is in dark mode the app is dark, and light mode still makes it bright with black words.
test('light mode wins over a phone that is in dark mode', async () => {
  const p = await open('dana');
  await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  const colors = () => p.run(() => { const s = getComputedStyle(document.body); return [s.backgroundColor, s.color]; });
  assert.deepEqual(await colors(), ['rgb(14, 20, 34)', 'rgb(238, 242, 250)'], 'dark to begin with');
  await go(p, 'settings');
  await p.click('#light');
  assert.deepEqual(await colors(), ['rgb(227, 242, 255)', 'rgb(0, 0, 0)']);
  await go(p, 'home');
  assert.deepEqual(await p.run(() => ['.topbar', '.big-action.income', '.big-action.expense'].map((q) => getComputedStyle(document.querySelector(q)).color)),
    Array(3).fill('rgb(0, 0, 0)'), 'words on the top bar and the big buttons are black');
});
