// Many people in one budget, and people changing things at the same moment.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fresh, user, add, list, cat, cats, maaser, sql } from './helpers.mjs';

beforeEach(fresh);
const invite = async (u) => (await u.call('POST', `/api/ledgers/${u.L}/invites`)).token;
const was = ({ amount, category_id, comment, date }) => ({ amount, category_id, comment, date });

// 30 people joining and adding entries at the same time all end up in one budget and see an identical list.
test('30 people join one budget with the same link, all at once, and all see everything', async () => {
  const dana = await user('dana');
  const token = await invite(dana);
  const people = await Promise.all(Array.from({ length: 30 }, (_, i) => user(`person${i}`, { invite: token })));
  assert.ok(people.every((p) => p.L === dana.L));
  assert.equal((await dana.call('GET', `/api/ledgers/${dana.L}/members`)).members.length, 31);
  await Promise.all(people.map((p, i) => add(p, { type: 'income', amount: i + 1, comment: p.name })));
  const all = await list(dana);
  assert.equal(all.length, 30);
  assert.equal(all.reduce((s, t) => s + t.amount, 0), 46500);
  assert.ok(all.every((t) => t.created_by_name === t.comment), 'each entry shows the right person');
  const seen = await Promise.all(people.map((p) => list(p)));
  for (const s of seen) assert.deepEqual(s, all);
});

// Using an invite link again doesn't add you a second time, and the owner stays the owner.
test('joining twice with the same link does not add you twice, or change the owner', async () => {
  const dana = await user('dana'), yossi = await user('yossi');
  const token = await invite(dana);
  for (const u of [yossi, yossi, dana]) await u.call('POST', `/api/invites/${token}/accept`);
  const { members } = await dana.call('GET', `/api/ledgers/${dana.L}/members`);
  assert.deepEqual(members.map((m) => [m.username, m.role]).sort(), [['dana', 'owner'], ['yossi', 'member']]);
});

// Saving over a change you haven't seen is refused and shows the newer version; saving again after seeing it works.
test('editing from an out-of-date screen is refused, shows the newer version, and can be repeated', async () => {
  const dana = await user('dana'), yossi = await user('yossi', { invite: await invite(dana) });
  const t = await add(dana, { type: 'expense', amount: 100, category_id: (await cat(dana, 'Rent')).id, comment: 'a' });
  const url = `/api/transactions/${t.id}`;
  await dana.call('PATCH', url, { amount: 150, was: was(t) });
  const r = await yossi.raw('PATCH', url, { comment: 'b', was: was(t) });
  assert.equal(r.status, 409);
  assert.deepEqual([r.data.transaction.amount, r.data.transaction.comment], [15000, 'a']);
  assert.deepEqual((await list(dana)).map((x) => [x.amount, x.comment]), [[15000, 'a']]);
  assert.equal((await yossi.raw('PATCH', url, { amount: 175, comment: 'b', was: was(r.data.transaction) })).status, 200);
  assert.deepEqual((await list(dana)).map((x) => [x.amount, x.comment]), [[17500, 'b']]);
});

// When 10 people save the same entry at the same instant, one change is saved and the other 9 people are told.
test('ten people save different edits at the same instant: exactly one wins and nine are told', async () => {
  const dana = await user('dana');
  const token = await invite(dana);
  const people = await Promise.all(Array.from({ length: 10 }, (_, i) => user(`person${i}`, { invite: token })));
  const t = await add(dana, { type: 'income', amount: 1 });
  const r = await Promise.all(people.map((p, i) => p.raw('PATCH', `/api/transactions/${t.id}`, { amount: 10 + i, was: was(t) })));
  assert.deepEqual(r.map((x) => x.status).sort(), [200, ...Array(9).fill(409)]);
  assert.equal((await list(dana))[0].amount, (10 + r.findIndex((x) => x.status === 200)) * 100);
});

// If two people change an entry to the same thing, neither gets a warning.
test('two people making the same correction is not a conflict', async () => {
  const dana = await user('dana'), yossi = await user('yossi', { invite: await invite(dana) });
  const t = await add(dana, { type: 'income', amount: 1 });
  for (const u of [dana, yossi]) assert.equal((await u.raw('PATCH', `/api/transactions/${t.id}`, { amount: 5, was: was(t) })).status, 200);
});

