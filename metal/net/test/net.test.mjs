// node --test metal/net/test/
//
// The stack's unit tests: real frames over a simulated link, with a fake
// clock, so timeouts and retransmissions run in milliseconds.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, random, bytes } from './world.mjs';
import { checksum, parseIp, formatIp, u16, put16, put32, ascii, fromAscii, concat } from '../wire.js';
import { createTimers } from '../timers.js';
import { dhcp, parseReply } from '../dhcp.js';
import { fetch } from '../http.js';
import { createStack } from '../stack.js';
import { createKernel } from './kernel.mjs';
import { fnv1a, pattern } from '../boot.js';

const ip = parseIp;

describe('wire', () => {
  it('computes the RFC 1071 checksum', () => {
    const data = new Uint8Array([0x00, 0x01, 0xf2, 0x03, 0xf4, 0xf5, 0xf6, 0xf7]);
    assert.equal(checksum(data), ~0xddf2 & 0xffff);
    const odd = new Uint8Array([0x01, 0x02, 0x03]);
    assert.equal(checksum(odd), ~(0x0102 + 0x0300) & 0xffff);
  });

  it('parses and formats IPv4 addresses', () => {
    assert.equal(formatIp(ip('10.0.2.15')), '10.0.2.15');
    assert.equal(ip('255.255.255.255'), 0xffffffff);
    for (const bad of ['10.0.2', '10.0.2.256', 'a.b.c.d', '1.2.3.4.5']) assert.equal(ip(bad), null);
  });

  it('round-trips ASCII', () => {
    assert.equal(fromAscii(ascii('GET / HTTP/1.1')), 'GET / HTTP/1.1');
  });
});

describe('timers', () => {
  it('runs due timers in order and reports the next one', () => {
    let t = 0;
    const timers = createTimers(() => t);
    const ran = [];
    timers.setTimeout(() => ran.push('b'), 20);
    timers.setTimeout(() => ran.push('a'), 10);
    const c = timers.setTimeout(() => ran.push('c'), 15);
    timers.clearTimeout(c);
    assert.equal(timers.next(), 10);
    t = 25;
    assert.equal(timers.run(), 2);
    assert.deepEqual(ran, ['a', 'b']);
    assert.equal(timers.next(), -1);
  });
});

describe('ARP, IPv4 and ICMP', () => {
  it('resolves a neighbour and answers an echo', async () => {
    const world = createWorld();
    const a = world.add(1, '10.0.2.15');
    world.add(2, '10.0.2.2');
    let rtt = null;
    a.ping(ip('10.0.2.2')).then((ms) => { rtt = ms; });
    assert.ok(await world.run(5000, () => rtt !== null));
    assert.ok(rtt >= 0);
  });

  it('times out an echo nobody answers with 504', async () => {
    const world = createWorld();
    const a = world.add(1, '10.0.2.15');
    let error = null;
    a.ping(ip('10.0.2.99'), { timeout: 2000 }).catch((e) => { error = e; });
    await world.run(10000, () => error !== null);
    assert.equal(error.status, 504);
  });

  it('sends off-link traffic through the gateway', async () => {
    const world = createWorld();
    const a = world.add(1, '10.0.2.15', '10.0.2.2');
    const gateway = world.add(2, '10.0.2.2');
    const seen = [];
    gateway.udp.bind(9, () => {});
    const original = gateway.kernel.onFrame;
    gateway.kernel.onFrame = (frame) => {
      if (u16(frame, 12) === 0x0800) seen.push(formatIp(((frame[30] << 24) | (frame[31] << 16) | (frame[32] << 8) | frame[33]) >>> 0));
      original(frame);
    };
    a.udp.send(ip('93.184.216.34'), 9, 4000, ascii('hello'));
    await world.run(5000);
    assert.deepEqual(seen, ['93.184.216.34']); // addressed to the far host, delivered to the gateway's MAC
  });

  it('drops a packet with a bad IP checksum', async () => {
    const world = createWorld({ drop: () => false });
    const a = world.add(1, '10.0.2.15');
    const b = world.add(2, '10.0.2.2');
    let got = 0;
    b.udp.bind(7, () => got++);
    world.drop = (frame) => {
      if (u16(frame, 12) === 0x0800) frame[14 + 8] ^= 1; // corrupt the TTL, not the checksum
      return false;
    };
    a.udp.send(ip('10.0.2.2'), 7, 4000, ascii('x'));
    await world.run(5000);
    assert.equal(got, 0);
    assert.ok(b.stats.dropped >= 1);
  });
});

