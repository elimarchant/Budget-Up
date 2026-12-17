import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildTree } from '../app/public/js/aggregate.js';
import { fresh, user, add, list, cat, cats, maaser, setClock, tool, sql } from './helpers.mjs';

let u;
beforeEach(async () => { await fresh(); u = await user('dana'); });
const post = (path, body) => u.raw('POST', `/api/ledgers/${u.L}/${path}`, body);
const income = (amount, date = '2026-03-15') => post('transactions', { type: 'income', amount, date });

// Amounts typed in different ways (0.01, 1,234.56, "12,50", with spaces) are saved as the exact right number.
test('amounts are stored exactly', async () => {
  for (const [typed, agorot] of [['0.01', 1], ['1,234.56', 123456], [19.99, 1999], [' 50 ', 5000], ['12,50', 1250], ['1,234', 123400], ['1,234,567.8', 123456780]]) {
    const r = await income(typed);
    assert.equal(r.data.transaction?.amount, agorot, `typed ${typed}`);
  }
});

// Empty, negative, zero, far too large or meaningless amounts, and dates that don't exist, are refused.
test('nonsense amounts and dates are refused', async () => {
  for (const a of ['', 'abc', 0, -5, '0.001', '1234,567', '1,2,3', null, {}, '1e400', 1e12]) assert.equal((await income(a)).status, 400, `amount ${JSON.stringify(a)}`);
  for (const d of ['2026-02-30', '2026-13-01', '15/03/2026', '', null]) {
    assert.equal((await post('transactions', { type: 'income', amount: 1, date: d })).status, 400, `date ${d}`);
  }
});

// Typing 12,50 is never saved as 1,250.
test('a decimal comma (12,50) is not read as 1250', async () => {
  const r = await income('12,50');
  assert.ok(r.status === 400 || r.data.transaction.amount === 1250, `saved as ₪${r.data.transaction?.amount / 100}`);
});

// An entry's amount and date can be changed without losing its comment, and it can be deleted.
test('edit and delete an entry', async () => {
  const t = await add(u, { type: 'expense', amount: 10, category_id: (await cat(u, 'Rent')).id, comment: 'x' });
  await u.call('PATCH', `/api/transactions/${t.id}`, { amount: 20, date: '2026-02-01' });
  const [got] = await list(u);
  assert.deepEqual([got.amount, got.date, got.comment], [2000, '2026-02-01', 'x']);
  await u.call('DELETE', `/api/transactions/${t.id}`);
  assert.equal((await list(u)).length, 0);
});

// ---- categories
const treeTotal = async () => buildTree(await cats(u), await list(u)).reduce((s, c) => s + c.total, 0);

// Removing a category doesn't remove its past spending from the totals.
test('removed categories keep their past spending in the totals', async () => {
  await add(u, { type: 'expense', amount: 10, category_id: (await cat(u, 'Snacks')).id });
  await u.call('DELETE', `/api/categories/${(await cat(u, 'Food')).id}`);
  assert.equal(await treeTotal(), 1000);
});

// Moving a category under another keeps the spending of its already removed subcategories in the totals.
test('spending is not lost when a category with a removed subcategory is moved', async () => {
  const beauty = await cat(u, 'Beauty'), toiletries = await cat(u, 'Toiletries');
  await add(u, { type: 'expense', amount: 10, category_id: beauty.id });
  for (const c of [beauty, toiletries]) await u.call('DELETE', `/api/categories/${c.id}`);
  const r = await u.raw('PATCH', `/api/categories/${(await cat(u, 'Hygiene')).id}`, { parent_id: (await cat(u, 'Medical')).id });
  assert.equal(await treeTotal(), 1000, `move answered ${r.status}`);
});

// ---- defaults
// A default is added once a month, even if many people open the app at once, and doesn't come back if deleted.
test('defaults are added once a month, and a deleted one stays deleted', async () => {
  await u.call('POST', `/api/ledgers/${u.L}/defaults`, { type: 'income', amount: 100 });
  const [t] = await list(u);
  assert.equal(t.date, '2026-03-01');
  await u.call('DELETE', `/api/transactions/${t.id}`);
  assert.equal((await list(u)).length, 0);
  await setClock('2026-04-01T05:00:00Z');
  await tool('cron', {}); await tool('cron', {});
  await Promise.all(Array.from({ length: 5 }, () => list(u)));
  assert.deepEqual((await list(u)).map((x) => x.date), ['2026-04-01']);
});

// Changing a default's amount affects next month's entry but not the one already added.
test('editing a default changes future months only', async () => {
  const { defaults: [d] } = await u.call('POST', `/api/ledgers/${u.L}/defaults`, { type: 'income', amount: 100 });
  await u.call('PATCH', `/api/defaults/${d.id}`, { amount: 150 });
  await setClock('2026-04-10T05:00:00Z');
  assert.deepEqual((await list(u)).map((x) => x.amount), [15000, 10000]);
});

// A new month starts at midnight in Israel, not at midnight in another time zone.
test('the month changes at midnight in Israel', async () => {
  await u.call('POST', `/api/ledgers/${u.L}/defaults`, { type: 'income', amount: 100 });
  await setClock('2026-03-31T21:30:00Z'); // 00:30 on 1 April in Israel
  assert.equal((await list(u)).length, 2);
});

// ---- maaser
// Unpaid maaser from earlier months is added up, and giving more than needed is kept as credit.
test('maaser carries over, and extra giving is remembered', async () => {
  await income(1000, '2026-01-10'); await income(500, '2026-03-10');
  await post('maaser/gives', { amount: 30, date: '2026-02-01' });
  assert.equal((await maaser(u)).left, 12000);
  await post('maaser/gives', { amount: 200, date: '2026-03-01' });
  assert.equal((await maaser(u)).left, -8000);
});

// A new maaser % applies from this month only, unless you choose to apply it to past months too.
test('a new maaser % leaves past months alone unless asked', async () => {
  await income(1000, '2026-02-10'); await income(1000, '2026-03-10');
  await u.call('PATCH', `/api/ledgers/${u.L}/maaser`, { pct: 20 });
  assert.equal((await maaser(u)).left, 30000);
  await u.call('PATCH', `/api/ledgers/${u.L}/maaser`, { pct: 20, apply_past: true });
  assert.equal((await maaser(u)).left, 40000);
});

// New entries and maaser payments before 2026 are refused, but older entries can still be viewed and corrected.
test('dates before 2026 are refused, but an older entry can still be edited', async () => {
  for (const d of ['0026-03-10', '2025-12-31']) {
    assert.equal((await income(1000, d)).status, 400, d);
    assert.equal((await post('maaser/gives', { amount: 1, date: d })).status, 400, d);
  }
  assert.equal((await income(1000, '2026-01-01')).status, 200);
  const [t] = await list(u);
  await sql("UPDATE transactions SET date='2025-05-05'");
  assert.equal((await u.raw('PATCH', `/api/transactions/${t.id}`, { amount: 5, date: '2025-05-05' })).status, 200);
  assert.equal((await u.raw('PATCH', `/api/transactions/${t.id}`, { date: '2025-05-06' })).status, 400);
  assert.equal((await list(u, '2025-01-01', '2025-12-31')).length, 1); // looking at older years still works
});
