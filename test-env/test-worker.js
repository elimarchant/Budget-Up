// Runs the copied app unchanged, plus a few test-only tools under /__test/ (see README.md):
// a fake email outbox, a movable clock, direct SQL, a reset, and a way to run the daily job.
import app from './app/src/worker.js';

// ---- movable clock: everything in the app that asks for the time gets real time + offset
const RealDate = Date;
let offset = 0;
globalThis.Date = class extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
};

// ---- fake email: the app "sends" through Resend, and we catch it here. Nothing leaves this computer.
let outbox = [];
let failEmail = false;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  if (!url.startsWith('https://api.resend.com/')) return realFetch(input, init);
  if (failEmail) return new Response('fake failure', { status: 500 });
  outbox.push({ ...JSON.parse(init.body), at: new Date().toISOString() });
  return Response.json({ id: 'fake' });
};
// Gmail is always blanked, so a stray secret can't send real mail.
const safeEnv = (env) => ({ ...env, GMAIL_USER: '', GMAIL_APP_PASSWORD: '', RESEND_API_KEY: 'fake' });

const TABLES = ['password_resets', 'summary_log', 'maaser_rates', 'maaser_gives', 'defaults_applied', 'defaults', 'transactions',
  'invites', 'members', 'login_attempts', 'sessions'];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/** Every email the app tried to send, newest first, shown the way the person would see it. */
const inboxPage = () => `<!doctype html><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="5">
<title>Fake inbox</title><body style="font-family:sans-serif;max-width:640px;margin:20px auto;padding:0 12px">
<h1>Fake inbox</h1><p>Emails the test copy "sent". Refreshes every 5 seconds.</p>
${[...outbox].reverse().map((m) => `<h3 style="margin-bottom:4px">${esc(m.subject)}</h3><div>To ${esc(m.to)} at ${esc(m.at)}</div>
<iframe sandbox srcdoc="${esc(m.html)}" style="width:100%;height:440px;border:1px solid #ccc"></iframe>`).join('') || '<p><b>No emails yet.</b></p>'}`;

async function tools(req, env, url) {
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  switch (url.pathname.slice('/__test/'.length)) {
    case 'now': return Response.json({ now: new Date().toISOString() });
    case 'clock': offset = body.at ? RealDate.parse(body.at) - RealDate.now() : 0; return Response.json({ now: new Date().toISOString() });
    case 'outbox': return Response.json(outbox);
    case 'inbox': return new Response(inboxPage(), { headers: { 'content-type': 'text/html; charset=utf-8' } });
    case 'email-failure': failEmail = !!body.on; return Response.json({ failEmail });
    case 'sql': return Response.json((await env.DB.prepare(body.sql).bind(...(body.args || [])).all()).results);
    case 'cron': {
      const jobs = [];
      app.scheduled({}, safeEnv(env), { waitUntil: (p) => jobs.push(p) });
      await Promise.all(jobs);
      return Response.json({ ok: true });
    }
    case 'reset':
      await env.DB.batch([...TABLES.map((t) => `DELETE FROM ${t}`), 'DELETE FROM categories WHERE parent_id IS NOT NULL',
        'DELETE FROM categories', 'DELETE FROM ledgers', 'DELETE FROM users'].map((s) => env.DB.prepare(s)));
      outbox = []; offset = 0; failEmail = false;
      return Response.json({ ok: true });
    default: return new Response('Unknown test tool', { status: 404 });
  }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) return new Response('Test copy: local use only', { status: 403 });
    if (url.pathname.startsWith('/__test/')) {
      try { return await tools(req, env, url); } catch (e) { return Response.json({ error: String(e) }, { status: 500 }); }
    }
    return app.fetch(req, safeEnv(env), ctx);
  },
  scheduled: (event, env, ctx) => app.scheduled(event, safeEnv(env), ctx),
};
