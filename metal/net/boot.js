// Starting the network at boot, for the kernel's JavaScript dispatcher:
//
//   import { startNetwork } from './net/boot.js';
//   const net = startNetwork({ link, timers, config, say });
//   // then, for every received-frame event: net.onFrame(frame)
//   // and for host/core: platform.listen = net.listen,
//   // machine.dial = net.dial and machine.resolve = net.resolve
//
// Without settings the kernel asks DHCP for an address on its own link and
// makes no other network request. Boot settings (JSON from the boot
// configuration) can ask for more, which the QEMU boot test uses:
//   ping   an IPv4 address to send one echo request to
//   fetch  an http:// URL with an IPv4 host to GET once
//   serve  {port, bytes}: answer every HTTP request on port with a test pattern
// `say` gets one line per result, which the kernel logs as
// "WORS_METAL: net: <line>"; failures are status codes ("failed: 504 ...").

import { createStack } from './stack.js';
import { dhcp } from './dhcp.js';
import { fetch } from './http.js';
import { createResolver } from './dns.js';
import { formatIp, formatMac, parseIp, ascii, netError } from './wire.js';

export function startNetwork({ link, timers, config = {}, say = () => {}, log = () => {} }) {
  const stack = createStack({ link, timers, log });
  const ready = run(stack, timers, config, say).catch((e) => {
    say(`failed: ${(e && e.status) || 500} ${(e && e.message) || e}`);
    throw e;
  });
  ready.catch(() => {}); // reported above; callers may await it too
  /**
   * platform.listen for host/core (docs/host-hooks.md on js-host), over this
   * stack's TCP: conn has onData, write and close, as the hooks expect. There
   * is no loopback interface yet, so '127.0.0.1' listens on the card's
   * address too; QEMU's hostfwd reaches it from the host machine.
   */
  const listen = (host, port, onConnection) => stack.tcp.listen(port, onConnection);
  const resolve = createResolver(stack);
  /** machine.dial for host/core's CONNECT: a TCP connection out, to an address or a name. */
  async function dial(host, port) {
    if (host.includes(':')) throw netError(501, 'this network has no IPv6');
    let ip = parseIp(host);
    if (ip === null) {
      const [first] = await resolve(host);
      if (!first) throw netError(502, `${host} has no address`);
      ip = parseIp(first);
    }
    if (!reachable(ip)) throw netError(403, `${formatIp(ip)} isn't an address on a network`);
    return stack.tcp.connect(ip, port);
  }
  return { stack, onFrame: stack.onFrame, ready, listen, dial, resolve };
}

/** Not 0/8, loopback (the engine reaches the host directly), multicast or broadcast. */
export function reachable(ip) {
  const first = ip >>> 24;
  return first !== 0 && first !== 127 && first < 224;
}

/** FNV-1a, 32 bits: how the boot test checks a body without a hash library. */
export function fnv1a(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** The test pattern `serve` sends: byte i is (i * 7 + (i >>> 8)) & 255. */
export function pattern(length) {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (i * 7 + (i >>> 8)) & 0xff;
  return out;
}

const rate = (bytes, ms) => `${(bytes / 1024 / (Math.max(ms, 0.001) / 1000)).toFixed(0)} KB/s`;

function serve(stack, timers, say, { port, bytes }) {
  const body = pattern(bytes);
  stack.tcp.listen(port, (conn) => {
    let request = '';
    const started = timers.now();
    conn.onData = (chunk) => {
      if (chunk === null) return conn.close();
      request += String.fromCharCode.apply(null, chunk);
      if (!request.includes('\r\n\r\n')) return;
      conn.write(ascii(`HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: ${bytes}\r\nConnection: close\r\n\r\n`));
      conn.write(body);
      conn.close();
      const done = () => {
        if (conn.pending > 0) return timers.setTimeout(done, 5);
        const ms = timers.now() - started;
        say(`served ${bytes} bytes in ${ms.toFixed(0)} ms (${rate(bytes, ms)})`);
      };
      done();
    };
  });
}

async function run(stack, timers, config, say) {
  say(`card ${formatMac(stack.mac)}`);
  const lease = await dhcp(stack);
  say(`DHCP ${formatIp(lease.ip)} mask ${formatIp(lease.mask)} via ${formatIp(lease.gateway)}`);
  if (config.serve) serve(stack, timers, say, config.serve);
  if (config.ping) {
    const ms = await stack.ping(parseIp(config.ping));
    say(`ping ${config.ping} answered in ${ms.toFixed(1)} ms`);
  }
  if (config.fetch) {
    const started = timers.now();
    const res = await fetch(stack, config.fetch);
    const ms = timers.now() - started;
    say(`fetched ${config.fetch}: ${res.status}, ${res.body.length} bytes, fnv1a ${fnv1a(res.body)}, ${ms.toFixed(0)} ms (${rate(res.body.length, ms)})`);
  }
  say('ready');
  return lease;
}
