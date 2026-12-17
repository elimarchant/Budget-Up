// The sums: maaser, category totals and formatting, checked against hand-worked answers and against
// a separate, deliberately simple calculation on lots of made-up data.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildTree, fmtAmount, sumBy, addMonths, monthLabel } from '../app/public/js/aggregate.js';
import { fresh, user, add, list, cats, maaser, setClock, tool, sql, PW } from './helpers.mjs';

let u;
beforeEach(async () => { await fresh(); u = await user('dana'); });
const income = (amount, date = '2026-03-15') => add(u, { type: 'income', amount, date });
const give = (amount, date = '2026-03-15') => u.call('POST', `/api/ledgers/${u.L}/maaser/gives`, { amount, date });
const setPct = (pct, apply_past = false) => u.call('PATCH', `/api/ledgers/${u.L}/maaser`, { pct, apply_past });
/** Jump ahead and log in again (a login lasts a year). */
const jumpTo = async (at) => { await setClock(at); await u.call('POST', '/api/login', { username: 'dana', password: PW }); };
/** The same "random" numbers every run. */
const random = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

// The maaser owed on 1,234.50 of income is right for 16 different percentages between 1% and 100%.
test('maaser for every % from 1 to 100', async () => {
  await income(1234.5);
  for (const pct of [1, 2, 3, 5, 7, 10, 12, 15, 20, 25, 33, 50, 66, 75, 99, 100]) {
    await setPct(pct);
    const m = await maaser(u);
    assert.deepEqual([m.pct, m.left], [pct, Math.round(123450 * pct / 100)], `${pct}%`);
  }
});

// Expenses don't affect maaser, and editing or deleting income updates what is owed.
test('maaser ignores expenses, and follows income that is edited or deleted', async () => {
  const t = await income(1000);
  await add(u, { type: 'expense', amount: 900, category_id: (await cats(u))[0].id });
  assert.equal((await maaser(u)).left, 10000);
  await u.call('PATCH', `/api/transactions/${t.id}`, { amount: 500 });
  assert.equal((await maaser(u)).left, 5000);
  await u.call('DELETE', `/api/transactions/${t.id}`);
  assert.equal((await maaser(u)).left, 0);
});

// Changing the % over three months keeps each month's own %, and the unpaid balance is still there over a year later.
test('maaser: each month keeps its own %, and unpaid amounts carry over the new year', async () => {
  await income(1000, '2026-03-01');
  await setClock('2026-04-10T10:00:00Z');
  await setPct(20);
  await income(1000, '2026-04-01');
  await setClock('2026-05-10T10:00:00Z');
  await setPct(5);
  await income(1000, '2026-05-01');
  let m = await maaser(u);
  assert.deepEqual(m.rows.map((r) => [r.month, r.pct, r.owed, r.balance]), [['2026-05', 5, 5000, 35000], ['2026-04', 20, 20000, 30000], ['2026-03', 10, 10000, 10000]]);
  await jumpTo('2027-06-10T10:00:00Z');
  m = await maaser(u);
  assert.equal(m.left, 35000);
  assert.equal(m.rows.length, 12);
  assert.ok(m.hasEarlier);
  assert.equal(m.earlier + m.rows.reduce((s, r) => s + r.owed - r.given, 0), m.left);
});

// If the % is changed twice in the same month, only the last one counts.
test('changing the % twice in one month uses the last one', async () => {
  await income(1000);
  await setPct(20);
  await setPct(30);
  assert.equal((await maaser(u)).left, 30000);
});

// A % that is zero, negative, over 100, not whole or not a number is refused, and the amount owed stays the same.
test('a bad % is refused and changes nothing', async () => {
  await income(1000);
  for (const pct of [0, -1, 101, 10.5, 'ten', null]) assert.equal((await u.raw('PATCH', `/api/ledgers/${u.L}/maaser`, { pct })).status, 400, String(pct));
  assert.equal((await maaser(u)).left, 10000);
});

// Income added while maaser is turned off is still counted when it is turned back on.
test('turning maaser off and on again keeps counting in between', async () => {
  await u.call('PATCH', `/api/ledgers/${u.L}/maaser`, { enabled: false });
  await income(1000);
  await u.call('PATCH', `/api/ledgers/${u.L}/maaser`, { enabled: true });
  assert.equal((await maaser(u)).left, 10000);
});