// Two people editing two different entries at the same time both have their changes saved.
test('editing different entries at the same time keeps both edits', async () => {
  const dana = await user('dana'), yossi = await user('yossi', { invite: await invite(dana) });
  const a = await add(dana, { type: 'income', amount: 1 }), b = await add(dana, { type: 'income', amount: 2 });
  await Promise.all([dana.call('PATCH', `/api/transactions/${a.id}`, { amount: 10, was: was(a) }), yossi.call('PATCH', `/api/transactions/${b.id}`, { amount: 20, was: was(b) })]);
  assert.deepEqual((await list(dana)).map((t) => t.amount).sort(), [1000, 2000]);
});

// Someone whose app was open before this feature existed can still save an edit.
test('an app that was open before an update can still save edits the old way', async () => {
  const dana = await user('dana');
  const t = await add(dana, { type: 'income', amount: 1, comment: 'x' });
  assert.equal((await dana.raw('PATCH', `/api/transactions/${t.id}`, { amount: 2, comment: 'y', date: t.date })).status, 200);
});

// An entry that was deleted can't be edited, deleted again or brought back, and the person is told.
test('editing or deleting something already deleted says so', async () => {
  const dana = await user('dana'), yossi = await user('yossi', { invite: await invite(dana) });
  const t = await add(dana, { type: 'income', amount: 1 });
  await dana.call('DELETE', `/api/transactions/${t.id}`);
  for (const [m, b] of [['PATCH', { amount: 5, was: was(t) }], ['DELETE', {}]]) {
    const r = await yossi.raw(m, `/api/transactions/${t.id}`, b);
    assert.equal(r.status, 404);
    assert.match(r.data.error, /already deleted/);
  }
  assert.equal((await list(dana)).length, 0, 'it does not come back');
});

// A % change and a maaser payment made at the same moment are both counted, and both people see the same balance.
test('one changes the maaser % while the other gives: both count', async () => {
  const dana = await user('dana'), yossi = await user('yossi', { invite: await invite(dana) });
  await add(dana, { type: 'income', amount: 1000 });
  await Promise.all([dana.call('PATCH', `/api/ledgers/${dana.L}/maaser`, { pct: 20 }), yossi.call('POST', `/api/ledgers/${dana.L}/maaser/gives`, { amount: 30, date: '2026-03-10' })]);
  assert.equal((await maaser(dana)).left, 17000);
  assert.deepEqual(await maaser(yossi), await maaser(dana));
});

