import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fresh, user, anon, add, list, cat, setClock } from './helpers.mjs';

beforeEach(fresh);
const invite = async (u) => (await u.call('POST', `/api/ledgers/${u.L}/invites`)).token;

// A partner who joins by invite adds to the same budget, and the entry shows their name.
test('partners share a budget and see who added what', async () => {
  const dana = await user('dana');
  const yossi = await user('yossi', { invite: await invite(dana) });
  assert.equal(yossi.L, dana.L);
  await add(yossi, { type: 'income', amount: 100 });
  assert.equal((await list(dana))[0].created_by_name, 'yossi');
});

// Someone outside a budget can't see, add, change or delete anything in it, or use its categories.
test('strangers cannot reach anything in a budget', async () => {
  const dana = await user('dana'), eve = await user('eve');
  const rent = (await cat(dana, 'Rent')).id;
  const t = await add(dana, { type: 'income', amount: 100 });
  await dana.call('POST', `/api/ledgers/${dana.L}/defaults`, { type: 'income', amount: 5 });
  const d = (await dana.call('GET', `/api/ledgers/${dana.L}/defaults`)).defaults[0].id;
  const g = (await dana.call('POST', `/api/ledgers/${dana.L}/maaser/gives`, { amount: 1, date: '2026-03-01' })).gives[0].id;
  const L = `/api/ledgers/${dana.L}`;
  for (const [m, p, b] of [['GET', `${L}/transactions?from=2026-01-01&to=2026-12-31`], ['GET', `${L}/categories`], ['GET', `${L}/defaults`],
    ['GET', `${L}/maaser`], ['GET', `${L}/members`], ['PATCH', L, { name: 'x' }], ['DELETE', L], ['POST', `${L}/invites`],
    ['POST', `${L}/transactions`, { type: 'income', amount: 1, date: '2026-03-01' }], ['POST', `${L}/categories`, { name: 'x' }],
    ['POST', `${L}/defaults`, { type: 'income', amount: 1 }], ['PATCH', `${L}/maaser`, { pct: 5 }], ['POST', `${L}/maaser/gives`, { amount: 1, date: '2026-03-01' }],
    ['PATCH', `/api/transactions/${t.id}`, { amount: 1 }], ['DELETE', `/api/transactions/${t.id}`], ['PATCH', `/api/categories/${rent}`, { name: 'x' }],
    ['DELETE', `/api/categories/${rent}`], ['PATCH', `/api/defaults/${d}`, { amount: 1 }], ['DELETE', `/api/defaults/${d}`], ['DELETE', `/api/maaser/gives/${g}`]]) {
    assert.equal((await eve.raw(m, p, b)).status, 404, `${m} ${p}`);
  }
  // and she cannot use Dana's category in her own budget
  assert.equal((await eve.raw('POST', `/api/ledgers/${eve.L}/transactions`, { type: 'expense', amount: 1, category_id: rent, date: '2026-03-01' })).status, 400);
});

// A member can't rename or delete the budget or remove the owner, and the owner can't leave it.
test('only the owner can rename, delete, or remove people', async () => {
  const dana = await user('dana');
  const yossi = await user('yossi', { invite: await invite(dana) });
  assert.equal((await yossi.raw('PATCH', `/api/ledgers/${dana.L}`, { name: 'x' })).status, 403);
  assert.equal((await yossi.raw('DELETE', `/api/ledgers/${dana.L}`)).status, 403);
  assert.equal((await yossi.raw('DELETE', `/api/ledgers/${dana.L}/members/${dana.id}`)).status, 403);
  assert.equal((await dana.raw('DELETE', `/api/ledgers/${dana.L}/members/${dana.id}`)).status, 400);
});

// Invite links stop working when cancelled and after 14 days.
test('invite links expire after 14 days and can be revoked', async () => {
  const dana = await user('dana');
  const a = await invite(dana), b = await invite(dana);
  await dana.call('DELETE', `/api/ledgers/${dana.L}/invites/${a}`);
  assert.equal((await anon().raw('GET', `/api/invites/${a}`)).status, 410);
  assert.equal((await anon().raw('GET', `/api/invites/${b}`)).status, 200);
  await setClock('2026-03-30T10:00:00Z');
  assert.equal((await anon().raw('GET', `/api/invites/${b}`)).status, 410);
});

// Someone who was removed can't come back with the invite link they used before.
test('someone who was removed cannot let themselves back in with the old link', async () => {
  const dana = await user('dana');
  const token = await invite(dana);
  const eve = await user('eve', { invite: token });
  await dana.call('DELETE', `/api/ledgers/${dana.L}/members/${eve.id}`);
  await eve.raw('POST', `/api/invites/${token}/accept`);
  assert.equal((await eve.raw('GET', `/api/ledgers/${dana.L}/categories`)).status, 404);
});

// A budget with entries, defaults, invites and maaser payments can be deleted completely.
test('deleting a budget with everything in it works', async () => {
  const dana = await user('dana');
  await invite(dana);
  await add(dana, { type: 'expense', amount: 5, category_id: (await cat(dana, 'Snacks')).id });
  await dana.call('POST', `/api/ledgers/${dana.L}/defaults`, { type: 'income', amount: 5 });
  await dana.call('POST', `/api/ledgers/${dana.L}/maaser/gives`, { amount: 5, date: '2026-03-01' });
  await dana.call('PATCH', `/api/ledgers/${dana.L}/maaser`, { pct: 12 });
  assert.equal((await dana.call('DELETE', `/api/ledgers/${dana.L}`)).ledgers.length, 0);
});
