// Budget Up API (Cloudflare Worker + D1). Static app files are served by the assets binding.
import {
  HttpError, json, uuid, nowIso, randomToken, sha256Hex, hashPassword, safeEqual,
  str, amountToAgorot, dateStr, entryDate, monthStr, oneOf, validEmail, todayIL, randomOtp, otpHash,
} from './lib.js';
import { sendUserSummary, maaserFor, sendMail, buildResetEmail, SEND_FAILED } from './email.js';
import { addMonths, isSummaryDay } from '../public/js/aggregate.js';

const COOKIE = 'bu_session';
const SESSION_DAYS = 365;

// Default categories for a new ledger: null items = standalone, arrays = subcategories.
const SEED = [
  ['Rent'], ['Bills'],
  ['Food', ['Shopping', 'Restaurants', 'Snacks', 'Treats']],
  ['Hygiene', ['Beauty', 'Toiletries']],
  ['Medical'], ['SIM'], ['WIFI'], ['Transportation'], ['Gifts to others'], ['Clothes'], ['Household'],
];

// ---------------------------------------------------------------- helpers
const first = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();
const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results;
const run = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).run();
const stmt = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);

function getCookie(req, name) {
  const m = (req.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : null;
}

function sessionCookie(url, token, days = SESSION_DAYS) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${secure}`;
}

async function createSession(env, userId) {
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await run(env, 'INSERT INTO sessions (token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)',
    await sha256Hex(token), userId, nowIso(), expires);
  return token;
}

async function authUser(req, env) {
  const token = getCookie(req, COOKIE);
  if (!token) return null;
  const row = await first(env,
    `SELECT u.id,u.username,u.display_name,u.email,u.email_summary,u.email_day,s.expires_at
       FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`, await sha256Hex(token));
  if (!row || row.expires_at < nowIso()) return null;
  return { ...row, _token: token };
}

const publicUser = (u) => ({
  id: u.id, username: u.username, display_name: u.display_name, email: u.email || '', email_summary: !!u.email_summary,
  email_day: u.email_day || 1,
});

async function requireMember(env, ledgerId, userId) {
  const m = await first(env, 'SELECT role FROM members WHERE ledger_id=? AND user_id=?', ledgerId, userId);
  if (!m) throw new HttpError(404, 'Budget not found');
  return m.role;
}

async function createLedger(env, userId, name) {
  const id = uuid(), now = nowIso();
  const stmts = [
    stmt(env, 'INSERT INTO ledgers (id,name,owner_id,created_at) VALUES (?,?,?,?)', id, name, userId, now),
    stmt(env, "INSERT INTO members (ledger_id,user_id,role,joined_at) VALUES (?,?, 'owner', ?)", id, userId, now),
  ];
  let sort = 0;
  for (const [name, subs] of SEED) {
    const cid = uuid();
    stmts.push(stmt(env, 'INSERT INTO categories (id,ledger_id,name,parent_id,sort) VALUES (?,?,?,NULL,?)', cid, id, name, sort++));
    (subs || []).forEach((s, i) =>
      stmts.push(stmt(env, 'INSERT INTO categories (id,ledger_id,name,parent_id,sort) VALUES (?,?,?,?,?)', uuid(), id, s, cid, i)));
  }
  await env.DB.batch(stmts);
  return id;
}

async function userLedgers(env, userId) {
  return all(env,
    `SELECT l.id,l.name,l.maaser_enabled,m.role,(SELECT COUNT(*) FROM members x WHERE x.ledger_id=l.id) AS member_count
       FROM ledgers l JOIN members m ON m.ledger_id=l.id WHERE m.user_id=? ORDER BY l.created_at`, userId);
}

/** Add the ledger's default income/expenses for `month` once (idempotent, race-safe). */
async function ensureDefaults(env, ledgerId, month) {
  const defs = await all(env, 'SELECT * FROM defaults WHERE ledger_id=? AND start_month<=?', ledgerId, month);
  for (const d of defs) {
    const claimed = await run(env, 'INSERT OR IGNORE INTO defaults_applied (default_id,month) VALUES (?,?)', d.id, month);
    if (claimed.meta.changes) {
      await run(env,
        `INSERT INTO transactions (id,ledger_id,type,amount,category_id,comment,date,created_by,created_at,default_id)
         VALUES (?,?,?,?,?,?,?,NULL,?,?)`,
        uuid(), ledgerId, d.type, d.amount, d.category_id, d.comment, `${month}-01`, nowIso(), d.id);
    }
  }
}

async function checkCategory(env, ledgerId, categoryId) {
  const c = await first(env, 'SELECT id,archived FROM categories WHERE id=? AND ledger_id=?', categoryId, ledgerId);
  if (!c) throw new HttpError(400, 'Pick a category');
  return c;
}

const txSelect = `SELECT t.id,t.type,t.amount,t.category_id,t.comment,t.date,t.default_id,t.created_at,
  u.display_name AS created_by_name,t.updated_by,e.display_name AS updated_by_name
  FROM transactions t LEFT JOIN users u ON u.id=t.created_by LEFT JOIN users e ON e.id=t.updated_by`;

// ---------------------------------------------------------------- handlers
const routes = [];
const route = (method, pattern, handler, { auth = true } = {}) =>
  routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), handler, auth });

// ---- auth
async function startSession(c, userId, extra = {}) {
  const token = await createSession(c.env, userId);
  const user = await first(c.env, 'SELECT * FROM users WHERE id=?', userId);
  return json({ user: publicUser(user), ledgers: await userLedgers(c.env, userId), ...extra }, 200,
    { 'set-cookie': sessionCookie(c.url, token) });
}

async function acceptInvite(env, token, userId) {
  const inv = await first(env, 'SELECT * FROM invites WHERE token=?', token);
  if (!inv || inv.expires_at < nowIso()) throw new HttpError(410, 'This invite link has expired');
  await run(env, "INSERT OR IGNORE INTO members (ledger_id,user_id,role,joined_at) VALUES (?,?, 'member', ?)", inv.ledger_id, userId, nowIso());
  return inv.ledger_id;
}

/** For log in and password reset: a dead invite link must not keep people out of their account. */
async function joinIfInvited(env, invite, userId) {
  if (!invite) return {};
  try { return { joined_ledger: await acceptInvite(env, String(invite), userId) }; } catch (e) {
    if (e instanceof HttpError) return { invite_error: e.message };
    throw e;
  }
}

const EMAIL_TAKEN = 'That email already has an account. Log in, or use "Forgot password?"';
const emailTaken = async (env, email, exceptId = '') =>
  !!(await first(env, 'SELECT 1 AS x FROM users WHERE lower(email)=lower(?) AND id<>?', email, exceptId));

route('POST', '/api/signup', async (c) => {
  const b = c.body;
  // Check everything first, so people see all the problems at once.
  const problems = [];
  const check = (fn) => { try { return fn(); } catch (e) { if (!(e instanceof HttpError)) throw e; problems.push(e.message); return null; } };
  const username = check(() => {
    const u = str(b.username, { min: 3, max: 30, field: 'Username' }).toLowerCase();
    if (!/^[a-z0-9_.-]+$/.test(u)) throw new HttpError(400, 'Username can only have English letters, numbers, . _ and - (no spaces)');
    return u;
  });
  const password = check(() => str(b.password, { min: 8, max: 200, field: 'Password' }));
  const display = check(() => str(b.display_name || username || '-', { min: 1, max: 40, field: 'Name' }));
  const email = check(() => validEmail(b.email, { required: true }));
  const invalid = problems.length;
  if (username && await first(c.env, 'SELECT 1 AS x FROM users WHERE username=?', username)) problems.push('That username is taken');
  if (email && await emailTaken(c.env, email)) problems.push(EMAIL_TAKEN);
  if (problems.length) throw new HttpError(invalid ? 400 : 409, problems.join('\n'));
  let inviteLedger = null;
  if (b.invite) {
    const inv = await first(c.env, 'SELECT * FROM invites WHERE token=?', String(b.invite));
    if (!inv || inv.expires_at < nowIso()) throw new HttpError(410, 'This invite link has expired');
    inviteLedger = inv.ledger_id;
  }
  const { hash, salt } = await hashPassword(password);
  const id = uuid();
  try {
    // One account per email, checked again inside the insert in case two sign-ups arrive together.
    const added = await run(c.env, `INSERT INTO users (id,username,display_name,email,pw_hash,pw_salt,created_at)
      SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE NOT EXISTS (SELECT 1 FROM users WHERE lower(email)=lower(?4))`,
      id, username, display, email, hash, salt, nowIso());
    if (!added.meta.changes) throw new HttpError(409, EMAIL_TAKEN);
  } catch (e) {
    if (String(e).includes('UNIQUE')) throw new HttpError(409, 'That username is taken');
    throw e;
  }
  let ledgerId = inviteLedger;
  if (inviteLedger) await acceptInvite(c.env, String(b.invite), id);
  else ledgerId = await createLedger(c.env, id, `${display}'s budget`);
  return startSession(c, id, { joined_ledger: ledgerId });
}, { auth: false });