// An expense in a category that someone just removed is refused, and nothing is saved.
test('using a category someone just removed is refused, and the entry is not half-saved', async () => {
  const dana = await user('dana'), yossi = await user('yossi', { invite: await invite(dana) });
  const rent = await cat(yossi, 'Rent');
  await dana.call('DELETE', `/api/categories/${rent.id}`);
  const r = await yossi.raw('POST', `/api/ledgers/${dana.L}/transactions`, { type: 'expense', amount: 5, category_id: rent.id, date: '2026-03-15' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /removed/);
  assert.equal((await list(dana)).length, 0);
});

// When 10 people open the app at the same moment, each monthly default is added once, not 10 times.
test('everyone opening the app on the 1st adds the monthly defaults once', async () => {
  const dana = await user('dana');
  const token = await invite(dana);
  const people = await Promise.all(Array.from({ length: 10 }, (_, i) => user(`person${i}`, { invite: token })));
  for (const amount of [10, 20, 30]) await dana.call('POST', `/api/ledgers/${dana.L}/defaults`, { type: 'income', amount });
  await sql('DELETE FROM transactions');
  await sql('DELETE FROM defaults_applied');
  await Promise.all(people.map((p) => list(p)));
  assert.equal((await list(dana)).length, 3);
});

// Deleting a shared budget closes it for everyone, and members' own budgets keep their entries and categories.
test('when the owner deletes the budget, nobody can open it and their own budgets are untouched', async () => {
  const dana = await user('dana'), yossi = await user('yossi');
  const token = await invite(dana);
  await yossi.call('POST', `/api/invites/${token}/accept`);
  await add(yossi, { type: 'income', amount: 7 });
  await dana.call('DELETE', `/api/ledgers/${dana.L}`);
  assert.equal((await yossi.raw('GET', `/api/ledgers/${dana.L}/categories`)).status, 404);
  assert.equal((await list(yossi)).length, 1);
  assert.ok((await cats(yossi)).length > 5);
});

// When someone leaves, their entries stay and they lose access until they are invited again.
test('leaving a budget: your entries stay, you lose access, and a new link lets you back', async () => {
  const dana = await user('dana'), yossi = await user('yossi', { invite: await invite(dana) });
  await add(yossi, { type: 'income', amount: 7 });
  await yossi.call('DELETE', `/api/ledgers/${dana.L}/members/${yossi.id}`);
  assert.equal((await yossi.raw('GET', `/api/ledgers/${dana.L}/categories`)).status, 404);
  assert.equal((await list(dana))[0].created_by_name, 'yossi');
  await yossi.call('POST', `/api/invites/${await invite(dana)}/accept`);
  assert.equal((await list(yossi, undefined, undefined, dana.L)).length, 1);
});

// The warning names the latest person who changed the entry, and says "You" if it was you on another device.
test('when an edit is refused, it says who made the newer change', async () => {
  const dana = await user('dana', { display_name: 'Dana' });
  const token = await invite(dana);
  const yossi = await user('yossi', { invite: token }), noa = await user('noa', { invite: token, display_name: 'נועה' });
  const t = await add(yossi, { type: 'income', amount: 1 });
  const edit = (u, amount, seen) => u.raw('PATCH', `/api/transactions/${t.id}`, { amount, was: was(seen) });
  const newer = (await edit(dana, 2, t)).data.transaction;
  assert.equal((await edit(yossi, 9, t)).data.transaction.updated_by_name, 'Dana');
  await edit(noa, 3, newer);
  assert.equal((await edit(yossi, 9, newer)).data.transaction.updated_by_name, 'נועה', 'the latest person, not the first');
  assert.equal((await list(dana))[0].created_by_name, 'yossi', 'who added it does not change');
  assert.match((await edit(noa, 9, t)).data.error, /^You changed this entry somewhere else/);
});

// People in the budget are told who deleted an entry; a stranger is not given the name.
test('a deleted entry says who deleted it, but not to people outside the budget', async () => {
  const dana = await user('dana', { display_name: 'Dana' }), yossi = await user('yossi', { invite: await invite(dana) });
  const eve = await user('eve');
  const t = await add(yossi, { type: 'income', amount: 1 });
  const url = `/api/transactions/${t.id}`;
  await dana.call('DELETE', url);
  for (const [m, b] of [['PATCH', { amount: 5, was: was(t) }], ['DELETE', {}]]) {
    assert.equal((await yossi.raw(m, url, b)).data.error, 'Dana already deleted this entry.');
    assert.equal((await dana.raw(m, url, b)).data.error, 'You already deleted this entry.');
    assert.equal((await eve.raw(m, url, b)).data.error, 'This entry was already deleted.');
  }
  assert.equal((await dana.call('DELETE', `/api/ledgers/${dana.L}`)).ledgers.length, 0, 'the budget can still be deleted');
});

// When 10 people delete the same entry at once, one succeeds and the other 9 are told that person's name.
test('ten people delete the same entry at once: one does it, the rest are told who', async () => {
  const dana = await user('dana');
  const token = await invite(dana);
  const people = await Promise.all(Array.from({ length: 10 }, (_, i) => user(`person${i}`, { invite: token })));
  const t = await add(dana, { type: 'income', amount: 1 });
  const r = await Promise.all(people.map((p) => p.raw('DELETE', `/api/transactions/${t.id}`)));
  const winner = people[r.findIndex((x) => x.status === 200)].name;
  assert.equal(r.filter((x) => x.status === 200).length, 1);
  for (const x of r.filter((y) => y.status !== 200)) assert.equal(x.data.error, `${winner} already deleted this entry.`);
});
