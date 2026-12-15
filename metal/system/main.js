// The WOrS kernel's JavaScript system. The kernel calls step() whenever it is
// idle and sleeps for as long as step() says, so this module is the event
// loop: it takes frames from the network card, runs timers, and lets promises
// settle (the kernel runs the job queue around each step).
//
// Native code only moves frames and keeps time (wors:metal). The network
// stack above the wire is ../net/, plain JavaScript that also runs under Node.
//
// Settings come from the boot configuration (QEMU's fw_cfg file
// opt/wors/config, JSON). Without one, the kernel asks DHCP for an address on
// its own link and makes no other network request.

import * as metal from 'wors:metal';
import { createTimers } from '../net/timers.js';
import { createStack } from '../net/stack.js';
import { dhcp } from '../net/dhcp.js';
import { fetch } from '../net/http.js';
import { formatIp, formatMac, parseIp, ascii } from '../net/wire.js';

// Keep polling the card this long after the last frame instead of sleeping
// until the next 10 ms timer tick: a busy connection would stall otherwise.
const BUSY_MS = 20;
const FRAMES_PER_STEP = 64;

export const timers = createTimers(() => metal.now());
const log = (text) => metal.log(`wors: ${text}`);
/** Serial markers the boot test reads: "WORS_METAL: net: ...". */
const say = (text) => metal.log(`WORS_METAL: net: ${text}`);
const failure = (e) => `${(e && e.status) || 500} ${(e && e.message) || e}`;

let config = {};
try {
  config = JSON.parse(metal.config() || '{}');
} catch (e) {
  log(`400 the boot settings aren't JSON: ${e.message}`);
}

const mac = metal.netMac();
export const stack = mac ? createStack({ mac, send: (frame) => metal.netSend(frame), timers, log }) : null;
const frame = new Uint8Array(1514);
let lastFrameAt = -Infinity;

export function step() {
  let frames = 0;
  if (stack) {
    for (; frames < FRAMES_PER_STEP; frames++) {
      const length = metal.netReceive(frame);
      if (!length) break;
      stack.receive(frame.subarray(0, length));
    }
  }
  timers.run();
  const now = metal.now();
  if (frames) lastFrameAt = now;
  if (frames || now - lastFrameAt < BUSY_MS) return 0;
  return timers.next();
}

/** FNV-1a, 32 bits: how the boot test checks a body without a hash library. */
export function fnv1a(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** The test pattern served by `serve`: byte i is (i * 7 + (i >>> 8)) & 255. */
export function pattern(length) {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (i * 7 + (i >>> 8)) & 0xff;
  return out;
}

const rate = (bytes, ms) => `${(bytes / 1024 / (ms / 1000)).toFixed(0)} KB/s`;

/** Answer every HTTP request on a port with the test pattern, to time sending. */
function serve({ port, bytes }) {
  const body = pattern(bytes);
  stack.tcp.listen(port, (conn) => {
    let request = '';
    const started = metal.now();
    conn.onData = (chunk) => {
      if (chunk === null) return conn.close();
      request += String.fromCharCode.apply(null, chunk);
      if (!request.includes('\r\n\r\n')) return;
      conn.write(ascii(`HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: ${bytes}\r\nConnection: close\r\n\r\n`));
      conn.write(body);
      conn.close();
      const poll = () => {
        if (conn.pending > 0) return timers.setTimeout(poll, 5);
        say(`served ${bytes} bytes in ${(metal.now() - started).toFixed(0)} ms (${rate(bytes, metal.now() - started)})`);
      };
      poll();
    };
  });
}

async function network() {
  say(`card ${formatMac(mac)}`);
  const lease = await dhcp(stack);
  say(`DHCP ${formatIp(lease.ip)} mask ${formatIp(lease.mask)} via ${formatIp(lease.gateway)}`);
  if (config.serve) serve(config.serve);
  if (config.ping) {
    const ms = await stack.ping(parseIp(config.ping));
    say(`ping ${config.ping} answered in ${ms.toFixed(1)} ms`);
  }
  if (config.fetch) {
    const started = metal.now();
    const res = await fetch(stack, config.fetch);
    const ms = metal.now() - started;
    say(`fetched ${config.fetch}: ${res.status}, ${res.body.length} bytes, fnv1a ${fnv1a(res.body)}, ${ms.toFixed(0)} ms (${rate(res.body.length, ms)})`);
  }
  say('ready');
}

if (stack) {
  network().catch((e) => say(`failed: ${failure(e)}`));
}