/**
 * People can try as often as they like; this only stops programs that guess very fast.
 * Counted in the same statement that checks, so many tries sent at once can't slip through.
 */
const TRIES_PER_MINUTE = 10;
async function countTry(c, key) {
  const now = Date.now();
  await run(c.env, 'DELETE FROM login_attempts WHERE at<?', now - 864e5);
  const r = await run(c.env, `INSERT INTO login_attempts (username,ip,at) SELECT ?1,?2,?3
    WHERE (SELECT COUNT(*) FROM login_attempts WHERE username=?1 AND at>?4) < ?5`,
    key, c.req.headers.get('cf-connecting-ip'), now, now - 60 * 1000, TRIES_PER_MINUTE);
  if (!r.meta.changes) throw new HttpError(429, 'That was a lot of tries at once. Wait a minute and try again.');
}
const tryKey = (u, identifier) => (u ? u.username : String(identifier || '').trim().toLowerCase());

route('POST', '/api/login', async (c) => {
  const password = str(c.body.password, { max: 200, field: 'Password' });
  const u = await findAccount(c.env, c.body.username);
  const key = tryKey(u, c.body.username);
  await countTry(c, key);
  const { hash } = await hashPassword(password, u ? u.pw_salt : btoa('0000000000000000'));
  if (!u || !safeEqual(hash, u.pw_hash)) throw new HttpError(401, 'Wrong username or password');
  await run(c.env, 'DELETE FROM login_attempts WHERE username=?', key);
  return startSession(c, u.id, await joinIfInvited(c.env, c.body.invite, u.id));
}, { auth: false });

