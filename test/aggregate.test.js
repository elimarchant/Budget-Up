import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, buildTree, computeMaaser, maaserPctFor, fmtAmount, monthSpan, isSummaryDay } from '../public/js/aggregate.js';

// Moving forward or back by months gives the right month and year when it passes December or January.
test('addMonths crosses year boundaries', () => {
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(addMonths('2026-11', 2), '2027-01');
  assert.equal(addMonths('2026-11', -11), '2025-12');
  assert.equal(monthSpan('2025-12', '2026-11'), 12);
});

// The monthly email day is right, including day 31 in shorter months and in February.
test('isSummaryDay: chosen day, clamped to the last day of short months', () => {
  assert.ok(isSummaryDay(1, '2026-03-01'));
  assert.ok(!isSummaryDay(1, '2026-03-02'));
  assert.ok(isSummaryDay(31, '2026-03-31'));
  assert.ok(isSummaryDay(31, '2026-04-30'));   // April has 30 days
  assert.ok(!isSummaryDay(31, '2026-04-29'));
  assert.ok(isSummaryDay(31, '2026-02-28'));   // non-leap February
  assert.ok(isSummaryDay(30, '2028-02-29'));   // leap February
  assert.ok(!isSummaryDay(30, '2028-03-29'));
});

// Amounts are written with commas, and with two decimals only when needed.
test('fmtAmount', () => {
  assert.equal(fmtAmount(123456), '1,234.56');
  assert.equal(fmtAmount(500000), '5,000');
  assert.equal(fmtAmount(-250), '-2.50');
});

const cats = [
  { id: 'food', name: 'Food', parent_id: null, sort: 1 },
  { id: 'shop', name: 'Shopping', parent_id: 'food', sort: 1 },
  { id: 'snk', name: 'Snacks', parent_id: 'food', sort: 2 },
  { id: 'rent', name: 'Rent', parent_id: null, sort: 0 },
];

// Spending in subcategories is added to the total of their main category.
test('buildTree groups subcategories under their main category', () => {
  const tx = [
    { type: 'expense', category_id: 'shop', amount: 80000 },
    { type: 'expense', category_id: 'snk', amount: 20000 },
    { type: 'expense', category_id: 'rent', amount: 400000 },
  ];
  const tree = buildTree(cats, tx);
  assert.deepEqual(tree.map((t) => [t.name, t.total]), [['Rent', 400000], ['Food', 100000]]);
  assert.deepEqual(tree[1].children.map((c) => [c.name, c.total]), [['Shopping', 80000], ['Snacks', 20000]]);
});

// Spending put directly on a main category that has subcategories appears as "General".
test('spending booked directly on a group shows as General', () => {
  const tx = [{ type: 'expense', category_id: 'food', amount: 5000 }, { type: 'expense', category_id: 'shop', amount: 1000 }];
  const food = buildTree(cats, tx).find((t) => t.id === 'food');
  assert.equal(food.total, 6000);
  assert.equal(food.children[0].general, true);
});

// A removed category is listed only if something was spent in it.
test('archived categories only appear when they still have spending', () => {
  const c = [...cats, { id: 'old', name: 'Old', parent_id: null, sort: 9, archived: 1 }];
  assert.ok(!buildTree(c, []).some((t) => t.id === 'old'));
  assert.ok(buildTree(c, [{ type: 'expense', category_id: 'old', amount: 1 }]).some((t) => t.id === 'old'));
});

// Maaser is 10% of all income since the budget started.
test('maaser: 10% of income, only counting months since the ledger started', () => {
  const m = computeMaaser({
    incomes: [{ date: '2026-10-05', amount: 1000000 }, { date: '2026-11-05', amount: 1000000 }],
    gives: [], today: '2026-11-07', ledgerMonth: '2026-10',
  });
  assert.equal(m.months, 2);
  assert.equal(m.owed, 200000);
  assert.equal(m.left, 200000);
});

// Giving lowers the maaser that is left, and giving more than needed makes it negative (credit).
test('maaser: giving reduces what is left, and extra goes negative', () => {
  const base = { incomes: [{ date: '2026-11-01', amount: 1000000 }], today: '2026-11-07', ledgerMonth: '2026-11' };
  assert.equal(computeMaaser({ ...base, gives: [{ date: '2026-11-02', amount: 60000 }] }).left, 40000);
  assert.equal(computeMaaser({ ...base, gives: [{ date: '2026-11-02', amount: 150000 }] }).left, -50000);
});

// Maaser left unpaid, or given as extra, is still remembered after more than a year.
test('maaser: unpaid maaser never expires, and old extra giving is remembered', () => {
  const base = { incomes: [{ date: '2024-01-10', amount: 1000000 }, { date: '2026-11-01', amount: 1000000 }], today: '2026-11-07', ledgerMonth: '2024-01' };
  const debt = computeMaaser({ ...base, gives: [] });
  assert.equal(debt.months, 35);
  assert.equal(debt.left, 200000); // 2024 debt still counts
  assert.equal(debt.rows.length, 12); // breakdown shows only the last 12 months
  assert.equal(debt.rows[0].month, '2026-11');
  assert.equal(debt.rows[11].month, '2025-12');
  assert.ok(debt.hasEarlier);
  assert.equal(debt.earlier, 100000); // carried in from before Dec 2025
  assert.equal(debt.rows[0].balance, 200000);

  const credit = computeMaaser({ ...base, gives: [{ date: '2024-02-01', amount: 300000 }] });
  assert.equal(credit.earlier, -200000);
  assert.equal(credit.left, -100000);
});

// A budget newer than a year lists only the months since it started.
test('maaser: breakdown covers only the months in use when under a year', () => {
  const m = computeMaaser({ incomes: [{ date: '2026-11-05', amount: 500000 }], gives: [], today: '2026-12-02', ledgerMonth: '2026-11' });
  assert.deepEqual(m.rows.map((r) => r.month), ['2026-12', '2026-11']);
  assert.ok(!m.hasEarlier);
  assert.equal(m.earlier, 0);
});

// Each month uses the maaser % that applied at that time.
test('maaser: the percentage can change over time', () => {
  const rates = [{ from_month: '2026-12', pct: 20 }];
  assert.equal(maaserPctFor([], '2026-12'), 10);
  assert.equal(maaserPctFor(rates, '2026-11'), 10);
  assert.equal(maaserPctFor(rates, '2027-03'), 20);
  assert.equal(maaserPctFor([{ from_month: '0000-01', pct: 5 }, ...rates], '2020-01'), 5);
  const m = computeMaaser({
    incomes: [{ date: '2026-11-05', amount: 1000000 }, { date: '2026-12-05', amount: 1000000 }],
    gives: [], today: '2026-12-10', ledgerMonth: '2026-11', rates,
  });
  assert.equal(m.pct, 20);
  assert.equal(m.owed, 100000 + 200000);
  assert.deepEqual(m.rows.map((r) => r.pct), [20, 10]);
});

// Income dated in a future month doesn't count toward maaser yet.
test('maaser: entries dated in a future month are not counted yet', () => {
  const m = computeMaaser({ incomes: [{ date: '2027-01-01', amount: 1000000 }], gives: [], today: '2026-12-10', ledgerMonth: '2026-12' });
  assert.equal(m.left, 0);
});
