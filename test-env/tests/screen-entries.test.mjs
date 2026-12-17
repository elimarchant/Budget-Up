// Adding, finding, changing and deleting entries, and the windows they open in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { user, add, cat, list, sql } from './helpers.mjs';
import { screenTests, open, go, tiles, sheets, pressX, addEntry, toastSays, error } from './ui.mjs';

screenTests();
const spend = async (u, amount, name, comment = '', date = '2026-03-15') => add(u, { type: 'expense', amount, category_id: (await cat(u, name)).id, comment, date });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Adding income and an expense on screen shows the right list and totals, saves the same numbers, and survives a reload.
test('add income and an expense: the list, the totals and the database all agree', async () => {
  const p = await open('dana');
  await p.see('Nothing yet this month');
  await addEntry(p, 'income', { amount: '1,000.50', comment: 'salary' });
  await toastSays(p, 'Income added');
  await addEntry(p, 'expense', { amount: '200.25', category: 'Snacks', comment: 'במבה for שבת' });
  await toastSays(p, 'Expense added');
  await p.settled();
  assert.deepEqual(await tiles(p), ['₪1,000.50', '₪200.25', '₪800.25']);
  const row = await p.text('.tx.expense');
  for (const part of ['Food › Snacks', 'במבה for שבת', 'dana', '₪200.25']) assert.ok(row.includes(part), `${part} in ${row}`);
  const saved = await list(p.api);
  assert.deepEqual(saved.map((t) => [t.type, t.amount, t.date]).sort(), [['expense', 20025, '2026-03-15'], ['income', 100050, '2026-03-15']]);
  await p.reload();
  assert.deepEqual(await tiles(p), ['₪1,000.50', '₪200.25', '₪800.25']);
});

// When spending is more than income, the balance is shown as a minus amount in red.
test('spending more than you earn shows a negative balance in red', async () => {
  const p = await open('dana');
  await addEntry(p, 'expense', { amount: 50, category: 'Rent' });
  await p.until(() => document.querySelectorAll('.tile .amt')[2]?.textContent === '-₪50', 'balance -₪50');
  assert.equal(await p.count('.tile .amt.neg'), 1);
});

// Saving without a category or with a bad amount shows a message, keeps the window open and saves nothing.
test('an expense without a category, and bad amounts, are stopped with the window still open', async () => {
  const p = await open('dana');
  await addEntry(p, 'expense', { amount: 50 });
  assert.match(await error(p), /pick a category/i);
  await p.click('.sheet .chip >> Rent');
  for (const [amount, message] of [['', /amount/i], ['abc', /valid amount/i], ['0', /more than zero/i], ['-5', /more than zero/i]]) {
    await p.fill('.sheet [name=amount]', amount);
    await p.click('.sheet [type=submit]');
    await p.settled();
    assert.match(await error(p), message, amount);
  }
  assert.equal(await sheets(p), 1);
  assert.equal((await list(p.api)).length, 0);
});

// Picking a date before 2026 on screen shows a message saying it must be 2026 or later.
test('a date before 2026 is refused with a clear message', async () => {
  const p = await open('dana');
  await addEntry(p, 'income', { amount: 5, date: '2025-12-31' });
  await p.settled();
  assert.match(await error(p), /2026 or later/);
});

// After visiting every page several times, each window opens once and closes with a single click on X.
test('X closes every kind of window in one click, after lots of moving around', async () => {
  const u = await user('dana');
  await spend(u, 24, 'Clothes');
  const p = await open(u);
  for (let i = 0; i < 4; i++) for (const page of ['history', 'home', 'view', 'maaser', 'settings']) await go(p, page);
  const check = async (what, opener) => {
    await p.click(opener);
    await p.find('.sheet');
    assert.equal(await sheets(p), 1, `${what} opens one window`);
    await pressX(p);
    assert.equal(await sheets(p), 0, what);
  };
  await go(p, 'home');
  await check('edit from Home', '.tx');
  await check('add income', '[data-act="add-income"]');
  await check('add expense', '[data-act="add-expense"]');
  await check('switch budget', '#who');
  await go(p, 'history');
  await check('edit from Edit entries', '.tx');
  await go(p, 'view');
  await check('category entries', '.cat-main >> Clothes');
  await check('choose categories', '[data-act=pick]');
  await go(p, 'maaser');
  await check('give maaser', '[data-act=give]');
});