// ---- forgot password (email one-time code)
const OTP_TTL_MS = 15 * 60 * 1000, OTP_RESEND_MS = 60 * 1000, OTP_HOUR_MS = 60 * 60 * 1000, OTP_PER_HOUR = 5;
const BAD_CODE = 'That code is wrong. Check it and try again.';
const OLD_CODE = 'That code has expired. Send a new one.';

/** Find the account by username or email (the same pick for log in, "forgot" and "reset"). */
async function findAccount(env, identifier) {
  const id = str(identifier, { max: 254, field: 'Username or email' }).toLowerCase();
  if (!id) return null;
  return first(env, `SELECT * FROM users WHERE username=?1 OR lower(email)=?1
                      ORDER BY (username=?1) DESC, created_at LIMIT 1`, id);
}

route('POST', '/api/forgot', async (c) => {
  str(c.body.identifier, { min: 1, max: 254, field: 'Username or email' });
  const u = await findAccount(c.env, c.body.identifier);
  if (!u || !u.email) return json({ ok: true }); // the page says "if that account exists"
  const now = Date.now();
  const prev = await first(c.env, 'SELECT * FROM password_resets WHERE user_id=?', u.id);
  let windowStart = now, count = 1;
  if (prev) {
    const wait = OTP_RESEND_MS - (now - prev.sent_at);
    if (wait > 0) return json({ ok: true, note: `We already sent you a code a moment ago. Use that one, or ask for a new one in ${Math.ceil(wait / 1000)} seconds.` });
    if (now - prev.window_start < OTP_HOUR_MS) {
      if (prev.sent_count >= OTP_PER_HOUR) {
        const mins = Math.ceil((OTP_HOUR_MS - (now - prev.window_start)) / 60000);
        return json({ ok: true, note: `No new code was sent: you already asked for ${OTP_PER_HOUR} in the last hour. Use the latest one, or ask again in ${mins} minutes.` });
      }
      windowStart = prev.window_start; count = prev.sent_count + 1;
    }
  }
  const code = randomOtp();
  const save = (r) => run(c.env, `INSERT INTO password_resets (user_id,code_hash,expires_at,attempts,sent_at,window_start,sent_count)
                    VALUES (?,?,?,0,?,?,?)
                    ON CONFLICT(user_id) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at,
                      attempts=0, sent_at=excluded.sent_at, window_start=excluded.window_start, sent_count=excluded.sent_count`,
    u.id, r.code_hash, r.expires_at, r.sent_at, r.window_start, r.sent_count);
  await save({ code_hash: await otpHash(u.id, code), expires_at: now + OTP_TTL_MS, sent_at: now, window_start: windowStart, sent_count: count });
  const r = await sendMail(c.env, { to: u.email, ...buildResetEmail({ name: u.display_name, username: u.username, code }) });
  if (!r.ok) {
    console.log('Could not send reset code to user', u.id);
    // Put things back as they were, so they can ask again straight away.
    if (prev) await save(prev); else await run(c.env, 'DELETE FROM password_resets WHERE user_id=?', u.id);
    throw new HttpError(502, 'We could not send the email. Please try again.');
  }
  return json({ ok: true });
}, { auth: false });

route('POST', '/api/reset', async (c) => {
  const password = str(c.body.password, { min: 8, max: 200, field: 'New password' });
  const code = str(c.body.code, { min: 1, max: 40, field: 'Code' }).replace(/\D/g, '');
  const u = await findAccount(c.env, c.body.identifier);
  const row = u && await first(c.env, 'SELECT * FROM password_resets WHERE user_id=?', u.id);
  await countTry(c, `reset:${tryKey(u, c.body.identifier)}`);
  // The row is kept after a wrong code, so the limits on how many codes are emailed still count.
  if (!row || !safeEqual(await otpHash(u.id, code), row.code_hash)) throw new HttpError(400, BAD_CODE);
  if (row.expires_at < Date.now()) throw new HttpError(400, OLD_CODE);
  const next = await hashPassword(password);
  await env_batch(c.env, [
    stmt(c.env, 'UPDATE users SET pw_hash=?, pw_salt=? WHERE id=?', next.hash, next.salt, u.id),
    stmt(c.env, 'DELETE FROM sessions WHERE user_id=?', u.id), // sign out every device
    stmt(c.env, 'DELETE FROM password_resets WHERE user_id=?', u.id),
    stmt(c.env, 'DELETE FROM login_attempts WHERE username IN (?,?)', u.username, `reset:${u.username}`),
  ]);
  return startSession(c, u.id, await joinIfInvited(c.env, c.body.invite, u.id));
}, { auth: false });

route('POST', '/api/logout', async (c) => {
  await run(c.env, 'DELETE FROM sessions WHERE token_hash=?', await sha256Hex(c.user._token));
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(c.url, '', 0) });
});

route('GET', '/api/me', async (c) => {
  if (!c.user) return json({ user: null }); // signed out: a normal answer, not an error
  // Rolling session: refresh the cookie + expiry each time the app opens, so you stay signed in.
  const th = await sha256Hex(c.user._token);
  await run(c.env, 'UPDATE sessions SET expires_at=? WHERE token_hash=?',
    new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), th);
  return json({ user: publicUser(c.user), ledgers: await userLedgers(c.env, c.user.id) }, 200,
    { 'set-cookie': sessionCookie(c.url, c.user._token) });
}, { auth: false });

