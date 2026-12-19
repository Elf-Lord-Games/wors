// DNS: a name's IPv4 addresses, asked over UDP of the servers DHCP gave the
// stack. For GET /_host/dns, which the browser engine uses (docs/host-api.md).
// Only A records, because the stack is IPv4 only. Answers are cached for their
// TTL, at most five minutes, and a name with no address for one minute.

import { u16, u32, put16, formatIp, netError } from './wire.js';

const A = 1, CNAME = 5, IN = 1;
const MAX_CACHE = 256;

/** Random bits: the query id and source port are what stop forged answers. */
function random16() {
  const c = globalThis.crypto;
  if (c && c.getRandomValues) return c.getRandomValues(new Uint16Array(1))[0];
  return Math.floor(Math.random() * 0x10000);
}

/** The question for `name`, type A, with recursion asked for. */
export function query(id, name) {
  const labels = name.split('.').filter(Boolean);
  const size = 12 + labels.reduce((n, l) => n + 1 + l.length, 0) + 1 + 4;
  const p = new Uint8Array(size);
  put16(p, 0, id);
  put16(p, 2, 0x0100);
  put16(p, 4, 1);
  let o = 12;
  for (const label of labels) {
    p[o++] = label.length;
    for (let i = 0; i < label.length; i++) p[o++] = label.charCodeAt(i);
  }
  p[o++] = 0;
  put16(p, o, A);
  put16(p, o + 2, IN);
  return p;
}

/** Reads a possibly compressed name at o. Returns [name, the offset after it]. */
function readName(p, o) {
  const labels = [];
  let end = -1;
  for (let jumps = 0; ; ) {
    if (o >= p.length) throw netError(502, 'the DNS answer is cut short');
    const len = p[o];
    if (len === 0) { o++; break; }
    if ((len & 0xc0) === 0xc0) {
      if (++jumps > 20 || o + 1 >= p.length) throw netError(502, 'the DNS answer loops');
      if (end < 0) end = o + 2;
      o = ((len & 0x3f) << 8) | p[o + 1];
      continue;
    }
    if (len > 63 || o + 1 + len > p.length) throw netError(502, 'the DNS answer is malformed');
    labels.push(String.fromCharCode(...p.subarray(o + 1, o + 1 + len)).toLowerCase());
    o += 1 + len;
  }
  return [labels.join('.'), end < 0 ? o : end];
}

/**
 * The answer to query `id` for `name`: {addresses, ttl}, or null if it isn't
 * an answer to that question. NXDOMAIN and no records are {addresses: []}.
 * Only addresses for the name, or for names it's an alias of, count.
 */
export function parseAnswer(p, id, name) {
  if (p.length < 12 || u16(p, 0) !== id || !(p[2] & 0x80)) return null;
  const rcode = p[3] & 0x0f;
  const questions = u16(p, 4), answers = u16(p, 6);
  let o = 12;
  for (let i = 0; i < questions; i++) {
    const [asked, next] = readName(p, o);
    if (asked !== name) return null;
    o = next + 4;
  }
  if (rcode === 3) return { addresses: [], ttl: 60 };
  if (rcode !== 0) throw netError(502, `the DNS server answered with error ${rcode}`);
  const names = new Set([name]);
  const addresses = [];
  let ttl = 300;
  for (let i = 0; i < answers; i++) {
    const [owner, next] = readName(p, o);
    if (next + 10 > p.length) throw netError(502, 'the DNS answer is cut short');
    const type = u16(p, next), cls = u16(p, next + 2), life = u32(p, next + 4), length = u16(p, next + 8);
    const data = next + 10;
    if (data + length > p.length) throw netError(502, 'the DNS answer is cut short');
    if (cls === IN && names.has(owner)) {
      if (type === CNAME) names.add(readName(p, data)[0]);
      else if (type === A && length === 4) {
        const address = formatIp(u32(p, data));
        if (!addresses.includes(address)) addresses.push(address);
        ttl = Math.min(ttl, life);
      }
    }
    o = data + length;
  }
  return { addresses, ttl: addresses.length ? ttl : 60 };
}

/** resolve(name) → Promise<[address]>, for the host's machine.resolve. */
export function createResolver(stack, { timeout = 2000, tries = 2 } = {}) {
  const { timers } = stack;
  const cache = new Map(); // name -> {addresses, until}
  const asking = new Map(); // name -> Promise

  function ask(server, name) {
    return new Promise((resolve, reject) => {
      const id = random16();
      let port, binding;
      for (let n = 0; !binding; n++) {
        port = 49152 + (random16() % 16384);
        try {
          binding = stack.udp.bind(port, (data, from) => {
            if (from.src !== server || from.srcPort !== 53) return;
            let answer;
            try {
              answer = parseAnswer(data, id, name);
            } catch (e) {
              finish();
              return reject(e);
            }
            if (!answer) return;
            finish();
            resolve(answer);
          });
        } catch (e) {
          if (n > 20) return reject(e);
        }
      }
      const timer = timers.setTimeout(() => {
        finish();
        reject(netError(504, `no answer from the DNS server ${formatIp(server)}`));
      }, timeout);
      function finish() {
        timers.clearTimeout(timer);
        binding.close();
      }
      stack.udp.send(server, 53, port, query(id, name));
    });
  }

  async function lookUp(name) {
    const servers = stack.config.dns || [];
    if (!stack.config.ip) throw netError(503, 'the network has no address yet');
    if (!servers.length) throw netError(503, 'the network gave no DNS server');
    let last;
    for (let round = 0; round < tries; round++) {
      for (const server of servers) {
        try {
          return await ask(server, name);
        } catch (e) {
          last = e;
        }
      }
    }
    throw last;
  }

  return async function resolve(name) {
    name = String(name).replace(/\.$/, '').toLowerCase();
    const now = timers.now();
    const hit = cache.get(name);
    if (hit && hit.until > now) return hit.addresses.slice();
    if (!asking.has(name)) {
      asking.set(name, lookUp(name).finally(() => asking.delete(name)));
    }
    const { addresses, ttl } = await asking.get(name);
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(name, { addresses, until: timers.now() + Math.min(ttl, 300) * 1000 });
    return addresses.slice();
  };
}