// Pressing Escape or clicking outside a window closes it without saving what was typed.
test('a window also closes with Escape and by clicking outside it, and nothing is saved', async () => {
  const p = await open('dana');
  await p.click('[data-act="add-income"]');
  await p.fill('.sheet [name=amount]', 99);
  await p.key('Escape');
  assert.equal(await sheets(p), 0);
  await p.click('[data-act="add-income"]');
  await p.find('.sheet');
  await p.run(() => document.elementFromPoint(5, 5).click());
  assert.equal(await sheets(p), 0);
  assert.equal((await list(p.api)).length, 0);
});

// A double click never opens two windows, and double-clicking Save never adds the entry twice.
test('double-clicking an entry opens one window, and double-clicking Save adds one entry', async () => {
  const p = await open('dana');
  await p.click('[data-act="add-income"]');
  await p.fill('.sheet [name=amount]', 70);
  await p.click('.sheet [type=submit]', { times: 2 });
  await p.find('.tx');
  await p.settled();
  assert.equal((await list(p.api)).length, 1);
  await p.gone('Income added').catch(() => {});
  await p.until(() => !document.querySelector('.sheet'), 'the window to close');
  await p.click('.tx', { times: 2 });
  await sleep(200);
  assert.ok(await sheets(p) <= 1);
});

// The edit window opens with the saved details, and changing the amount, comment, date and category saves all of them.
test('edit an entry: the window shows what was saved, and every field can change', async () => {
  const u = await user('dana');
  await spend(u, 24.5, 'Clothes', 'shoes', '2026-03-10');
  const p = await open(u);
  await p.click('.tx');
  assert.equal(await p.value('.sheet [name=amount]'), '24.5');
  assert.equal(await p.value('.sheet [name=comment]'), 'shoes');
  assert.equal(await p.value('.sheet [name=date]'), '2026-03-10');
  assert.equal(await p.run(() => document.querySelector('.sheet input[name=category]:checked').closest('label').innerText.trim()), 'Clothes');
  await p.fill('.sheet [name=amount]', 30);
  await p.fill('.sheet [name=comment]', 'boots');
  await p.fill('.sheet [name=date]', '2026-03-11');
  await p.click('.sheet .chip >> Household');
  await p.click('.sheet [type=submit]');
  await toastSays(p, 'Saved');
  const [t] = await list(u);
  assert.deepEqual([t.amount, t.comment, t.date, t.category_id], [3000, 'boots', '2026-03-11', (await cat(u, 'Household')).id]);
  await p.until(() => document.querySelector('.tx')?.innerText.includes('boots'), 'the list to show the change');
});

// Deleting asks "are you sure": Cancel keeps the entry, and Delete removes it and sets the totals back.
test('delete asks first: Cancel keeps the entry, Delete removes it and updates the totals', async () => {
  const u = await user('dana');
  await add(u, { type: 'income', amount: 100 });
  const p = await open(u);
  await p.click('.tx');
  await p.click('.sheet [data-del]');
  await p.click('.sheet [data-no]');
  assert.equal((await list(u)).length, 1);
  await p.click('.sheet [data-del]');
  await p.click('.sheet [data-yes]');
  await toastSays(p, 'Deleted');
  await p.settled();
  assert.deepEqual(await tiles(p), ['₪0', '₪0', '₪0']);
  assert.equal(await sheets(p), 0);
});

