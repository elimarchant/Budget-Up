// A small driver for the real browser on this computer (Edge or Chrome), so tests can use the app like a person.
// Each Person has their own separate window and login. Nothing to install.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PLACES = [process.env.BROWSER_PATH,
  ...[process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean)
    .flatMap((p) => [join(p, 'Microsoft/Edge/Application/msedge.exe'), join(p, 'Google/Chrome/Application/chrome.exe')]),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'];

export class Browser {
  static async launch() {
    const exe = PLACES.find((p) => p && existsSync(p));
    if (!exe) throw new Error('These tests need Microsoft Edge or Google Chrome. Set BROWSER_PATH to where it is.');
    const b = new Browser();
    b.dir = mkdtempSync(join(tmpdir(), 'budget-up-test-'));
    b.proc = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${b.dir}`, '--no-first-run',
      '--no-default-browser-check', '--disable-extensions', '--disable-background-timer-throttling', 'about:blank'], { stdio: 'ignore' });
    const portFile = join(b.dir, 'DevToolsActivePort');
    let lines;
    for (let i = 0; i < 100 && !lines; i++) {
      await sleep(100);
      try { const l = readFileSync(portFile, 'utf8').split('\n'); if (l[1]) lines = l; } catch { /* not yet */ }
    }
    if (!lines) { b.close(); throw new Error('The browser did not start'); }
    b.ws = new WebSocket(`ws://127.0.0.1:${lines[0].trim()}${lines[1].trim()}`);
    await new Promise((ok, no) => { b.ws.onopen = ok; b.ws.onerror = () => no(new Error('Cannot talk to the browser')); });
    b.n = 0; b.waiting = new Map(); b.sessions = new Map();
    b.ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) {
        const w = b.waiting.get(m.id); b.waiting.delete(m.id);
        if (w) m.error ? w.no(new Error(m.error.message)) : w.ok(m.result);
      } else if (m.sessionId) b.sessions.get(m.sessionId)?.event(m.method, m.params);
    };
    return b;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.n;
    return new Promise((ok, no) => { this.waiting.set(id, { ok, no }); this.ws.send(JSON.stringify({ id, method, params, sessionId })); });
  }
  /** A new person with their own cookies. `now`: the date and time their device shows. */
  async person(base, { now, width = 390, height = 844 } = {}) {
    const { browserContextId } = await this.send('Target.createBrowserContext');
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const p = new Person(this, sessionId, base, browserContextId);
    this.sessions.set(sessionId, p);
    await p.send('Page.enable'); await p.send('Runtime.enable'); await p.send('Network.enable');
    await p.send('Network.setBypassServiceWorker', { bypass: true });
    await p.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Jerusalem' });
    await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await p.size(width, height);
    if (now) {
      await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const D = Date, off = D.parse(${JSON.stringify(now)}) - D.now();
        window.Date = class extends D { constructor(...a) { if (a.length) super(...a); else super(D.now() + off); } static now() { return D.now() + off; } }; }` });
    }
    return p;
  }
  close() {
    try { this.ws?.close(); } catch { /* already closed */ }
    if (process.platform === 'win32') try { execFileSync('taskkill', ['/PID', String(this.proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
    else this.proc.kill();
    try { rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the system clears its temp folder */ }
  }
}

// How tests point at things: a CSS selector, or 'selector >> text' for the first visible one containing that text.
const FIND = `(q) => { const [sel, text] = q.split(' >> ');
  const all = [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
  if (text === undefined) return all.at(-1) && sel.includes('.sheet') ? all.at(-1) : all[0];
  return all.find((e) => e.innerText.trim() === text) || all.find((e) => e.innerText.includes(text)); }`;

export class Person {
  constructor(browser, sessionId, base, contextId) { Object.assign(this, { browser, sessionId, base, contextId, errors: [] }); }
  send(method, params) { return this.browser.send(method, params, this.sessionId); }
  event(method, p) { if (method === 'Runtime.exceptionThrown') this.errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text); }
  size(width, height) { return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 }); }
  /** Run a function inside the page. */
  async run(fn, ...args) {
    const r = await this.send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  /** Wait until `fn` returns something truthy inside the page. */
  async until(fn, what, ...args) {
    let last;
    for (const end = Date.now() + 8000; Date.now() < end; await sleep(40)) {
      try { last = await this.run(fn, ...args); if (last) return last; } catch (e) { last = e.message; }
    }
    const screen = await this.run(() => document.body.innerText.slice(0, 900)).catch(() => '?');
    throw new Error(`Waited too long for ${what}. The screen shows:\n${screen}`);
  }
  see(text) { return this.until((t) => document.body.innerText.includes(t), `"${text}"`, text); }
  gone(text) { return this.until((t) => !document.body.innerText.includes(t), `"${text}" to go away`, text); }
  find(q) { return this.until(`(q) => !!(${FIND})(q)`, q, q); }
  count(sel) { return this.run((s) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length).length, sel); }
  async text(q) { await this.find(q); return this.run(`(q) => (${FIND})(q).innerText`, q); }
  texts(sel) { return this.run((s) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length).map((e) => e.innerText.trim()), sel); }
  async value(q) { await this.find(q); return this.run(`(q) => { const e = (${FIND})(q); return e.type === 'checkbox' ? e.checked : e.value; }`, q); }

  async goto(path = '/') {
    await this.send('Page.navigate', { url: this.base + path });
    await this.until((u) => location.href.startsWith(u) && document.readyState === 'complete' && !document.querySelector('.boot'), 'the page to load', this.base);
    return this.settled();
  }
  async reload() {
    await this.run(() => { window.__old = true; });
    await this.send('Page.reload');
    await this.until(() => !window.__old && document.readyState === 'complete' && !document.querySelector('.boot'), 'the page to reload');
    return this.settled();
  }
  settled() { return this.until(() => !document.querySelector('.spinner') && !document.querySelector('button[type=submit][disabled]'), 'loading to finish'); }

  /** One real mouse click. Fails if something else is covering the target, like it would for a person. */
  async click(q, { times = 1 } = {}) {
    await this.find(q);
    const spot = await this.until(`(q) => { const e = (${FIND})(q); if (!e) return null; e.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, top = document.elementFromPoint(x, y);
      return top && (e.contains(top) || top.contains(e) && top.closest('label') === e.closest('label') && e.closest('label')) ? { x, y } : null; }`, `${q} to be clickable (nothing covering it)`, q);
    for (let i = 1; i <= times; i++) {
      const m = { ...spot, button: 'left', clickCount: i };
      await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...m });
      await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...m });
    }
  }
  /** Replace what is in a box by typing. */
  async fill(q, text) {
    await this.find(q);
    const typed = await this.run(`(q, t) => { const e = (${FIND})(q); e.focus();
      if (['date', 'month', 'number'].includes(e.type) || e.tagName === 'SELECT') { e.value = t; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; }
      e.select(); if (!t) { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); return true; } return false; }`, q, String(text));
    if (!typed) await this.send('Input.insertText', { text: String(text) });
  }
  async key(key) {
    const code = { Enter: 13, Escape: 27 }[key];
    for (const type of ['keyDown', 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code, ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) });
    }
  }
  /** Make answers for addresses containing `part` arrive late, or fail as if there were no internet. */
  network(part, { delay = 0, offline = false } = {}) {
    return this.run((p, d, off) => {
      window.__fetch ||= window.fetch;
      window.fetch = async (u, o) => {
        if (String(u).includes(p)) { if (off) throw new TypeError('offline'); const r = await window.__fetch(u, o); await new Promise((ok) => setTimeout(ok, d)); return r; }
        return window.__fetch(u, o);
      };
    }, part, delay, offline);
  }
}
