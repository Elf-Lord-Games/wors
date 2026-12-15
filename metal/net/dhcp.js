// A DHCP client (RFC 2131): DISCOVER, OFFER, REQUEST, ACK, then the stack
// takes the address, mask, router and DNS servers. It asks only on the local
// link; the lease is not renewed yet (QEMU's lease is a day long).

import { u32, put16, put32, formatIp, netError } from './wire.js';

const SERVER_PORT = 67;
const CLIENT_PORT = 68;
const BROADCAST = 0xffffffff;
const COOKIE = 0x63825363;
const DISCOVER = 1;
const OFFER = 2;
const REQUEST = 3;
const ACKNOWLEDGE = 5;
const REFUSE = 6;

function message(stack, xid, type, extra = []) {
  const options = [53, 1, type, 61, 7, 1, ...stack.mac, 55, 4, 1, 3, 6, 51, ...extra, 255];
  const p = new Uint8Array(240 + options.length);
  p[0] = 1; // BOOTREQUEST
  p[1] = 1; // Ethernet
  p[2] = 6;
  put32(p, 4, xid);
  put16(p, 10, 0x8000); // ask for broadcast replies: we have no address yet
  p.set(stack.mac, 28);
  put32(p, 236, COOKIE);
  p.set(options, 240);
  return p;
}

/** The options of a reply, as a Map of code → bytes. */
export function parseReply(p) {
  if (p.length < 240 || p[0] !== 2 || u32(p, 236) !== COOKIE) return null;
  const options = new Map();
  for (let i = 240; i < p.length;) {
    const code = p[i++];
    if (code === 255) break;
    if (code === 0) continue;
    const len = p[i++];
    if (i + len > p.length) return null;
    options.set(code, p.subarray(i, i + len));
    i += len;
  }
  return { xid: u32(p, 4), yiaddr: u32(p, 16), options };
}

const ip4 = (bytes, at = 0) => (bytes && bytes.length >= at + 4 ? u32(bytes, at) : 0);

/** Get an address. Resolves with the lease once the stack is configured. */
export function dhcp(stack, { timeout = 15000 } = {}) {
  const { timers } = stack;
  return new Promise((resolve, reject) => {
    const xid = (Math.random() * 0x100000000) >>> 0;
    let offer = null;
    let wait = 1000;
    let retry = 0;
    const socket = stack.udp.bind(CLIENT_PORT, (data) => {
      const reply = parseReply(data);
      if (!reply || reply.xid !== xid) return;
      const type = reply.options.get(53)?.[0];
      if (type === OFFER && !offer) {
        offer = reply;
        send();
      } else if (type === ACKNOWLEDGE && offer) {
        const o = reply.options;
        const dns = [];
        const servers = o.get(6);
        for (let i = 0; servers && i + 4 <= servers.length; i += 4) dns.push(u32(servers, i));
        const lease = {
          ip: reply.yiaddr,
          mask: ip4(o.get(1)) || 0xffffff00,
          gateway: ip4(o.get(3)),
          dns,
          server: ip4(o.get(54)),
          seconds: ip4(o.get(51)),
        };
        done();
        stack.configure(lease);
        stack.log(`dhcp: ${formatIp(lease.ip)} via ${formatIp(lease.gateway)}`);
        resolve(lease);
      } else if (type === REFUSE) {
        offer = null; // start again
        send();
      }
    });
    const deadline = timers.setTimeout(() => {
      done();
      reject(netError(504, 'no DHCP server answered'));
    }, timeout);

    function send() {
      timers.clearTimeout(retry);
      const packet = offer
        ? message(stack, xid, REQUEST, [50, 4, ...bytesOf(offer.yiaddr), 54, 4, ...bytesOf(ip4(offer.options.get(54)))])
        : message(stack, xid, DISCOVER);
      stack.udp.send(BROADCAST, SERVER_PORT, CLIENT_PORT, packet);
      retry = timers.setTimeout(send, wait);
      wait = Math.min(wait * 2, 8000);
    }

    function done() {
      timers.clearTimeout(retry);
      timers.clearTimeout(deadline);
      socket.close();
    }

    send();
  });
}

const bytesOf = (n) => [n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