route('PATCH', '/api/me', async (c) => {
  const b = c.body;
  const name = b.display_name !== undefined ? str(b.display_name, { min: 1, max: 40, field: 'Name' }) : c.user.display_name;
  const email = b.email !== undefined ? validEmail(b.email, { required: true }) : (c.user.email || '');
  const summary = b.email_summary !== undefined ? (b.email_summary ? 1 : 0) : c.user.email_summary;
  let day = c.user.email_day || 1;
  if (b.email_day !== undefined) {
    day = Number(b.email_day);
    if (!Number.isInteger(day) || day < 1 || day > 31) throw new HttpError(400, 'Pick a day between 1 and 31');
  }
  // Leaving the email as it was is always fine, so older accounts that share one can still save the rest.
  const sameEmail = email.toLowerCase() === (c.user.email || '').toLowerCase() ? 1 : 0;
  const saved = await run(c.env, `UPDATE users SET display_name=?1, email=?2, email_summary=?3, email_day=?4 WHERE id=?5
    AND (?6=1 OR NOT EXISTS (SELECT 1 FROM users o WHERE lower(o.email)=lower(?2) AND o.id<>?5))`,
    name, email || null, summary, day, c.user.id, sameEmail);
  if (!saved.meta.changes) throw new HttpError(409, 'That email already belongs to another account');
  const u = await first(c.env, 'SELECT * FROM users WHERE id=?', c.user.id);
  return json({ user: publicUser(u) });
});

route('POST', '/api/me/password', async (c) => {
  const u = await first(c.env, 'SELECT * FROM users WHERE id=?', c.user.id);
  const { hash } = await hashPassword(str(c.body.current, { max: 200 }), u.pw_salt);
  if (!safeEqual(hash, u.pw_hash)) throw new HttpError(400, 'Current password is wrong') /* not 401: that means signed out */;
  const next = await hashPassword(str(c.body.next, { min: 8, max: 200, field: 'New password' }));
  const keep = await sha256Hex(c.user._token);
  await env_batch(c.env, [
    stmt(c.env, 'UPDATE users SET pw_hash=?, pw_salt=? WHERE id=?', next.hash, next.salt, c.user.id),
    stmt(c.env, 'DELETE FROM sessions WHERE user_id=? AND token_hash<>?', c.user.id, keep), // sign out other devices
  ]);
  return json({ ok: true });
});
const env_batch = (env, stmts) => env.DB.batch(stmts);

// "Send me this month's summary so far" - extra to the automatic one; it does not stop that from being sent.
route('POST', '/api/me/test-summary', async (c) => {
  const today = todayIL();
  const month = today.slice(0, 7);
  const u = await first(c.env, 'SELECT * FROM users WHERE id=?', c.user.id);
  const r = await sendUserSummary(c.env, u, month, today, { force: true, soFar: true });
  if (r.reason === 'no-email') throw new HttpError(400, 'Add your email address in Account first');
  if (r.reason === 'email-not-configured') throw new HttpError(503, 'Email sending is not set up on the server yet');
  if (!r.ok) throw new HttpError(502, 'Could not send the email');
  return json({ ok: true, month });
});

// ---- invites
route('GET', '/api/invites/:token', async (c) => {
  const inv = await first(c.env,
    `SELECT i.expires_at,l.name AS ledger_name,u.display_name AS inviter FROM invites i
       JOIN ledgers l ON l.id=i.ledger_id JOIN users u ON u.id=i.created_by WHERE i.token=?`, c.params.token);
  if (!inv || inv.expires_at < nowIso()) throw new HttpError(410, 'This invite link has expired');
  return json({ ledger_name: inv.ledger_name, inviter: inv.inviter });
}, { auth: false });

route('POST', '/api/invites/:token/accept', async (c) => {
  const ledgerId = await acceptInvite(c.env, c.params.token, c.user.id);
  return json({ ledger_id: ledgerId, ledgers: await userLedgers(c.env, c.user.id) });
});

// ---- ledgers
route('POST', '/api/ledgers', async (c) => {
  const id = await createLedger(c.env, c.user.id, str(c.body.name, { min: 1, max: 60, field: 'Name' }));
  return json({ id, ledgers: await userLedgers(c.env, c.user.id) });
});

route('PATCH', '/api/ledgers/:id', async (c) => {
  if (await requireMember(c.env, c.params.id, c.user.id) !== 'owner') throw new HttpError(403, 'Only the owner can rename this budget');
  await run(c.env, 'UPDATE ledgers SET name=? WHERE id=?', str(c.body.name, { min: 1, max: 60, field: 'Name' }), c.params.id);
  return json({ ledgers: await userLedgers(c.env, c.user.id) });
});

