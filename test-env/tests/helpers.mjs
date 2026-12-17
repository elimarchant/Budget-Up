import { Client } from '../scripts/client.mjs';

const BASE = process.env.BASE;
if (!BASE) throw new Error('Run these with: npm test');
export const PW = 'test-password-1';

export async function tool(name, body) {
  const r = await fetch(`${BASE}/__test/${name}`, body ? { method: 'POST', body: JSON.stringify(body) } : {});
  if (!r.ok) throw new Error(`${name}: ${await r.text()}`);
  return r.json();
}
export const sql = (text, ...args) => tool('sql', { sql: text, args });
export const setClock = (at) => tool('clock', { at });
export const anon = () => new Client(BASE);

/** Every test starts from an empty database on this fixed day. */
export const TODAY = '2026-03-15';
export async function fresh() { await tool('reset', {}); await setClock(`${TODAY}T10:00:00Z`); }

/** New fake user. `u.L` is their budget, `u.id` their id. */
export async function user(name, extra = {}) {
  const c = anon();
  const r = await c.call('POST', '/api/signup', { username: name, display_name: name, password: PW, email: `${name}@example.test`, ...extra });
  return Object.assign(c, { L: r.joined_ledger, id: r.user.id, name });
}
export const cats = async (u, L = u.L) => (await u.call('GET', `/api/ledgers/${L}/categories`)).categories;
export const cat = async (u, name) => (await cats(u)).find((c) => c.name === name);
export const add = async (u, body, L = u.L) => (await u.call('POST', `/api/ledgers/${L}/transactions`, { date: TODAY, ...body })).transaction;
export const list = async (u, from = '2000-01-01', to = '2099-12-31', L = u.L) =>
  (await u.call('GET', `/api/ledgers/${L}/transactions?from=${from}&to=${to}`)).transactions;
export const maaser = async (u) => (await u.call('GET', `/api/ledgers/${u.L}/maaser`)).maaser;
