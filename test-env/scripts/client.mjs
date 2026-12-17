// A fake person's browser: keeps its own login cookie.
export class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  /** Returns { status, data } and never throws on an error status. */
  async raw(method, path, body) {
    const res = await fetch(this.base + path, {
      method,
      headers: { 'content-type': 'application/json', cookie: this.cookie },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) { const pair = sc.split(';')[0]; this.cookie = pair.endsWith('=') ? '' : pair; }
    return { status: res.status, data: await res.json().catch(() => null) };
  }
  /** Returns the data; throws if the request failed. */
  async call(method, path, body) {
    const { status, data } = await this.raw(method, path, body);
    if (status >= 400) throw new Error(`${method} ${path} -> ${status} ${JSON.stringify(data)}`);
    return data;
  }
}