route('DELETE', '/api/ledgers/:id', async (c) => {
  if (await requireMember(c.env, c.params.id, c.user.id) !== 'owner') throw new HttpError(403, 'Only the owner can delete this budget');
  const id = c.params.id;
  await env_batch(c.env, [
    stmt(c.env, 'DELETE FROM defaults_applied WHERE default_id IN (SELECT id FROM defaults WHERE ledger_id=?)', id),
    stmt(c.env, 'DELETE FROM transactions WHERE ledger_id=?', id),
    stmt(c.env, 'DELETE FROM defaults WHERE ledger_id=?', id),
    stmt(c.env, 'DELETE FROM maaser_gives WHERE ledger_id=?', id),
    stmt(c.env, 'DELETE FROM maaser_rates WHERE ledger_id=?', id),
    stmt(c.env, 'DELETE FROM invites WHERE ledger_id=?', id),
    stmt(c.env, 'DELETE FROM members WHERE ledger_id=?', id),
    stmt(c.env, 'DELETE FROM categories WHERE ledger_id=? AND parent_id IS NOT NULL', id),
    stmt(c.env, 'DELETE FROM categories WHERE ledger_id=?', id),
    stmt(c.env, 'DELETE FROM ledgers WHERE id=?', id),
  ]);
  return json({ ledgers: await userLedgers(c.env, c.user.id) });
});

route('GET', '/api/ledgers/:id/members', async (c) => {
  const role = await requireMember(c.env, c.params.id, c.user.id);
  const members = await all(c.env,
    `SELECT u.id,u.display_name,u.username,m.role FROM members m JOIN users u ON u.id=m.user_id
      WHERE m.ledger_id=? ORDER BY m.joined_at`, c.params.id);
  const invites = await all(c.env, 'SELECT token,expires_at FROM invites WHERE ledger_id=? AND expires_at>? ORDER BY created_at DESC',
    c.params.id, nowIso());
  return json({ role, me: c.user.id, members, invites });
});

route('POST', '/api/ledgers/:id/invites', async (c) => {
  await requireMember(c.env, c.params.id, c.user.id);
  const token = randomToken(18);
  const expires = new Date(Date.now() + 14 * 864e5).toISOString();
  await run(c.env, 'INSERT INTO invites (token,ledger_id,created_by,created_at,expires_at) VALUES (?,?,?,?,?)',
    token, c.params.id, c.user.id, nowIso(), expires);
  return json({ token, expires_at: expires });
});

route('DELETE', '/api/ledgers/:id/invites/:token', async (c) => {
  await requireMember(c.env, c.params.id, c.user.id);
  await run(c.env, 'DELETE FROM invites WHERE token=? AND ledger_id=?', c.params.token, c.params.id);
  return json({ ok: true });
});

route('DELETE', '/api/ledgers/:id/members/:uid', async (c) => {
  const role = await requireMember(c.env, c.params.id, c.user.id);
  const self = c.params.uid === c.user.id;
  if (!self && role !== 'owner') throw new HttpError(403, 'Only the owner can remove people');
  const target = await first(c.env, 'SELECT role FROM members WHERE ledger_id=? AND user_id=?', c.params.id, c.params.uid);
  if (!target) throw new HttpError(404, 'Not a member');
  if (target.role === 'owner') throw new HttpError(400, 'The owner cannot leave. Delete the budget instead.');
  const stmts = [stmt(c.env, 'DELETE FROM members WHERE ledger_id=? AND user_id=?', c.params.id, c.params.uid)];
  // Someone who was removed may still have a link, so open links stop working too.
  if (!self) stmts.push(stmt(c.env, 'DELETE FROM invites WHERE ledger_id=?', c.params.id));
  await env_batch(c.env, stmts);
  return json({ ledgers: await userLedgers(c.env, c.user.id) });
});

// ---- categories
const catList = (env, ledgerId) =>
  all(env, 'SELECT id,name,parent_id,sort,archived FROM categories WHERE ledger_id=? ORDER BY sort,name', ledgerId);

route('GET', '/api/ledgers/:id/categories', async (c) => {
  await requireMember(c.env, c.params.id, c.user.id);
  return json({ categories: await catList(c.env, c.params.id) });
});

route('POST', '/api/ledgers/:id/categories', async (c) => {
  await requireMember(c.env, c.params.id, c.user.id);
  const name = str(c.body.name, { min: 1, max: 40, field: 'Name' });
  let parent = null;
  if (c.body.parent_id) {
    parent = await first(c.env, 'SELECT id,parent_id FROM categories WHERE id=? AND ledger_id=? AND archived=0', c.body.parent_id, c.params.id);
    if (!parent || parent.parent_id) throw new HttpError(400, 'Subcategories can only go under a main category');
  }
  const max = await first(c.env, 'SELECT COALESCE(MAX(sort),-1) AS m FROM categories WHERE ledger_id=? AND parent_id IS ?', c.params.id, parent ? parent.id : null);
  await run(c.env, 'INSERT INTO categories (id,ledger_id,name,parent_id,sort) VALUES (?,?,?,?,?)',
    uuid(), c.params.id, name, parent ? parent.id : null, max.m + 1);
  return json({ categories: await catList(c.env, c.params.id) });
});