// The app's maaser total equals a separately written sum over 20 months of random income, payments and % changes.
test('maaser matches a separate simple calculation on 300 made-up entries', async () => {
  const r = random(42), rates = [], incomes = [], gives = [];
  const id = u.L, months = Array.from({ length: 20 }, (_, i) => addMonths('2026-01', i));
  for (let i = 0; i < 300; i++) {
    const x = { amount: Math.floor(r() * 500000) + 1, date: `${months[Math.floor(r() * 20)]}-${String(1 + Math.floor(r() * 28)).padStart(2, '0')}` };
    (r() < 0.8 ? incomes : gives).push(x);
  }
  for (const m of [3, 8, 14]) rates.push({ from: months[m], pct: 1 + Math.floor(r() * 40) });
  const rows = (l) => l.map((x, i) => `('x${i}','${id}',${x.amount},'${x.date}','2026-01-01T00:00:00Z')`).join(',');
  for (let i = 0; i < incomes.length; i += 50) {
    await sql(`INSERT INTO transactions (id,ledger_id,type,amount,date,created_at) VALUES ${incomes.slice(i, i + 50).map((x, k) => `('t${i + k}','${id}','income',${x.amount},'${x.date}','2026-01-01T00:00:00Z')`).join(',')}`);
  }
  await sql(`INSERT INTO maaser_gives (id,ledger_id,amount,date,created_at) VALUES ${rows(gives)}`);
  for (const x of rates) await sql(`INSERT INTO maaser_rates (ledger_id,from_month,pct) VALUES ('${id}','${x.from}',${x.pct})`);
  await jumpTo('2027-08-15T10:00:00Z');
  let expected = 0;
  for (const month of months) {
    const pct = [...rates].reverse().find((x) => x.from <= month)?.pct ?? 10;
    let total = 0;
    for (const x of incomes) if (x.date.startsWith(month)) total += x.amount;
    expected += Math.round(total * pct / 100);
    for (const x of gives) if (x.date.startsWith(month)) expected -= x.amount;
  }
  assert.equal((await maaser(u)).left, expected);
});

// With 200 random expenses, every category total, the overall total and the summary email show exactly the same amounts.
test('200 made-up expenses: category totals, the overall total and the email all agree', async () => {
  const r = random(7), all = await cats(u);
  const pickable = all.filter((c) => !all.some((k) => k.parent_id === c.id));
  const expected = new Map();
  for (let i = 0; i < 200; i += 20) {
    await Promise.all(Array.from({ length: 20 }, () => {
      const c = pickable[Math.floor(r() * pickable.length)], agorot = Math.floor(r() * 90000) + 1;
      expected.set(c.name, (expected.get(c.name) || 0) + agorot);
      return add(u, { type: 'expense', amount: agorot / 100, category_id: c.id });
    }));
  }
  const tx = await list(u), tree = buildTree(all, tx), total = [...expected.values()].reduce((a, b) => a + b, 0);
  assert.equal(tx.length, 200);
  assert.equal(sumBy(tx, 'expense'), total);
  assert.equal(tree.reduce((s, c) => s + c.total, 0), total);
  for (const [name, sum] of expected) {
    const node = tree.flatMap((c) => [c, ...c.children]).find((c) => c.name === name);
    assert.equal(node.total, sum, name);
  }
  await u.call('POST', '/api/me/test-summary');
  const { text } = (await tool('outbox'))[0];
  assert.ok(text.includes(`Expenses: ₪${fmtAmount(total)}`));
  for (const [name, sum] of expected) assert.ok(text.includes(`${name}: ₪${fmtAmount(sum)}`), name);
});

// Amounts such as 0.01, 19.99 and 1,234,567.89 are stored and shown exactly, and saving again doesn't change them.
test('amounts are written and read back exactly', async () => {
  for (const [typed, shown] of [['0.01', '0.01'], ['0.1', '0.10'], ['19.99', '19.99'], ['1000', '1,000'], ['1,234,567.89', '1,234,567.89'], ['0.29', '0.29'], ['4.35', '4.35']]) {
    const t = await income(typed);
    assert.equal(fmtAmount(t.amount), shown);
    const again = await u.call('PATCH', `/api/transactions/${t.id}`, { amount: String(t.amount / 100) });
    assert.equal(again.transaction.amount, t.amount, 'opening and saving changes nothing');
  }
});

// Entries on the 1st and last day of each month are found in that month, including 29 February in a leap year.
test('entries on the first and last day of every month land in that month', async () => {
  for (let m = 1; m <= 12; m++) {
    const month = `2028-${String(m).padStart(2, '0')}`; // a leap year
    const last = new Date(Date.UTC(2028, m, 0)).getUTCDate();
    await income(1, `${month}-01`);
    await income(1, `${month}-${last}`);
    assert.equal((await list(u, `${month}-01`, `${month}-${last}`)).length, 2, monthLabel(month));
  }
  assert.equal((await u.raw('POST', `/api/ledgers/${u.L}/transactions`, { type: 'income', amount: 1, date: '2027-02-29' })).status, 400);
});

// The list of entries is sorted by date with the newest at the top.
test('entries come back newest first', async () => {
  for (const d of ['2026-03-02', '2026-03-20', '2026-03-11']) await income(1, d);
  assert.deepEqual((await list(u)).map((t) => t.date), ['2026-03-20', '2026-03-11', '2026-03-02']);
});