describe('UDP', () => {
  it('delivers datagrams to a bound port, with the sender', async () => {
    const world = createWorld();
    const a = world.add(1, '10.0.2.15');
    const b = world.add(2, '10.0.2.2');
    const got = [];
    b.udp.bind(5353, (data, from) => got.push([fromAscii(data), formatIp(from.src), from.srcPort]));
    a.udp.send(ip('10.0.2.2'), 5353, 40000, ascii('one'));
    a.udp.send(ip('10.0.2.2'), 5353, 40000, ascii('two'));
    await world.run(5000);
    assert.deepEqual(got, [['one', '10.0.2.15', 40000], ['two', '10.0.2.15', 40000]]);
  });
});

/** A DHCP server like QEMU's: it offers 10.0.2.15 behind 10.0.2.2. */
function dhcpServer(stack, { nakFirst = false } = {}) {
  let naked = !nakFirst;
  const log = [];
  stack.udp.bind(67, (data) => {
    const p = data;
    if (p[0] !== 1) return;
    const options = new Map();
    for (let i = 240; i < p.length;) {
      const code = p[i++];
      if (code === 255) break;
      if (code === 0) continue;
      const len = p[i++];
      options.set(code, p.subarray(i, i + len));
      i += len;
    }
    const type = options.get(53)[0];
    log.push(type);
    let replyType = type === 1 ? 2 : 5;
    if (type === 3 && !naked) {
      naked = true;
      replyType = 6;
    }
    const opts = [53, 1, replyType, 54, 4, 10, 0, 2, 2, 1, 4, 255, 255, 255, 0, 3, 4, 10, 0, 2, 2, 6, 4, 10, 0, 2, 3, 51, 4, 0, 1, 81, 128, 255];
    const reply = new Uint8Array(240 + opts.length);
    reply[0] = 2;
    reply[1] = 1;
    reply[2] = 6;
    reply.set(p.subarray(4, 8), 4);
    put32(reply, 16, ip('10.0.2.15'));
    reply.set(p.subarray(28, 34), 28);
    put32(reply, 236, 0x63825363);
    reply.set(opts, 240);
    stack.udp.send(0xffffffff, 68, 67, reply);
  });
  return log;
}

describe('DHCP', () => {
  it('takes an address, mask, router and DNS server', async () => {
    const world = createWorld();
    const a = world.add(1);
    const log = dhcpServer(world.add(2, '10.0.2.2'));
    let lease = null;
    dhcp(a).then((l) => { lease = l; });
    assert.ok(await world.run(20000, () => lease !== null));
    assert.deepEqual(log, [1, 3]);
    assert.equal(formatIp(a.config.ip), '10.0.2.15');
    assert.equal(formatIp(a.config.gateway), '10.0.2.2');
    assert.equal(formatIp(a.config.mask), '255.255.255.0');
    assert.deepEqual(a.config.dns.map(formatIp), ['10.0.2.3']);
    assert.equal(lease.seconds, 86400);
  });

  it('starts again after a NAK, and retries lost messages', async () => {
    const world = createWorld();
    const a = world.add(1);
    const log = dhcpServer(world.add(2, '10.0.2.2'), { nakFirst: true });
    let lost = 0;
    world.drop = (frame) => u16(frame, 12) === 0x0800 && frame[14 + 9] === 17 && u16(frame, 14 + 22) === 67 && lost++ === 0;
    let lease = null;
    dhcp(a).then((l) => { lease = l; });
    assert.ok(await world.run(30000, () => lease !== null));
    assert.deepEqual(log, [1, 3, 1, 3]);
  });

  it('gives up with 504 when no server answers', async () => {
    const world = createWorld();
    const a = world.add(1);
    let error = null;
    dhcp(a, { timeout: 5000 }).catch((e) => { error = e; });
    await world.run(10000, () => error !== null);
    assert.equal(error.status, 504);
    assert.equal(a.config.ip, 0);
  });

  it('ignores replies for another transaction', () => {
    assert.equal(parseReply(new Uint8Array(100)), null);
  });
});