route('PATCH', '/api/categories/:cid', async (c) => {
  const cat = await first(c.env, 'SELECT * FROM categories WHERE id=?', c.params.cid);
  if (!cat) throw new HttpError(404, 'Category not found');
  await requireMember(c.env, cat.ledger_id, c.user.id);
  const name = c.body.name !== undefined ? str(c.body.name, { min: 1, max: 40, field: 'Name' }) : cat.name;
  let parentId = cat.parent_id, sort = cat.sort;
  if (c.body.parent_id !== undefined) {
    parentId = c.body.parent_id || null;
    if (parentId) {
      const p = await first(c.env, 'SELECT id,parent_id FROM categories WHERE id=? AND ledger_id=? AND archived=0', parentId, cat.ledger_id);
      if (!p || p.parent_id || p.id === cat.id) throw new HttpError(400, 'Pick a main category to move it under');
      const kids = await first(c.env, 'SELECT COUNT(*) AS n FROM categories WHERE parent_id=? AND archived=0', cat.id);
      if (kids.n) throw new HttpError(400, `"${cat.name}" has subcategories. Move or remove them first.`);
    }
    if (parentId !== cat.parent_id) {
      const max = await first(c.env, 'SELECT COALESCE(MAX(sort),-1) AS m FROM categories WHERE ledger_id=? AND parent_id IS ?', cat.ledger_id, parentId);
      sort = max.m + 1;
    }
  }
  if (c.body.sort !== undefined) sort = Number(c.body.sort) | 0;
  const stmts = [stmt(c.env, 'UPDATE categories SET name=?, parent_id=?, sort=? WHERE id=?', name, parentId, sort, cat.id)];
  // Its removed subcategories move along, so their past spending still shows in reports.
  if (parentId && parentId !== cat.parent_id) stmts.push(stmt(c.env, 'UPDATE categories SET parent_id=? WHERE parent_id=?', parentId, cat.id));
  await env_batch(c.env, stmts);
  return json({ categories: await catList(c.env, cat.ledger_id) });
});

route('DELETE', '/api/categories/:cid', async (c) => {
  const cat = await first(c.env, 'SELECT * FROM categories WHERE id=?', c.params.cid);
  if (!cat) throw new HttpError(404, 'Category not found');
  await requireMember(c.env, cat.ledger_id, c.user.id);
  // Archive rather than delete so past spending keeps its category in reports.
  await env_batch(c.env, [
    stmt(c.env, 'DELETE FROM defaults WHERE category_id IN (SELECT id FROM categories WHERE id=? OR parent_id=?)', cat.id, cat.id),
    stmt(c.env, 'UPDATE categories SET archived=1 WHERE id=? OR parent_id=?', cat.id, cat.id),
  ]);
  return json({ categories: await catList(c.env, cat.ledger_id) });
});

// ---- transactions
route('GET', '/api/ledgers/:id/transactions', async (c) => {
  await requireMember(c.env, c.params.id, c.user.id);
  const from = dateStr(c.url.searchParams.get('from'), 'from');
  const to = dateStr(c.url.searchParams.get('to'), 'to');
  await ensureDefaults(c.env, c.params.id, todayIL().slice(0, 7));
  const rows = await all(c.env, `${txSelect} WHERE t.ledger_id=? AND t.date>=? AND t.date<=? ORDER BY t.date DESC, t.created_at DESC LIMIT 5000`,
    c.params.id, from, to);
  return json({ transactions: rows });
});

async function readTx(c, ledgerId, existing) {
  const b = c.body;
  const type = existing ? existing.type : oneOf(b.type, ['income', 'expense'], 'type');
  const amount = b.amount !== undefined || !existing ? amountToAgorot(b.amount) : existing.amount;
  // An older entry can still be edited as long as its date is left alone.
  const date = existing && (b.date === undefined || b.date === existing.date) ? existing.date : entryDate(b.date);
  const comment = b.comment !== undefined ? str(b.comment, { max: 200, field: 'Comment' }) : (existing ? existing.comment : '');
  let categoryId = null;
  if (type === 'expense') {
    categoryId = b.category_id !== undefined ? b.category_id : (existing ? existing.category_id : null);
    const cat = await checkCategory(c.env, ledgerId, categoryId);
    if (cat.archived && (!existing || existing.category_id !== categoryId)) throw new HttpError(400, 'That category was removed');
  }
  return { type, amount, date, comment, categoryId };
}

route('POST', '/api/ledgers/:id/transactions', async (c) => {
  await requireMember(c.env, c.params.id, c.user.id);
  const t = await readTx(c, c.params.id, null);
  const id = uuid();
  await run(c.env, `INSERT INTO transactions (id,ledger_id,type,amount,category_id,comment,date,created_by,created_at)
                    VALUES (?,?,?,?,?,?,?,?,?)`, id, c.params.id, t.type, t.amount, t.categoryId, t.comment, t.date, c.user.id, nowIso());
  return json({ transaction: await first(c.env, `${txSelect} WHERE t.id=?`, id) });
});

/** The error for an entry that is no longer there. Names who deleted it, but only to people in that budget. */
async function entryGone(env, id, userId) {
  const d = await first(env, `SELECT d.deleted_by,u.display_name FROM deleted_entries d JOIN users u ON u.id=d.deleted_by
    JOIN members m ON m.ledger_id=d.ledger_id AND m.user_id=? WHERE d.id=?`, userId, id);
  if (!d) return new HttpError(404, 'This entry was already deleted.');
  return new HttpError(404, `${d.deleted_by === userId ? 'You' : d.display_name} already deleted this entry.`);
}
const plain = (v) => (typeof v === 'string' || typeof v === 'number' ? v : null);

