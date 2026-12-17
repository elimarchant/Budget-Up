// Shared pieces for the screen tests (tests/screen-*.test.mjs).
import { after, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Browser } from '../scripts/browser.mjs';
import { fresh, TODAY, PW, tool, user } from './helpers.mjs';

const BASE = process.env.BASE;
let browser, people = [];

/** Call once at the top of a screen test file. */
export function screenTests() {
  before(async () => { browser = await Browser.launch(); });
  after(() => browser?.close());
  beforeEach(async () => { await fresh(); people = []; });
  afterEach(async () => {
    const errors = people.flatMap((p) => p.errors);
    for (const p of people) await browser.send('Target.disposeBrowserContext', { browserContextId: p.contextId }).catch(() => {});
    assert.deepEqual(errors, [], 'the page had script errors');
  });
}
/** Someone with the app not open yet. */
export async function visitor(options = {}) {
  const p = await browser.person(BASE, { now: `${TODAY}T10:00:00Z`, ...options });
  people.push(p);
  return p;
}
/** Someone already logged in, on Home. `p.api` is the same account for setting things up quickly. */
export async function open(account, options) {
  const api = typeof account === 'string' ? await user(account) : account;
  const p = await visitor(options);
  const [name, value] = api.cookie.split('=');
  await p.send('Network.setCookie', { url: BASE, name, value, httpOnly: true });
  await p.goto('/');
  return Object.assign(p, { api });
}
const PAGES = { home: '#/', view: '#/view', history: '#/history', maaser: '#/maaser', settings: '#/settings' };
/** Use the menu like a person on a phone. */
export async function go(p, page) {
  await p.click('#menu-btn');
  await p.find('.drawer.open');
  await p.click(`.drawer nav a[href="${PAGES[page]}"]`);
  await p.until((h) => document.querySelector('.nav a.active')?.getAttribute('href') === h && (location.hash || '#/') === h && !document.querySelector('.drawer.open'), `the ${page} page`, PAGES[page]);
  await p.settled();
}
export async function settings(p, sub) { await go(p, 'settings'); await p.click(`a[href="#/settings/${sub}"]`); await p.until(() => [...document.querySelectorAll('#main a')].some((a) => a.textContent.includes('Back')), `the ${sub} page`); await p.settled(); }
export const tiles = (p) => p.texts('.tile .amt');
export const sheets = (p) => p.count('.sheet-wrap');
export const toastSays = (p, text) => p.until((t) => document.querySelector('#toast').className.includes('show') && document.querySelector('#toast').textContent.includes(t), `the message "${text}"`, text);
/** Press the X once; exactly one click must close the window. */
export async function pressX(p) {
  const before = await sheets(p);
  await p.click('.sheet [data-close]');
  assert.equal(await sheets(p), before - 1, 'one click on X closes the window');
}
export async function addEntry(p, type, { amount, category, comment = '', date }) {
  await p.click(`[data-act="add-${type}"]`);
  await p.fill('.sheet [name=amount]', amount);
  if (category) await p.click(`.sheet .chip >> ${category}`);
  if (comment) await p.fill('.sheet [name=comment]', comment);
  if (date) await p.fill('.sheet [name=date]', date);
  await p.click('.sheet [type=submit]');
}
export async function logIn(p, username, password = PW) {
  await p.fill('[name=username]', username);
  await p.fill('[name=password]', password);
  await p.click('form [type=submit]');
  await p.settled();
}
export const error = (p) => p.text('.form-error');
export const onHome = (p) => p.find('[data-act="add-income"]');
/** The newest password code in the fake inbox for this address. */
export const emailedCode = async (to) => {
  const mail = (await tool('outbox')).filter((m) => m.to.includes(to) && /reset code/.test(m.subject)).at(-1);
  assert.ok(mail, `no reset email arrived for ${to}`);
  return mail.text.match(/is: (\d{6})/)[1];
};
export { BASE, PW };