/** Echo everything back, then close when the client does. */
function echoServer(stack, port = 7) {
  return stack.tcp.listen(port, (conn) => {
    conn.onData = (chunk) => (chunk === null ? conn.close() : conn.write(chunk));
  });
}

async function transfer(world, a, data, port = 7) {
  let conn = null;
  a.tcp.connect('10.0.2.2', port).then((c) => { conn = c; });
  assert.ok(await world.run(10000, () => conn !== null), 'connected');
  const received = [];
  let closed = false;
  conn.onData = (chunk) => (chunk === null ? (closed = true) : received.push(chunk));
  for (let i = 0; i < data.length; i += 10000) conn.write(data.subarray(i, i + 10000));
  conn.close();
  assert.ok(await world.run(600000, () => closed), 'the server closed');
  return concat(received);
}

describe('TCP', () => {
  it('connects, echoes 1 MB both ways, and closes', async () => {
    const world = createWorld();
    const a = world.add(1, '10.0.2.15');
    const b = world.add(2, '10.0.2.2');
    echoServer(b);
    const data = bytes(1024 * 1024);
    const echoed = await transfer(world, a, data);
    assert.equal(echoed.length, data.length);
    assert.deepEqual(echoed, data);
    await world.run(5000);
    assert.equal(a.tcp.connections.size, 0, 'TIME_WAIT ended');
    assert.equal(b.tcp.connections.size, 0);
    assert.equal(a.tcp.stats.retransmits, 0);
  });

  it('recovers from 10% loss in both directions', async () => {
    const next = random(42);
    const world = createWorld({ drop: (frame) => u16(frame, 12) === 0x0800 && next() < 0.1 });
    const a = world.add(1, '10.0.2.15');
    const b = world.add(2, '10.0.2.2');
    // ARP is not dropped by the rule above; only IP packets are.
    echoServer(b);
    const data = bytes(200 * 1024, 3);
    const echoed = await transfer(world, a, data);
    assert.deepEqual(echoed, data);
    assert.ok(a.tcp.stats.retransmits + b.tcp.stats.retransmits > 0);
    assert.ok(world.dropped > 10);
  });

  it('delivers every byte at 20% loss, over 12 different loss patterns', async () => {
    for (let seed = 1; seed <= 12; seed++) {
      const next = random(seed);
      const world = createWorld({ drop: (frame) => u16(frame, 12) === 0x0800 && next() < 0.2 });
      const a = world.add(1, '10.0.2.15');
      echoServer(world.add(2, '10.0.2.2'));
      const data = bytes(30000 + seed * 977, seed);
      assert.deepEqual(await transfer(world, a, data), data, `seed ${seed}`);
    }
  });

  it('recovers a lost segment in the middle of a burst', async () => {
    const world = createWorld();
    const a = world.add(1, '10.0.2.15');
    const b = world.add(2, '10.0.2.2');
    echoServer(b);
    let held = null;
    let count = 0;
    world.drop = (frame, from) => {
      // Lose the 5th data-carrying segment from a.
      if (from === a && u16(frame, 12) === 0x0800 && frame[23] === 6 && frame.length > 60 && ++count === 5) {
        held = frame;
        return true;
      }
      return false;
    };
    const data = bytes(100 * 1024, 9);
    const echoed = await transfer(world, a, data);
    assert.deepEqual(echoed, data);
    assert.ok(held);
  });

  it('refuses a connection to a closed port with 502', async () => {
    const world = createWorld();
    const a = world.add(1, '10.0.2.15');
    world.add(2, '10.0.2.2');
    let error = null;
    a.tcp.connect('10.0.2.2', 81).catch((e) => { error = e; });
    await world.run(5000, () => error !== null);
    assert.equal(error.status, 502);
  });

  it('gives up on a host that never answers with 504', async () => {
    const world = createWorld({ drop: (frame) => u16(frame, 12) === 0x0800 });
    const a = world.add(1, '10.0.2.15');
    world.add(2, '10.0.2.2');
    let error = null;
    a.tcp.connect('10.0.2.2', 80).catch((e) => { error = e; });
    await world.run(300000, () => error !== null);
    assert.equal(error.status, 504);
    assert.equal(a.tcp.connections.size, 0);
  });

  it('tells the application when the peer resets', async () => {
    const world = createWorld();
    const a = world.add(1, '10.0.2.15');
    const b = world.add(2, '10.0.2.2');
    b.tcp.listen(7, (conn) => conn.abort());
    let conn = null;
    a.tcp.connect('10.0.2.2', 7).then((c) => { conn = c; });
    await world.run(5000, () => conn !== null);
    let ended = false;
    conn.onData = (chunk) => { if (chunk === null) ended = true; };
    await world.run(5000, () => ended);
    assert.ok(ended);
    assert.equal(conn.write(ascii('x')), false);
  });

  it('holds data while paused, shuts the window, and delivers all of it in order on resume', async () => {
    const world = createWorld();
    const a = world.add(1, '10.0.2.15');
    const b = world.add(2, '10.0.2.2');
    let server = null;
    b.tcp.listen(80, (c) => { server = c; });
    let conn = null;
    a.tcp.connect('10.0.2.2', 80).then((c) => { conn = c; });
    assert.ok(await world.run(10000, () => conn !== null && server !== null), 'connected');
    const received = [];
    let closed = false;
    conn.onData = (chunk) => (chunk === null ? (closed = true) : received.push(chunk));
    conn.pause();
    const data = bytes(200 * 1024);
    server.write(data);
    server.close();
    await world.run(20000);
    assert.equal(received.length, 0, 'nothing is delivered while paused');
    assert.ok(conn.heldBytes > 0 && conn.heldBytes <= 0xffff, `at most one window is held (${conn.heldBytes})`);
    assert.ok(!closed, 'the close waits behind the held data');
    conn.resume();
    assert.ok(await world.run(120000, () => closed), 'the rest arrives, then the close');
    assert.deepEqual(concat(received), data);
  });

  it('never has more unacknowledged data out than the peer allows', async () => {
    // A hand-made peer: it answers the SYN with a 2000-byte window and MSS 500,
    // and never acknowledges data, so the sender must stop at 2000 bytes.
    let t = 0;
    const timers = createTimers(() => t);
    const sent = [];
    const { createStack } = await import('../stack.js');
    const a = createStack({ link: { mac: () => new Uint8Array([2, 0, 0, 0, 0, 1]), sendFrame: (f) => sent.push(f.slice()) > 0 }, timers });
    a.configure({ ip: ip('10.0.2.15'), mask: ip('255.255.255.0') });
    const peerMac = new Uint8Array([2, 0, 0, 0, 0, 2]);
    const arpReply = new Uint8Array(42);
    arpReply.set(a.mac, 0);
    arpReply.set(peerMac, 6);
    put16(arpReply, 12, 0x0806);
    put16(arpReply, 14, 1);
    put16(arpReply, 16, 0x0800);
    arpReply[18] = 6;
    arpReply[19] = 4;
    put16(arpReply, 20, 2);
    arpReply.set(peerMac, 22);
    put32(arpReply, 28, ip('10.0.2.2'));
    arpReply.set(a.mac, 32);
    put32(arpReply, 38, ip('10.0.2.15'));
    a.onFrame(arpReply);
    let conn = null;
    a.tcp.connect('10.0.2.2', 80).then((c) => { conn = c; });
    const syn = sent.at(-1).subarray(34);
    const synSeq = ((syn[4] << 24) | (syn[5] << 16) | (syn[6] << 8) | syn[7]) >>> 0;
    const port = u16(syn, 0);
    // Build the SYN-ACK.
    const seg = new Uint8Array(24);
    put16(seg, 0, 80);
    put16(seg, 2, port);
    put32(seg, 4, 1000);
    put32(seg, 8, (synSeq + 1) >>> 0);
    seg[12] = 6 << 4;
    seg[13] = 0x12;
    put16(seg, 14, 2000);
    seg[20] = 2;
    seg[21] = 4;
    put16(seg, 22, 500);
    const { pseudoSum } = await import('../wire.js');
    put16(seg, 16, checksum(seg, 0, seg.length, pseudoSum(ip('10.0.2.2'), ip('10.0.2.15'), 6, seg.length)));
    const packet = new Uint8Array(20 + seg.length);
    packet[0] = 0x45;
    put16(packet, 2, packet.length);
    packet[8] = 64;
    packet[9] = 6;
    put32(packet, 12, ip('10.0.2.2'));
    put32(packet, 16, ip('10.0.2.15'));
    put16(packet, 10, checksum(packet, 0, 20));
    packet.set(seg, 20);
    const frame = new Uint8Array(14 + packet.length);
    frame.set(a.mac, 0);
    frame.set(peerMac, 6);
    put16(frame, 12, 0x0800);
    frame.set(packet, 14);
    a.onFrame(frame);
    await new Promise((r) => setImmediate(r));
    assert.ok(conn);
    sent.length = 0;
    conn.write(bytes(10000));
    const dataBytes = sent.reduce((n, f) => n + (f.length - 14 - 20 - 20), 0);
    assert.equal(dataBytes, 2000);
    assert.ok(sent.every((f) => f.length - 54 <= 500), 'segments respect the MSS');
  });
});