// On Edit entries, changing month, searching in English or Hebrew, and the income/expense filters show the right entries.
test('Edit entries: months, search and filters show the right entries', async () => {
  const u = await user('dana');
  await spend(u, 11, 'Rent', 'march rent');
  await spend(u, 22, 'Snacks', 'קפה');
  await add(u, { type: 'income', amount: 333, comment: 'pay' });
  await spend(u, 44, 'Bills', 'feb bill', '2026-02-10');
  const p = await open(u);
  await go(p, 'history');
  assert.equal(await p.count('.tx'), 3);
  for (const [q, n, has] of [['rent', 1, 'march rent'], ['קפה', 1, '₪22'], ['food', 1, 'Snacks'], ['333', 1, 'pay'], ['zzz', 0, '']]) {
    await p.fill('#h-q', q);
    assert.equal(await p.count('.tx'), n, q);
    if (n) assert.ok((await p.text('.tx')).includes(has), q);
  }
  await p.see('No entries found for March 2026');
  await p.fill('#h-q', '');
  await p.click('[data-act=htype][data-v=income]');
  assert.equal(await p.count('.tx'), 1);
  await p.click('[data-act=htype][data-v=expense]');
  assert.equal(await p.count('.tx'), 2);
  await p.click('[data-act=htype][data-v=all]');
  await p.click('[data-act=h-prev]');
  await p.see('feb bill');
  assert.equal(await p.count('.tx'), 1);
  await p.fill('#h-input', '2026-03');
  await p.see('march rent');
});

// Changing an entry's date to January removes it from March and shows it in January.
test('changing the date to another month moves the entry there', async () => {
  const u = await user('dana');
  await add(u, { type: 'income', amount: 100, comment: 'moving' });
  const p = await open(u);
  await go(p, 'history');
  await p.click('.tx');
  await p.fill('.sheet [name=date]', '2026-01-20');
  await p.click('.sheet [type=submit]');
  await p.see('No entries found for March 2026');
  await p.click('[data-act=h-prev]');
  await p.click('[data-act=h-prev]');
  await p.see('moving');
});

// Home lists only this month's 8 newest entries, while its totals include all of this month and nothing else.
test('Home shows this month only, newest first, at most 8', async () => {
  const u = await user('dana');
  for (let d = 1; d <= 10; d++) await add(u, { type: 'income', amount: d, comment: `day ${d}.`, date: `2026-03-${String(d).padStart(2, '0')}` });
  await add(u, { type: 'income', amount: 999, comment: 'february', date: '2026-02-28' });
  const p = await open(u);
  assert.equal(await p.count('.tx'), 8);
  assert.ok((await p.text('.tx')).includes('day 10.'));
  assert.deepEqual(await tiles(p), ['₪55', '₪0', '₪55']);
  await p.gone('february');
});

// HTML code typed as a name or comment is shown as ordinary text and never runs.
test('text with HTML in it is shown as plain text', async () => {
  const u = await user('dana', { display_name: '<b>Dana</b>' });
  await add(u, { type: 'income', amount: 1, comment: '<img src=x onerror="window.hacked=1">' });
  const p = await open(u);
  await p.see('<img src=x');
  assert.equal(await p.text('#hey'), 'Hey <b>Dana</b>');
  assert.equal(await p.run(() => window.hacked || 0), 0);
});

// An entry dated 2025 can still be found, opened and corrected.
test('an older entry from before 2026 can still be opened and corrected', async () => {
  const u = await user('dana');
  await add(u, { type: 'income', amount: 10, comment: 'old one' });
  await sql("UPDATE transactions SET date='2025-12-20'");
  const p = await open(u);
  await go(p, 'history');
  for (let i = 0; i < 3; i++) await p.click('[data-act=h-prev]');
  await p.click('.tx >> old one');
  await p.fill('.sheet [name=amount]', 15);
  await p.click('.sheet [type=submit]');
  await toastSays(p, 'Saved');
  assert.equal((await list(u))[0].amount, 1500);
});

