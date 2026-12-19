// DNS (../dns.js) and the host hooks in ../boot.js, on the simulated network.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from './world.mjs';
import { parseIp as ip, u16, put16, put32, ascii, fromAscii } from '../wire.js';
import { query, parseAnswer, createResolver } from '../dns.js';
import { reachable } from '../boot.js';
import { dhcpServer } from './dhcp-server.mjs';

const label = (name) => name.split('.').flatMap((l) => [l.length, ...ascii(l)]).concat(0);

/** A reply to `q`: records are [owner (null = the question), type, ttl, data bytes]. */
function reply(q, records, { rcode = 0, id = u16(q, 0) } = {}) {
  const question = q.subarray(12);
  const parts = [];
  for (const [owner, type, ttl, data] of records) {
    const head = new Uint8Array(10);
    put16(head, 0, type);
    put16(head, 2, 1);
    put32(head, 4, ttl);
    put16(head, 8, data.length);
    parts.push(owner === null ? [0xc0, 12] : label(owner), [...head], [...data]);
  }
  const body = parts.flat();
  const p = new Uint8Array(12 + question.length + body.length);
  put16(p, 0, id);
  put16(p, 2, 0x8180 | rcode);
  put16(p, 4, 1);
  put16(p, 6, records.length);
  p.set(question, 12);
  p.set(body, 12 + question.length);
  return p;
}
const a = (text) => { const b = new Uint8Array(4); put32(b, 0, ip(text)); return b; };
const askedName = (q) => { const out = []; for (let o = 12; q[o]; o += q[o] + 1) out.push(fromAscii(q, o + 1, o + 1 + q[o])); return out.join('.'); };

/** A DNS server at `address`, answering from `zone`: name -> records, or a function. */
function dnsServer(world, index, address, zone) {
  const server = world.add(index, address);
  const asked = [];
  server.udp.bind(53, (q, from) => {
    const name = askedName(q);
    asked.push(name);
    const answer = typeof zone === 'function' ? zone(q, name) : zone[name] ? reply(q, zone[name]) : reply(q, [], { rcode: 3 });
    if (answer) server.udp.send(from.src, from.srcPort, 53, answer);
  });
  return { server, asked };
}

function client(world, servers = ['10.0.2.3']) {
  const stack = world.add(1, '10.0.2.15');
  stack.configure({ ip: ip('10.0.2.15'), mask: ip('255.255.255.0'), dns: servers.map(ip) });
  return stack;
}

async function settle(world, promise, ms = 20000) {
  let out = null;
  promise.then((v) => { out = { v }; }, (e) => { out = { e }; });
  await world.run(ms, () => out !== null);
  assert.ok(out, 'it never finished');
  if (out.e) throw out.e;
  return out.v;
}

describe('DNS messages', () => {
  it('asks for an A record, with recursion', () => {
    const q = query(0x1234, 'www.example.org');
    assert.equal(u16(q, 0), 0x1234);
    assert.equal(u16(q, 2), 0x0100);
    assert.equal(askedName(q), 'www.example.org');
    assert.deepEqual([...q.subarray(q.length - 4)], [0, 1, 0, 1]);
  });

  it('follows aliases, keeps only addresses for the name, and takes the shortest TTL', () => {
    const q = query(7, 'www.example.org');
    const r = reply(q, [
      [null, 5, 600, label('cdn.example.net')],
      ['cdn.example.net', 1, 120, a('93.184.215.14')],
      ['cdn.example.net', 1, 90, a('93.184.215.15')],
      ['evil.example', 1, 9999, a('6.6.6.6')],
    ]);
    assert.deepEqual(parseAnswer(r, 7, 'www.example.org'), { addresses: ['93.184.215.14', '93.184.215.15'], ttl: 90 });
  });

  it('ignores answers to other questions or other ids, and treats NXDOMAIN as no address', () => {
    const q = query(7, 'example.org');
    assert.equal(parseAnswer(reply(q, [[null, 1, 60, a('1.2.3.4')]]), 8, 'example.org'), null);
    assert.equal(parseAnswer(reply(q, [[null, 1, 60, a('1.2.3.4')]]), 7, 'other.org'), null);
    assert.equal(parseAnswer(q, 7, 'example.org'), null, 'a query is not an answer');
    assert.deepEqual(parseAnswer(reply(q, [], { rcode: 3 }), 7, 'example.org'), { addresses: [], ttl: 60 });
    assert.throws(() => parseAnswer(reply(q, [], { rcode: 2 }), 7, 'example.org'), { status: 502 });
  });

  it('refuses malformed answers instead of reading past them', () => {
    const q = query(7, 'example.org');
    const r = reply(q, [[null, 1, 60, a('1.2.3.4')]]);
    assert.throws(() => parseAnswer(r.subarray(0, r.length - 2), 7, 'example.org'), { status: 502 });
    const loop = reply(q, [[null, 5, 60, [0xc0, 12 + q.length - 12]]]);
    loop[12 + (q.length - 12)] = 0xc0; // a pointer to itself
    loop[12 + (q.length - 12) + 1] = 12 + (q.length - 12);
    assert.throws(() => parseAnswer(loop, 7, 'example.org'), { status: 502 });
  });
});