describe('fetch', () => {
  function httpServer(stack, respond) {
    stack.tcp.listen(80, (conn) => {
      let request = '';
      conn.onData = (chunk) => {
        if (chunk === null) return conn.close();
        request += fromAscii(chunk);
        if (request.includes('\r\n\r\n')) {
          for (const part of respond(request)) conn.write(typeof part === 'string' ? ascii(part) : part);
          conn.close();
        }
      };
    });
  }

  it('gets a body with Content-Length', async () => {
    const world = createWorld();
    const a = world.add(1, '10.0.2.15');
    const body = bytes(300 * 1024, 5);
    let seen = '';
    httpServer(world.add(2, '10.0.2.2'), (req) => {
      seen = req;
      return [`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nContent-Type: application/octet-stream\r\n\r\n`, body];
    });
    let res = null;
    fetch(a, 'http://10.0.2.2/file.bin').then((r) => { res = r; });
    assert.ok(await world.run(60000, () => res !== null));
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/octet-stream');
    assert.deepEqual(res.body, body);
    assert.match(seen, /^GET \/file\.bin HTTP\/1\.1\r\nHost: 10\.0\.2\.2\r\n/);
  });

  it('decodes a chunked body', async () => {
    const world = createWorld();
    const a = world.add(1, '10.0.2.15');
    httpServer(world.add(2, '10.0.2.2'), () => ['HTTP/1.1 404 Not Found\r\nTransfer-Encoding: chunked\r\n\r\n', '5\r\nhello\r\n7;x=y\r\n, world\r\n0\r\n\r\n']);
    let res = null;
    fetch(a, 'http://10.0.2.2/missing').then((r) => { res = r; });
    assert.ok(await world.run(10000, () => res !== null));
    assert.equal(res.status, 404);
    assert.equal(fromAscii(res.body), 'hello, world');
  });

  it('says why it cannot fetch https or a host name', async () => {
    const world = createWorld();
    const a = world.add(1, '10.0.2.15');
    await assert.rejects(fetch(a, 'https://example.com/'), (e) => e.status === 501);
    await assert.rejects(fetch(a, 'http://example.com/'), (e) => e.status === 400);
  });
});