// When an answer arrives late, it doesn't replace the month or page the person has since moved to.
test('slow internet: a page or month you already left never appears over the new one', async () => {
  const u = await user('dana');
  await add(u, { type: 'income', amount: 1, comment: 'in january', date: '2026-01-10' });
  await add(u, { type: 'income', amount: 2, comment: 'in february', date: '2026-02-10' });
  const p = await open(u);
  await go(p, 'history');
  await p.network('from=2026-01', { delay: 900 });
  await p.click('[data-act=h-prev]');
  await p.see('in february');
  await p.click('[data-act=h-prev]');
  await p.click('[data-act=h-next]');
  await sleep(1300);
  assert.match(await p.text('.month-label'), /February/);
  assert.ok((await p.text('.tx')).includes('in february'));
  await p.network('/maaser', { delay: 900 });
  await p.run(() => { location.hash = '#/maaser'; });
  await sleep(100);
  await p.run(() => { location.hash = '#/settings'; });
  await sleep(1300);
  assert.equal(await p.text('#main h1'), 'Settings');
});

// If the internet drops while saving, the typed amount stays, and trying again saves it exactly once.
test('losing the internet while saving keeps what you typed, and saving again works once', async () => {
  const p = await open('dana');
  await p.network('/transactions', { offline: true });
  await addEntry(p, 'income', { amount: 77 });
  assert.match(await error(p), /offline/i);
  assert.equal(await p.value('.sheet [name=amount]'), '77');
  await p.network('/nothing');
  await p.click('.sheet [type=submit]');
  await toastSays(p, 'Income added');
  assert.equal((await list(p.api)).length, 1);
});

// On six screen widths, large amounts fit inside the Income / Spent / Balance boxes and small ones stay full size.
test('big amounts are never cut off in the boxes, and normal ones keep their size', async () => {
  const u = await user('dana');
  await add(u, { type: 'income', amount: 109999.55 });
  await spend(u, 5, 'Rent');
  const p = await open(u);
  for (const width of [320, 360, 375, 390, 412, 1200]) {
    await p.size(width, 800);
    await p.reload();
    const boxes = await p.run(() => [...document.querySelectorAll('.tile .amt')]
      .map((a) => ({ text: a.textContent, fits: a.scrollWidth <= a.clientWidth, size: parseFloat(getComputedStyle(a).fontSize) })));
    for (const b of boxes) assert.ok(b.fits, `${b.text} at ${width}px`);
    assert.ok(boxes[1].size > 17, 'a small number does not shrink');
  }
});

// On a narrow phone, no page scrolls sideways, even with huge amounts and very long comments.
test('no page is wider than the phone screen', async () => {
  const u = await user('dana');
  await add(u, { type: 'income', amount: 99999999.99, comment: 'a very long comment without end '.repeat(6).trim() });
  await spend(u, 12345678.9, 'Transportation', 'ארוך מאוד '.repeat(15).trim());
  const p = await open(u, { width: 360, height: 740 });
  for (const hash of ['#/', '#/view', '#/history', '#/maaser', '#/settings', '#/settings/categories', '#/settings/defaults',
    '#/settings/sharing', '#/settings/maaser', '#/settings/account', '#/settings/help']) {
    await p.run((h) => { location.hash = h; }, hash);
    await p.until(() => document.querySelector('#main')?.innerText.trim() && !document.querySelector('.spinner'), hash);
    assert.ok(await p.run(() => document.documentElement.scrollWidth <= innerWidth), `${hash} fits`);
  }
});

// Entries on the 1st and the last day of a month appear on Home, View and Edit entries.
test('entries on the first and last day of the month show on every page', async () => {
  const u = await user('dana');
  for (const [m, last] of [['03', '31'], ['02', '28']]) {
    await add(u, { type: 'income', amount: 1, comment: `first ${m}`, date: `2026-${m}-01` });
    await add(u, { type: 'income', amount: 2, comment: `last ${m}`, date: `2026-${m}-${last}` });
  }
  const p = await open(u);
  assert.deepEqual(await tiles(p), ['₪3', '₪0', '₪3']);
  await go(p, 'view');
  assert.deepEqual(await tiles(p), ['₪3', '₪0', '₪3']);
  await go(p, 'history');
  assert.equal(await p.count('.tx'), 2);
  await p.click('[data-act=h-prev]');
  await p.see('last 02');
  await p.see('first 02');
});