describe('resolving over the network', () => {
  it('asks the DHCP server, and caches the answer', async () => {
    const world = createWorld();
    const stack = client(world);
    const { asked } = dnsServer(world, 3, '10.0.2.3', { 'example.org': [[null, 1, 60, a('93.184.215.14')]] });
    const resolve = createResolver(stack);
    assert.deepEqual(await settle(world, resolve('Example.ORG.')), ['93.184.215.14']);
    assert.deepEqual(await settle(world, resolve('example.org')), ['93.184.215.14']);
    assert.deepEqual(asked, ['example.org']);
    assert.deepEqual(await settle(world, resolve('nowhere.example')), []);
  });

  it('asks once for many callers at the same time', async () => {
    const world = createWorld();
    const stack = client(world);
    const { asked } = dnsServer(world, 3, '10.0.2.3', { 'example.org': [[null, 1, 60, a('1.2.3.4')]] });
    const resolve = createResolver(stack);
    const all = await settle(world, Promise.all([resolve('example.org'), resolve('example.org'), resolve('example.org')]));
    assert.deepEqual(all, [['1.2.3.4'], ['1.2.3.4'], ['1.2.3.4']]);
    assert.equal(asked.length, 1);
  });

  it('ignores a forged answer with the wrong id, and tries the next server when one is silent', async () => {
    const world = createWorld();
    const stack = client(world, ['10.0.2.4', '10.0.2.3']);
    dnsServer(world, 4, '10.0.2.4', () => null);
    const { server } = dnsServer(world, 3, '10.0.2.3', (q) => {
      const forged = reply(q, [[null, 1, 60, a('6.6.6.6')]], { id: (u16(q, 0) + 1) & 0xffff });
      return forged; // sent first; the real answer follows below
    });
    const original = server.udp.send.bind(server.udp);
    server.udp.send = (dst, dstPort, srcPort, data) => {
      original(dst, dstPort, srcPort, data);
      const id = (u16(data, 0) - 1) & 0xffff;
      const real = new Uint8Array(data);
      put16(real, 0, id);
      real.set(a('1.2.3.4'), real.length - 4);
      original(dst, dstPort, srcPort, real);
    };
    const resolve = createResolver(stack, { timeout: 1000 });
    assert.deepEqual(await settle(world, resolve('example.org')), ['1.2.3.4']);
  });

  it('is 504 when no server answers, and 503 with no address or no server', async () => {
    const world = createWorld();
    const stack = client(world);
    dnsServer(world, 3, '10.0.2.3', () => null);
    await assert.rejects(settle(world, createResolver(stack, { timeout: 500 })('example.org')), { status: 504 });

    const bare = createWorld().add(1, '10.0.2.15');
    await assert.rejects(createResolver(bare)('example.org'), { status: 503 });
  });
});

describe('the host hooks', () => {
  it('dial reaches a name through DNS, and refuses loopback, multicast and IPv6', async () => {
    const world = createWorld();
    const net = world.boot(1);
    const gateway = world.add(2, '10.0.2.2');
    dhcpServer(gateway);
    dnsServer(world, 3, '10.0.2.3', { 'site.example': [[null, 1, 60, a('10.0.2.2')]] });
    gateway.tcp.listen(443, (conn) => {
      conn.onData = (chunk) => { if (chunk) conn.write(chunk); };
    });
    await settle(world, net.ready, 30000);

    const conn = await settle(world, net.dial('site.example', 443));
    const got = [];
    conn.onData = (chunk) => chunk && got.push(fromAscii(chunk));
    conn.write(ascii('ping'));
    await world.run(5000, () => got.length > 0);
    assert.deepEqual(got, ['ping']);

    await assert.rejects(net.dial('127.0.0.1', 8080), { status: 403 });
    await assert.rejects(net.dial('224.0.0.1', 80), { status: 403 });
    await assert.rejects(net.dial('::1', 80), { status: 501 });
    await assert.rejects(settle(world, net.dial('nowhere.example', 80)), { status: 502 });
  });

  it('only addresses on a network are reachable', () => {
    for (const [text, ok] of [['10.0.2.2', true], ['93.184.215.14', true], ['0.0.0.0', false], ['127.0.0.1', false], ['224.0.0.251', false], ['255.255.255.255', false]]) {
      assert.equal(reachable(ip(text)), ok, text);
    }
  });
});