describe('the kernel link', () => {
  it('keeps every byte when the receive queue overflows, and counts the drops', async () => {
    const world = createWorld({ rxCapacity: 4 });
    const a = world.add(1, '10.0.2.15');
    const b = world.add(2, '10.0.2.2');
    echoServer(b);
    const data = bytes(200 * 1024, 5);
    assert.deepEqual(await transfer(world, a, data), data);
    assert.ok(a.kernel.link.counters().rxDropped + b.kernel.link.counters().rxDropped > 0, 'frames were dropped');
  });

  it('keeps every byte when sendFrame says the transmit queue is full', async () => {
    const world = createWorld({ txCapacity: 2, txPerTurn: 1 });
    const a = world.add(1, '10.0.2.15');
    const b = world.add(2, '10.0.2.2');
    echoServer(b);
    const data = bytes(100 * 1024, 6);
    assert.deepEqual(await transfer(world, a, data), data);
    assert.ok(a.kernel.link.counters().txFull > 0);
    assert.equal(a.stats.txFull, a.kernel.link.counters().txFull);
  });

  it('owns each frame: the kernel copies on the way in and out', () => {
    const kernel = createKernel({ mac: new Uint8Array(6) });
    const sent = new Uint8Array(60).fill(1);
    kernel.link.sendFrame(sent);
    sent.fill(2);
    assert.equal(kernel.takeTransmitted()[0][0], 1);
    const got = [];
    kernel.onFrame = (frame) => got.push(frame);
    const wire = new Uint8Array(60).fill(3);
    kernel.deliver(wire);
    wire.fill(4);
    kernel.dispatchFrame();
    assert.equal(got[0][0], 3);
  });

  it('throws 503 without a card', () => {
    const kernel = createKernel({ mac: new Uint8Array(6) });
    kernel.present = false;
    assert.throws(() => createStack({ link: kernel.link, timers: createTimers(() => 0) }), (e) => e.status === 503);
  });
});

