// Wipes the playground and fills it with fake users. Needs `npm start` running.
import { Client } from './client.mjs';

const BASE = 'http://127.0.0.1:8788';
export const PASSWORD = 'test-password-1'; // every fake user has this password

const tool = async (name, body) => {
  const r = await fetch(`${BASE}/__test/${name}`, body ? { method: 'POST', body: JSON.stringify(body) } : {}).catch(() => null);
  if (!r || !r.ok) { console.error('The playground is not running. Start it first with: npm start'); process.exit(1); }
  return r.json();
};
await tool('reset', {});
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
const monthsAgo = (n) => { const [y, m] = today.split('-').map(Number); return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7); };
let n = 7;
const rnd = (max) => { n = (n * 1103515245 + 12345) % 2147483648; return n % max; }; // same "random" data every time

async function signup(username, display_name, extra = {}) {
  const c = new Client(BASE);
  const r = await c.call('POST', '/api/signup', { username, display_name, password: PASSWORD, email: `${username}@example.test`, ...extra });
  c.L = r.joined_ledger;
  return c;
}
async function fill(c, ledger, months, { income, perMonth }) {
  const cats = (await c.call('GET', `/api/ledgers/${ledger}/categories`)).categories;
  const pickable = cats.filter((x) => !cats.some((k) => k.parent_id === x.id));
  const comments = ['', 'weekly shop', 'מתנה', 'קניות לשבת', 'birthday', 'refill', ''];
  for (let m = months - 1; m >= 0; m--) {
    if (monthsAgo(m) < '2026-01') continue; // the app refuses older dates
    const month = monthsAgo(m), lastDay = m ? 28 : Number(today.slice(8));
    const add = (b) => c.call('POST', `/api/ledgers/${ledger}/transactions`, b);
    await add({ type: 'income', amount: income, comment: 'salary', date: `${month}-01` });
    for (let i = 0; i < perMonth; i++) {
      await add({ type: 'expense', amount: (rnd(40000) + 500) / 100, category_id: pickable[rnd(pickable.length)].id,
        comment: comments[rnd(comments.length)], date: `${month}-${String(rnd(lastDay) + 1).padStart(2, '0')}` });
    }
    if (m % 2) await c.call('POST', `/api/ledgers/${ledger}/maaser/gives`, { amount: income / 8, date: `${month}-15`, comment: 'tzedakah' });
  }
}

// A couple sharing one budget, with 14 months of history and monthly defaults
const dana = await signup('dana', 'Dana');
const { token } = await dana.call('POST', `/api/ledgers/${dana.L}/invites`);
const yossi = await signup('yossi', 'יוסי', { invite: token });
await fill(dana, dana.L, 14, { income: 14000, perMonth: 12 });
await fill(yossi, dana.L, 3, { income: 9500.5, perMonth: 6 });
const cats = (await dana.call('GET', `/api/ledgers/${dana.L}/categories`)).categories;
await dana.call('POST', `/api/ledgers/${dana.L}/defaults`, { type: 'expense', amount: 4500, comment: 'rent', category_id: cats.find((c) => c.name === 'Rent').id });
// ...who also runs a second, separate budget
const parents = await dana.call('POST', '/api/ledgers', { name: 'הורים Parents' });
await fill(dana, parents.id, 2, { income: 6000, perMonth: 4 });
// Brand new and empty
await signup('newbie', 'Newbie');
// Maaser turned off
const off = await signup('nomaaser', 'No Maaser');
await fill(off, off.L, 2, { income: 8000, perMonth: 5 });
await off.call('PATCH', `/api/ledgers/${off.L}/maaser`, { enabled: false });
// Awkward text and sizes
const odd = await signup('awkward', '<b>O\'Neil</b> & "שרה"');
await odd.call('POST', `/api/ledgers/${odd.L}/transactions`, { type: 'income', amount: 99999999.99, comment: '<img src=x onerror=alert(1)> מאוד ארוך '.repeat(4).trim(), date: today });
// Joined through an invite, then removed: belongs to no budget at all
const removed = await signup('removed', 'Removed', { invite: token });
const me = (await removed.call('GET', '/api/me')).user.id;
await dana.call('DELETE', `/api/ledgers/${dana.L}/members/${me}`);

console.log(`Seeded. Log in at ${BASE} as any of: dana, yossi, newbie, nomaaser, awkward, removed\nThe password for all of them is PASSWORD in scripts/seed.mjs`);
