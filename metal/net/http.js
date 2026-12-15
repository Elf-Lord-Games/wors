// fetch() for the stack: HTTP/1.1 over TCP to an IPv4 address, one request
// per connection. No DNS and no TLS yet, so https:// is 501 and a host name
// is 400. Errors carry HTTP statuses: 502 when the server misbehaves, 504
// when it is too slow.

import { ascii, fromAscii, concat, netError } from './wire.js';

const CRLF = [13, 10, 13, 10];

function parseUrl(url) {
  const m = /^([a-z]+):\/\/([^/:?#]+)(?::(\d+))?([^#]*)/i.exec(url);
  if (!m) throw netError(400, `${url} isn't a URL`);
  if (m[1].toLowerCase() === 'https') throw netError(501, 'this kernel has no TLS yet, so it can only fetch http:// URLs');
  if (m[1].toLowerCase() !== 'http') throw netError(400, `${m[1]}: isn't HTTP`);
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(m[2])) throw netError(400, `${m[2]} isn't an IPv4 address; this kernel has no DNS yet`);
  return { host: m[2], port: m[3] ? Number(m[3]) : 80, path: m[4] || '/' };
}

function indexOfCrlf2(bytes) {
  outer: for (let i = 0; i + 3 < bytes.length; i++) {
    for (let j = 0; j < 4; j++) if (bytes[i + j] !== CRLF[j]) continue outer;
    return i;
  }
  return -1;
}

function dechunk(body) {
  const parts = [];
  let at = 0;
  for (;;) {
    let end = at;
    while (end + 1 < body.length && !(body[end] === 13 && body[end + 1] === 10)) end++;
    if (end + 1 >= body.length) throw netError(502, 'the chunked body ended early');
    const size = parseInt(fromAscii(body, at, end).split(';')[0].trim(), 16);
    if (!Number.isFinite(size)) throw netError(502, 'a bad chunk size');
    at = end + 2;
    if (size === 0) return concat(parts);
    if (at + size > body.length) throw netError(502, 'the chunked body ended early');
    parts.push(body.subarray(at, at + size));
    at += size + 2;
  }
}

export async function fetch(stack, url, { method = 'GET', headers = {}, body = null, maxBytes = 64 * 1024 * 1024, timeout = 30000 } = {}) {
  const { host, port, path } = parseUrl(url);
  const { timers } = stack;
  const lines = [`${method} ${path} HTTP/1.1`, `Host: ${host}${port === 80 ? '' : `:${port}`}`,
    'User-Agent: WOrS-metal', 'Accept: */*', 'Connection: close'];
  for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
  if (body) lines.push(`Content-Length: ${body.length}`);

  const conn = await stack.tcp.connect(host, port);
  const raw = await new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const timer = timers.setTimeout(() => {
      conn.abort();
      reject(netError(504, `${url} took longer than ${timeout} ms`));
    }, timeout);
    conn.onData = (chunk) => {
      if (chunk === null) {
        timers.clearTimeout(timer);
        conn.close();
        return resolve(concat(chunks));
      }
      total += chunk.length;
      if (total > maxBytes) {
        timers.clearTimeout(timer);
        conn.abort();
        return reject(netError(502, `${url} is larger than ${maxBytes} bytes`));
      }
      chunks.push(chunk);
    };
    conn.write(ascii(lines.join('\r\n') + '\r\n\r\n'));
    if (body) conn.write(body);
  });

  const end = indexOfCrlf2(raw);
  if (end < 0) throw netError(502, `${url} sent no complete HTTP header`);
  const head = fromAscii(raw, 0, end).split('\r\n');
  const status = /^HTTP\/1\.[01] (\d{3})(?: (.*))?$/.exec(head[0]);
  if (!status) throw netError(502, `${url} didn't answer with HTTP`);
  const responseHeaders = {};
  for (const line of head.slice(1)) {
    const colon = line.indexOf(':');
    if (colon > 0) responseHeaders[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  let content = raw.subarray(end + 4);
  if (/\bchunked\b/i.test(responseHeaders['transfer-encoding'] || '')) {
    content = dechunk(content);
  } else if ('content-length' in responseHeaders) {
    const length = Number(responseHeaders['content-length']);
    if (!(length >= 0) || content.length < length) throw netError(502, `${url} ended after ${content.length} of ${length} bytes`);
    content = content.subarray(0, length);
  }
  return { status: Number(status[1]), statusText: status[2] || '', headers: responseHeaders, body: content };
}