describe('boot', () => {
  it('takes a lease and makes no other request without settings', async () => {
    const world = createWorld();
    const said = [];
    const net = world.boot(1, { say: (line) => said.push(line) });
    const server = world.add(2, '10.0.2.2');
    dhcpServer(server);
    const before = world.delivered;
    let lease = null;
    net.ready.then((l) => { lease = l; });
    assert.ok(await world.run(20000, () => lease !== null));
    assert.deepEqual(said, ['card 52:54:00:12:34:01', 'DHCP 10.0.2.15 mask 255.255.255.0 via 10.0.2.2', 'ready']);
    assert.ok(world.delivered > before);
    assert.equal(server.tcp.connections.size, 0);
  });

  it('pings, fetches and serves as the boot settings ask', async () => {
    const world = createWorld();
    const said = [];
    const blob = bytes(50000, 8);
    const net = world.boot(1, {
      say: (line) => said.push(line),
      config: { ping: '10.0.2.2', fetch: 'http://10.0.2.2:8000/blob', serve: { port: 8081, bytes: 40000 } },
    });
    const host = world.add(2, '10.0.2.2');
    dhcpServer(host);
    host.tcp.listen(8000, (conn) => {
      conn.onData = (chunk) => {
        if (chunk === null) return conn.close();
        conn.write(ascii(`HTTP/1.1 200 OK\r\nContent-Length: ${blob.length}\r\n\r\n`));
        conn.write(blob);
        conn.close();
      };
    });
    let done = false;
    net.ready.then(() => { done = true; });
    assert.ok(await world.run(30000, () => done));
    assert.ok(said.some((l) => l.startsWith('ping 10.0.2.2 answered in ')));
    assert.ok(said.some((l) => l.startsWith(`fetched http://10.0.2.2:8000/blob: 200, 50000 bytes, fnv1a ${fnv1a(blob)}, `)));

    let conn = null;
    host.tcp.connect('10.0.2.15', 8081).then((c) => { conn = c; });
    assert.ok(await world.run(10000, () => conn !== null));
    const parts = [];
    let closed = false;
    conn.onData = (chunk) => (chunk === null ? (closed = true) : parts.push(chunk));
    conn.write(ascii('GET /pattern HTTP/1.1\r\n\r\n'));
    assert.ok(await world.run(30000, () => closed && said.some((l) => l.startsWith('served 40000 bytes'))));
    const response = concat(parts);
    assert.deepEqual(response.subarray(response.length - 40000), pattern(40000));
  });

  it('serves host/core-style connections through listen()', async () => {
    const world = createWorld();
    const net = world.boot(1);
    const client = world.add(2, '10.0.2.2');
    dhcpServer(client);
    let ready = false;
    net.ready.then(() => { ready = true; });
    assert.ok(await world.run(20000, () => ready));
    net.listen('127.0.0.1', 8765, (conn) => {
      let request = '';
      conn.onData = (chunk) => {
        if (chunk === null) return;
        request += fromAscii(chunk);
        if (!request.endsWith('\r\n\r\n')) return;
        conn.write(ascii('HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nWOrS'));
        conn.close();
      };
    });
    let res = null;
    fetch(client, 'http://10.0.2.15:8765/_host/system').then((r) => { res = r; });
    assert.ok(await world.run(20000, () => res !== null));
    assert.equal(res.status, 200);
    assert.equal(fromAscii(res.body), 'WOrS');
  });

  it('reports a failure as a status code', async () => {
    const world = createWorld();
    const said = [];
    const net = world.boot(1, { say: (line) => said.push(line) });
    let failed = null;
    net.ready.catch((e) => { failed = e; });
    await world.run(120000, () => failed !== null);
    assert.equal(failed.status, 504);
    assert.match(said.at(-1), /^failed: 504 /);
  });
});
