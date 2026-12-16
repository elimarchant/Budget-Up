// Small helpers: responses, errors, crypto, validation, dates.

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });

export const uuid = () => crypto.randomUUID();
export const nowIso = () => new Date().toISOString();

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function randomToken(bytes = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Workers' WebCrypto caps PBKDF2 at 100,000 iterations.
const PBKDF2_ITERATIONS = 100000;

export async function hashPassword(password, saltB64) {
  const salt = saltB64 ? unb64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS }, key, 256);
  return { hash: b64(bits), salt: b64(salt) };
}

/** Random 6-digit one-time code, e.g. "042917". */
export function randomOtp() {
  return String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
}

/** What we store instead of the code itself (tied to the user so codes can't be swapped). */
export const otpHash = (userId, code) => sha256Hex(`${userId}:${code}`);

export function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- validation ----------
export function str(v, { max = 200, min = 0, field = 'value' } = {}) {
  if (v == null) v = '';
  if (typeof v !== 'string') throw new HttpError(400, `${field} must be text`);
  const s = v.trim();
  if (s.length < min) throw new HttpError(400, s && min > 1 ? `${field} must be at least ${min} characters` : `${field} is required`);
  if (s.length > max) throw new HttpError(400, `${field} is too long`);
  return s;
}

/** Shekels (number, "12.50", "1,234.50" or "12,50") -> integer agorot. */
export function amountToAgorot(v) {
  let n = v;
  if (typeof v === 'string') {
    let s = v.trim();
    if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.'); // comma used as the decimal point
    else if (/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(s)) s = s.replace(/,/g, ''); // thousands separators
    n = Number(s); // any other comma is not a number
  }
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new HttpError(400, 'Enter a valid amount');
  const agorot = Math.round(n * 100);
  if (agorot <= 0) throw new HttpError(400, 'Amount must be more than zero');
  if (agorot > 100_000_000_00) throw new HttpError(400, 'Amount is too large');
  return agorot;
}

export function dateStr(v, field = 'date') {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new HttpError(400, `Invalid ${field}`);
  const d = new Date(v + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new HttpError(400, `Invalid ${field}`);
  return v;
}

/** Date of an entry: nothing before 2026, which catches typos like year 0026. */
export function entryDate(v) {
  if (dateStr(v) < '2026-01-01') throw new HttpError(400, 'The date must be in 2026 or later');
  return v;
}

export function monthStr(v) {
  if (typeof v !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) throw new HttpError(400, 'Invalid month');
  return v;
}

export function oneOf(v, allowed, field = 'value') {
  if (!allowed.includes(v)) throw new HttpError(400, `Invalid ${field}`);
  return v;
}

export function validEmail(v, { required = false } = {}) {
  const s = str(v, { max: 254, field: 'Email' });
  if (!s) {
    if (required) throw new HttpError(400, 'Email is required (it is used to recover your password)');
    return '';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new HttpError(400, 'That email address does not look right');
  return s;
}

// ---------- time (the app is for Israel) ----------
export const TZ = 'Asia/Jerusalem';

/** Today's date in Israel as YYYY-MM-DD. */
export function todayIL(now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone: TZ });
}