route('PATCH', '/api/transactions/:tid', async (c) => {
  const ex = await first(c.env, 'SELECT * FROM transactions WHERE id=?', c.params.tid);
  if (!ex) throw await entryGone(c.env, c.params.tid, c.user.id);
  await requireMember(c.env, ex.ledger_id, c.user.id);
  const t = await readTx(c, ex.ledger_id, ex);
  // `was` is the entry as this person saw it. If someone else changed it meanwhile, nothing is saved and they get to choose.
  const was = c.body.was && typeof c.body.was === 'object' ? c.body.was : ex;
  const saved = await run(c.env, `UPDATE transactions SET amount=?, category_id=?, comment=?, date=?, updated_by=?
    WHERE id=? AND amount=? AND category_id IS ? AND comment=? AND date=?`,
    t.amount, t.categoryId, t.comment, t.date, c.user.id, ex.id, ...[was.amount, was.category_id, was.comment, was.date].map(plain));
  const transaction = await first(c.env, `${txSelect} WHERE t.id=?`, ex.id);
  if (!transaction) throw await entryGone(c.env, ex.id, c.user.id);
  const asWanted = transaction.amount === t.amount && transaction.category_id === t.categoryId
    && transaction.comment === t.comment && transaction.date === t.date;
  if (!saved.meta.changes && !asWanted) {
    const who = transaction.updated_by === c.user.id ? 'You changed this entry somewhere else' : 'Someone else changed this entry';
    return json({ error: `${who} while you were editing it.`, transaction }, 409);
  }
  return json({ transaction });
});

route('DELETE', '/api/transactions/:tid', async (c) => {
  const ex = await first(c.env, 'SELECT ledger_id FROM transactions WHERE id=?', c.params.tid);
  if (!ex) throw await entryGone(c.env, c.params.tid, c.user.id);
  await requireMember(c.env, ex.ledger_id, c.user.id);
  const [, gone] = await env_batch(c.env, [
    stmt(c.env, `INSERT OR IGNORE INTO deleted_entries (id,ledger_id,deleted_by,deleted_at)
      SELECT id,ledger_id,?,? FROM transactions WHERE id=?`, c.user.id, nowIso(), c.params.tid),
    stmt(c.env, 'DELETE FROM transactions WHERE id=?', c.params.tid),
  ]);
  if (!gone.meta.changes) throw await entryGone(c.env, c.params.tid, c.user.id);
  return json({ ok: true });
});

// ---- default (recurring) income / expenses
const defaultsList = (env, ledgerId) =>
  all(env, 'SELECT id,type,category_id,amount,comment FROM defaults WHERE ledger_id=? ORDER BY type DESC, created_at', ledgerId);

route('GET', '/api/ledgers/:id/defaults', async (c) => {
  await requireMember(c.env, c.params.id, c.user.id);
  return json({ defaults: await defaultsList(c.env, c.params.id) });
});

async function readDefault(c, ledgerId, existing) {
  const b = c.body;
  const type = existing ? existing.type : oneOf(b.type, ['income', 'expense'], 'type');
  const amount = b.amount !== undefined || !existing ? amountToAgorot(b.amount) : existing.amount;
  const comment = b.comment !== undefined ? str(b.comment, { max: 100, field: 'Comment' }) : (existing ? existing.comment : '');
  let categoryId = null;
  if (type === 'expense') {
    categoryId = b.category_id !== undefined ? b.category_id : existing.category_id;
    const cat = await checkCategory(c.env, ledgerId, categoryId);
    if (cat.archived) throw new HttpError(400, 'That category was removed');
  }
  return { type, amount, comment, categoryId };
}

route('POST', '/api/ledgers/:id/defaults', async (c) => {
  await requireMember(c.env, c.params.id, c.user.id);
  const d = await readDefault(c, c.params.id, null);
  const month = todayIL().slice(0, 7);
  await run(c.env, 'INSERT INTO defaults (id,ledger_id,type,category_id,amount,comment,start_month,created_at) VALUES (?,?,?,?,?,?,?,?)',
    uuid(), c.params.id, d.type, d.categoryId, d.amount, d.comment, month, nowIso());
  await ensureDefaults(c.env, c.params.id, month); // counts for this month straight away
  return json({ defaults: await defaultsList(c.env, c.params.id) });
});

route('PATCH', '/api/defaults/:did', async (c) => {
  const ex = await first(c.env, 'SELECT * FROM defaults WHERE id=?', c.params.did);
  if (!ex) throw new HttpError(404, 'Not found');
  await requireMember(c.env, ex.ledger_id, c.user.id);
  const d = await readDefault(c, ex.ledger_id, ex);
  await run(c.env, 'UPDATE defaults SET amount=?, category_id=?, comment=? WHERE id=?', d.amount, d.categoryId, d.comment, ex.id);
  return json({ defaults: await defaultsList(c.env, ex.ledger_id) });
});

route('DELETE', '/api/defaults/:did', async (c) => {
  const ex = await first(c.env, 'SELECT * FROM defaults WHERE id=?', c.params.did);
  if (!ex) throw new HttpError(404, 'Not found');
  await requireMember(c.env, ex.ledger_id, c.user.id);
  await run(c.env, 'DELETE FROM defaults WHERE id=?', ex.id);
  return json({ defaults: await defaultsList(c.env, ex.ledger_id) });
});

// ---- maaser
async function maaserPayload(env, ledgerId) {
  const ledger = await first(env, 'SELECT created_at,maaser_enabled FROM ledgers WHERE id=?', ledgerId);
  await ensureDefaults(env, ledgerId, todayIL().slice(0, 7));
  const summary = await maaserFor(env, ledgerId, ledger.created_at, todayIL());
  const gives = await all(env,
    `SELECT g.id,g.amount,g.date,g.comment,u.display_name AS created_by_name FROM maaser_gives g
       LEFT JOIN users u ON u.id=g.created_by WHERE g.ledger_id=? ORDER BY g.date DESC, g.created_at DESC LIMIT 200`, ledgerId);
  return { maaser: summary, gives, enabled: !!ledger.maaser_enabled };
}

