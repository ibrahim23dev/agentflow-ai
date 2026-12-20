const base = 'http://127.0.0.1:13021/api/v1';
const origin = 'http://localhost:3000';
export class Client {
  constructor(url = base) {
    this.base = url;
    this.jar = new Map();
    this.csrf = undefined;
    this.access = undefined;
  }
  clone() {
    const other = new Client(this.base);
    other.jar = new Map(this.jar);
    other.csrf = this.csrf;
    other.access = this.access;
    return other;
  }
  async send(
    path,
    {
      method = 'GET',
      body,
      withCsrf = true,
      requestOrigin = origin,
      headers = {},
      bearerOnly = false,
    } = {},
  ) {
    const outgoing = { ...headers };
    if (!bearerOnly && this.jar.size)
      outgoing.Cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (withCsrf && this.csrf && !bearerOnly) outgoing['X-CSRF-Token'] = this.csrf;
    if (requestOrigin) outgoing.Origin = requestOrigin;
    if (body !== undefined) outgoing['Content-Type'] = 'application/json';
    const response = await fetch(`${this.base}${path}`, {
      method,
      headers: outgoing,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15000),
    });
    const setCookies = response.headers.getSetCookie();
    if (!bearerOnly)
      for (const entry of setCookies) {
        const pair = entry.split(';')[0];
        const pos = pair.indexOf('=');
        const key = pair.slice(0, pos);
        const value = pair.slice(pos + 1);
        if (!value || /Max-Age=0/i.test(entry) || /Expires=Thu, 01 Jan 1970/i.test(entry))
          this.jar.delete(key);
        else this.jar.set(key, value);
      }
    const data = response.headers.get('content-type')?.includes('json')
      ? await response.json()
      : undefined;
    if (!bearerOnly && data?.data?.csrfToken) this.csrf = data.data.csrfToken;
    if (!bearerOnly && data?.data?.accessToken) this.access = data.data.accessToken;
    return { status: response.status, body: data, headers: response.headers, setCookies };
  }
}
