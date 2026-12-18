// Pure logic shared by the browser app and the Worker (monthly email). No DOM, no I/O.
// All money values are integer agorot.

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

export const GENERAL = '__general__'; // pseudo-subcategory: spending booked directly on a group

/** 'YYYY-MM' + n months -> 'YYYY-MM' */
export function addMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
}

export function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

/** Number of months between two 'YYYY-MM' (inclusive count). */
export function monthSpan(from, to) {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm) + 1;
}

/**
 * Build the category tree with totals.
 * categories: [{id,name,parent_id,sort,archived}]
 * transactions: expense transactions [{category_id, amount}]
 * Archived categories only show up if they still have spending.
 * Returns [{id,name,total,count,children:[{id,name,total,count,general?}]}] ordered by sort.
 */
export function buildTree(categories, transactions) {
  const totals = new Map();
  for (const t of transactions) {
    if (t.type && t.type !== 'expense') continue;
    const cur = totals.get(t.category_id) || { total: 0, count: 0 };
    cur.total += t.amount;
    cur.count += 1;
    totals.set(t.category_id, cur);
  }
  const byParent = new Map();
  for (const c of categories) {
    const key = c.parent_id || '';
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(c);
  }
  const sortFn = (a, b) => a.sort - b.sort || a.name.localeCompare(b.name);
  const own = (id) => totals.get(id) || { total: 0, count: 0 };
  const tree = [];
  for (const top of (byParent.get('') || []).sort(sortFn)) {
    const kids = (byParent.get(top.id) || []).sort(sortFn);
    const children = [];
    for (const k of kids) {
      const o = own(k.id);
      if (k.archived && !o.count) continue;
      children.push({ id: k.id, name: k.name, total: o.total, count: o.count, archived: !!k.archived });
    }
    const direct = own(top.id);
    if (children.length && direct.count) {
      children.unshift({ id: top.id, name: 'General', total: direct.total, count: direct.count, general: true });
    }
    const total = direct.total + children.filter((c) => !c.general).reduce((s, c) => s + c.total, 0);
    const count = direct.count + children.filter((c) => !c.general).reduce((s, c) => s + c.count, 0);
    if (top.archived && !count) continue;
    tree.push({ id: top.id, name: top.name, total, count, children, archived: !!top.archived });
  }
  return tree;
}

export function sumBy(transactions, type) {
  return transactions.filter((t) => t.type === type).reduce((s, t) => s + t.amount, 0);
}

export const DEFAULT_MAASER_PCT = 10;

/** The maaser % for `month`: the latest rate starting on or before it (rates: [{from_month, pct}]). */
export function maaserPctFor(rates, month) {
  let pct = DEFAULT_MAASER_PCT, from = '';
  for (const r of rates || []) if (r.from_month <= month && r.from_month >= from) { pct = r.pct; from = r.from_month; }
  return pct;
}

/**
 * Maaser (charity): a running balance since the budget started.
 *
 *  - Each month owes its income × that month's % (the % can change over time, see maaser_rates).
 *  - left = everything owed - everything given. It never expires: unpaid maaser carries forward
 *    forever, and giving extra is remembered as credit (left goes negative).
 *  - `rows` is the month-by-month breakdown for the last 12 months (or since the start, if newer),
 *    newest first. `earlier` is the balance carried in from before those months.
 *  - Entries dated after the current month are not counted yet.
 *
 * incomes / gives: [{date:'YYYY-MM-DD', amount}]. today: 'YYYY-MM-DD'.
 * ledgerMonth: 'YYYY-MM' the ledger was created. rates: [{from_month, pct}] (none = 10%).
 */
export function computeMaaser({ incomes, gives, today, ledgerMonth, rates = [] }) {
  const current = today.slice(0, 7);
  let start = ledgerMonth && ledgerMonth < current ? ledgerMonth : current;
  for (const x of [...incomes, ...gives]) if (x.date.slice(0, 7) < start) start = x.date.slice(0, 7);

  const byMonth = (list) => {
    const m = new Map();
    for (const x of list) { const k = x.date.slice(0, 7); if (k <= current) m.set(k, (m.get(k) || 0) + x.amount); }
    return m;
  };
  const inc = byMonth(incomes), giv = byMonth(gives);

  const months = monthSpan(start, current);
  const all = [];
  let balance = 0, totalIncome = 0, owed = 0, given = 0;
  for (let i = 0; i < months; i++) {
    const month = addMonths(start, i);
    const income = inc.get(month) || 0, g = giv.get(month) || 0, pct = maaserPctFor(rates, month);
    const o = Math.round(income * pct / 100);
    balance += o - g; totalIncome += income; owed += o; given += g;
    all.push({ month, income, pct, owed: o, given: g, balance });
  }
  const shown = all.slice(-12);
  const earlier = all.length > shown.length ? all[all.length - shown.length - 1].balance : 0;
  return {
    start, end: current, months, pct: maaserPctFor(rates, current),
    totalIncome, owed, given, left: balance,
    rows: shown.reverse(), earlier, hasEarlier: all.length > shown.length,
    mixedPct: new Set(all.map((r) => r.pct)).size > 1,
  };
}

/**
 * Should the monthly email go out today? `emailDay` (1-31) is the user's chosen day; in months with
 * fewer days it is sent on the month's last day. `today` is 'YYYY-MM-DD'.
 */
export function isSummaryDay(emailDay, today) {
  const [y, m, d] = today.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d === Math.min(emailDay, last);
}

/** Format agorot -> '1,234.50' (drops .00). */
export function fmtAmount(agorot) {
  const neg = agorot < 0;
  const abs = Math.abs(agorot);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const w = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${w}${frac ? '.' + String(frac).padStart(2, '0') : ''}`;
}