route('GET', '/api/ledgers/:id/maaser', async (c) => {
  await requireMember(c.env, c.params.id, c.user.id);
  return json(await maaserPayload(c.env, c.params.id));
});

// Maaser settings for a budget (shared by everyone in it): on/off and the percentage.
// A new % applies from this month on (earlier months keep theirs) unless apply_past is set.
route('PATCH', '/api/ledgers/:id/maaser', async (c) => {
  await requireMember(c.env, c.params.id, c.user.id);
  const b = c.body;
  if (b.enabled !== undefined) await run(c.env, 'UPDATE ledgers SET maaser_enabled=? WHERE id=?', b.enabled ? 1 : 0, c.params.id);
  if (b.pct !== undefined) {
    const pct = Number(b.pct);
    if (!Number.isInteger(pct) || pct < 1 || pct > 100) throw new HttpError(400, 'Percentage must be a whole number from 1 to 100');
    const month = todayIL().slice(0, 7);
    if (b.apply_past) {
      await env_batch(c.env, [
        stmt(c.env, 'DELETE FROM maaser_rates WHERE ledger_id=?', c.params.id),
        stmt(c.env, "INSERT INTO maaser_rates (ledger_id,from_month,pct) VALUES (?,'0000-01',?)", c.params.id, pct),
      ]);
    } else {
      await env_batch(c.env, [
        stmt(c.env, 'DELETE FROM maaser_rates WHERE ledger_id=? AND from_month>=?', c.params.id, month),
        stmt(c.env, 'INSERT INTO maaser_rates (ledger_id,from_month,pct) VALUES (?,?,?)', c.params.id, month, pct),
      ]);
    }
  }
  return json({ ...(await maaserPayload(c.env, c.params.id)), ledgers: await userLedgers(c.env, c.user.id) });
});

route('POST', '/api/ledgers/:id/maaser/gives', async (c) => {
  await requireMember(c.env, c.params.id, c.user.id);
  await run(c.env, 'INSERT INTO maaser_gives (id,ledger_id,amount,date,comment,created_by,created_at) VALUES (?,?,?,?,?,?,?)',
    uuid(), c.params.id, amountToAgorot(c.body.amount), entryDate(c.body.date), str(c.body.comment, { max: 200, field: 'Comment' }),
    c.user.id, nowIso());
  return json(await maaserPayload(c.env, c.params.id));
});

route('DELETE', '/api/maaser/gives/:gid', async (c) => {
  const g = await first(c.env, 'SELECT ledger_id FROM maaser_gives WHERE id=?', c.params.gid);
  if (!g) throw new HttpError(404, 'Not found');
  await requireMember(c.env, g.ledger_id, c.user.id);
  await run(c.env, 'DELETE FROM maaser_gives WHERE id=?', c.params.gid);
  return json(await maaserPayload(c.env, g.ledger_id));
});

// ---- is the app working? (used after every deployment)
route('GET', '/api/health', async () => json({ ok: true }), { auth: false });

// ---------------------------------------------------------------- entry points
async function handle(req, env) {
  const url = new URL(req.url);
  if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
  try {
    const mutating = !['GET', 'HEAD'].includes(req.method);
    if (mutating && !(req.headers.get('content-type') || '').includes('application/json')) {
      throw new HttpError(415, 'Expected JSON');
    }
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.re);
      if (!m) continue;
      const user = await authUser(req, env);
      if (r.auth && !user) throw new HttpError(401, 'Please sign in');
      let body = {};
      if (mutating) {
        try { body = (await req.json()) || {}; } catch { body = {}; }
        if (typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Bad request');
      }
      return await r.handler({ req, env, url, user, body, params: m.groups || {} });
    }
    throw new HttpError(404, 'Not found');
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.log('Unhandled error', e && e.stack || e);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
}

async function monthly(env) {
  const today = todayIL();
  const thisMonth = today.slice(0, 7);
  const prev = addMonths(thisMonth, -1);
  for (const l of await all(env, 'SELECT id FROM ledgers')) await ensureDefaults(env, l.id, thisMonth);
  const users = await all(env, "SELECT * FROM users WHERE email IS NOT NULL AND email<>'' AND email_summary=1");
  for (const u of users) {
    // Last month's, if today is the day they picked (default: the 1st), plus any recent one that failed to send.
    const months = new Set((await all(env, 'SELECT month FROM summary_log WHERE user_id=? AND sent_at=? AND month>=?',
      u.id, SEND_FAILED, addMonths(thisMonth, -2))).map((r) => r.month));
    if (isSummaryDay(u.email_day || 1, today)) months.add(prev);
    for (const month of months) {
      try {
        const r = await sendUserSummary(env, u, month, today);
        console.log('summary', u.username, month, r.reason || (r.ok ? 'sent' : 'failed'));
      } catch (e) { console.log('summary failed for', u.username, e && e.stack || e); }
    }
  }
}

export default {
  fetch: handle,
  scheduled: (event, env, ctx) => { ctx.waitUntil(monthly(env)); },
};
