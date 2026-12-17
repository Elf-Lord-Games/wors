// A small Nostr relay for tests: NIP-01, and NIP-42 when asked. It runs on
// this computer, so no test depends on a public relay.
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { onCleanUp } from './machine.js';
import { tools } from './nostr.js';

const { verifyEvent } = tools;

/** Just enough of RFC 6455 to read: text messages, fragments, ping and close. */
function listen(socket, onText) {
  let buffer = Buffer.alloc(0), parts = [];
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const last = buffer[0] & 0x80, op = buffer[0] & 15;
      let n = buffer[1] & 127, at = 2;
      if (n === 126) { if (buffer.length < 4) return; n = buffer.readUInt16BE(2); at = 4; } else if (n === 127) { if (buffer.length < 10) return; n = Number(buffer.readBigUInt64BE(2)); at = 10; }
      if (buffer.length < at + 4 + n) return;
      const mask = buffer.subarray(at, at + 4), data = Buffer.from(buffer.subarray(at + 4, at + 4 + n));
      for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
      buffer = buffer.subarray(at + 4 + n);
      if (op === 8) { socket.end(Buffer.from([0x88, 0])); return; }
      if (op === 9) { socket.write(Buffer.concat([Buffer.from([0x8a, data.length]), data])); continue; }
      if (op > 2) continue;
      parts.push(data);
      if (last) { const text = Buffer.concat(parts).toString(); parts = []; onText(text); }
    }
  });
}
function frame(text) {
  const data = Buffer.from(text), n = data.length;
  let head;
  if (n < 126) head = Buffer.from([0x81, n]);
  else if (n < 65536) head = Buffer.from([0x81, 126, n >> 8, n & 255]);
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, data]);
}

const matches = (f, e) => (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey))
  && (!f.since || e.created_at >= f.since) && (!f.until || e.created_at <= f.until)
  && (!f['#p'] || e.tags.some((t) => t[0] === 'p' && f['#p'].includes(t[1])));

/**
 * options: `auth` makes it a relay that shows messages only to their owner,
 * `page` caps the answers to one question, and `accept(event)` may return a
 * refusal. The relay has `events`, `log` (what it was told) and `stop()`/`start()`.
 * `put(event)` hands an event straight to whoever is listening, checked or not.
 */
export async function startRelay(options = {}) {
  const relay = { events: [], log: [], sockets: new Set(), options, port: 0 };
  relay.put = (e) => { relay.events.push(e); for (const s of relay.sockets) s.tell(e); };

  function connection(socket) {
    const subs = new Map(), keys = new Set(), challenge = randomBytes(8).toString('hex');
    const say = (...m) => { if (!socket.destroyed) socket.write(frame(JSON.stringify(m))); };
    socket.tell = (e) => { for (const [id, filters] of subs) if (filters.some((f) => matches(f, e))) say('EVENT', id, e); };
    socket.on('error', () => {});
    socket.on('close', () => relay.sockets.delete(socket));
    relay.sockets.add(socket);
    if (options.auth) say('AUTH', challenge);
    listen(socket, (text) => {
      const [type, ...rest] = JSON.parse(text);
      relay.log.push({ type, rest, socket });
      if (type === 'AUTH') {
        const ok = verifyEvent(rest[0]) && rest[0].kind === 22242 && rest[0].tags.some((t) => t[0] === 'challenge' && t[1] === challenge);
        if (ok) keys.add(rest[0].pubkey);
        say('OK', rest[0].id, ok, ok ? '' : 'invalid: wrong challenge');
      } else if (type === 'EVENT') {
        const [e] = rest;
        const no = !verifyEvent(e) ? 'invalid: bad signature' : options.accept?.(e);
        if (no) { say('OK', e.id, false, no); return; }
        const had = relay.events.some((x) => x.id === e.id);
        say('OK', e.id, true, had ? 'duplicate: have it' : '');
        if (!had) relay.put(e);
      } else if (type === 'REQ') {
        const [id, ...filters] = rest;
        if (options.auth && filters.some((f) => f.kinds?.includes(1059) && !f['#p']?.every((k) => keys.has(k)))) { say('CLOSED', id, 'auth-required: these are private'); return; }
        subs.set(id, filters);
        const found = relay.events.filter((e) => filters.some((f) => matches(f, e))).sort((a, b) => b.created_at - a.created_at);
        for (const e of found.slice(0, Math.min(options.page || 500, filters[0].limit || 500))) say('EVENT', id, e);
        say('EOSE', id);
      } else if (type === 'CLOSE') subs.delete(rest[0]);
    });
  }

  let server;
  let up = false;
  relay.start = () => new Promise((resolve) => {
    server = http.createServer((q, s) => s.writeHead(426).end());
    server.on('upgrade', (q, socket) => {
      const accept = createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      connection(socket);
    });
    server.listen(relay.port, '127.0.0.1', () => { up = true; relay.port = server.address().port; relay.url = `ws://127.0.0.1:${relay.port}`; resolve(relay); });
  });
  relay.stop = () => new Promise((resolve) => { if (!up) { resolve(); return; } up = false; for (const s of relay.sockets) s.destroy(); server.close(() => resolve()); });
  onCleanUp(relay.stop);
  return relay.start();
}
