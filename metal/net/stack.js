// The network stack above the wire: Ethernet II, ARP, IPv4, ICMP echo and
// UDP, with TCP (tcp.js) and DHCP (dhcp.js) on top. The machine underneath
// is the kernel's link and a timer source (README.md has the contract):
//   link.mac()             the card's MAC address; throws {status: 503} without a card
//   link.sendFrame(bytes)  copies the frame out; false when the transmit queue is full
//   timers                 {now(), setTimeout(fn, ms), clearTimeout(id)}
// The kernel hands each received frame to stack.onFrame(frame).
//
// It is a small stack for one interface: no IP fragments (it drops them and
// sets Don't Fragment), no IP options, no multicast, no IPv6.

import { u16, u32, put16, put32, checksum, pseudoSum, formatIp, sameBytes, netError } from './wire.js';
import { createTcp } from './tcp.js';

const ETHERNET = 14;
const IP_HEADER = 20;
const ARP = 0x0806;
const IPV4 = 0x0800;
export const ICMP = 1;
export const TCP = 6;
export const UDP = 17;
const BROADCAST_MAC = new Uint8Array([255, 255, 255, 255, 255, 255]);
const BROADCAST_IP = 0xffffffff;
const ARP_TRIES = 3;
const ARP_RETRY_MS = 1000;
const ARP_QUEUE = 64;

export function createStack({ link, timers, log = () => {} }) {
  const mac = link.mac();
  const config = { ip: 0, mask: 0, gateway: 0, dns: [] };
  const arpCache = new Map(); // ip → MAC
  const arpPending = new Map(); // ip → {frames: [[dst, protocol, payload]], tries, timer, waiters}
  const udpPorts = new Map();
  const pings = new Map();
  let ipId = (Math.random() * 0xffff) | 0;
  let pingId = (Math.random() * 0xffff) | 0;
  const stats = { framesIn: 0, framesOut: 0, dropped: 0, txFull: 0 };

  function sendFrame(dstMac, type, payload) {
    const frame = new Uint8Array(ETHERNET + payload.length);
    frame.set(dstMac, 0);
    frame.set(mac, 6);
    put16(frame, 12, type);
    frame.set(payload, ETHERNET);
    stats.framesOut++;
    // A full transmit queue loses the frame like the wire would: ARP, DHCP
    // and TCP all send again on their own timers.
    if (link.sendFrame(frame) === false) stats.txFull++;
  }

  // ------------------------------------------------------------------ ARP

  function arpPacket(op, targetMac, targetIp) {
    const p = new Uint8Array(28);
    put16(p, 0, 1); // Ethernet
    put16(p, 2, IPV4);
    p[4] = 6;
    p[5] = 4;
    put16(p, 6, op);
    p.set(mac, 8);
    put32(p, 14, config.ip);
    p.set(targetMac, 18);
    put32(p, 24, targetIp);
    return p;
  }

  function arpRequest(ip) {
    sendFrame(BROADCAST_MAC, ARP, arpPacket(1, new Uint8Array(6), ip));
  }

  function learn(ip, hw) {
    if (ip === 0) return;
    arpCache.set(ip, hw);
    const pending = arpPending.get(ip);
    if (!pending) return;
    arpPending.delete(ip);
    timers.clearTimeout(pending.timer);
    for (const [dst, protocol, payload] of pending.frames) sendIpTo(hw, dst, protocol, payload);
    for (const w of pending.waiters) w.resolve(hw);
  }

  function receiveArp(p) {
    if (p.length < 28 || u16(p, 0) !== 1 || u16(p, 2) !== IPV4 || p[4] !== 6 || p[5] !== 4) return;
    const op = u16(p, 6);
    const senderMac = p.slice(8, 14);
    const senderIp = u32(p, 14);
    const targetIp = u32(p, 24);
    if (config.ip !== 0 && targetIp === config.ip) {
      learn(senderIp, senderMac);
      if (op === 1) sendFrame(senderMac, ARP, arpPacket(2, senderMac, senderIp));
    } else if (arpCache.has(senderIp) || arpPending.has(senderIp)) {
      learn(senderIp, senderMac); // refresh what we already wanted
    }
  }

  /** The MAC address for a neighbour on the link. */
  function resolve(ip, frame) {
    const known = arpCache.get(ip);
    if (known) return Promise.resolve(known);
    return new Promise((resolve, reject) => {
      let pending = arpPending.get(ip);
      if (!pending) {
        pending = { frames: [], tries: 0, timer: 0, waiters: [] };
        arpPending.set(ip, pending);
        const retry = () => {
          if (pending.tries++ >= ARP_TRIES) {
            arpPending.delete(ip);
            stats.dropped += pending.frames.length;
            const err = netError(504, `no answer to ARP for ${formatIp(ip)}`);
            for (const w of pending.waiters) w.reject(err);
            return;
          }
          arpRequest(ip);
          pending.timer = timers.setTimeout(retry, ARP_RETRY_MS);
        };
        retry();
      }
      if (frame && pending.frames.length < ARP_QUEUE) pending.frames.push(frame);
      pending.waiters.push({ resolve, reject });
    });
  }

  // ----------------------------------------------------------------- IPv4

  const onLink = (ip) => config.mask !== 0 && ((ip ^ config.ip) & config.mask) === 0;

  function sendIpTo(dstMac, dst, protocol, payload) {
    const p = new Uint8Array(IP_HEADER + payload.length);
    p[0] = 0x45;
    put16(p, 2, p.length);
    put16(p, 4, ipId);
    ipId = (ipId + 1) & 0xffff;
    p[6] = 0x40; // Don't Fragment
    p[8] = 64;
    p[9] = protocol;
    put32(p, 12, config.ip);
    put32(p, 16, dst);
    put16(p, 10, checksum(p, 0, IP_HEADER));
    p.set(payload, IP_HEADER);
    sendFrame(dstMac, IPV4, p);
  }

  /** Send an IP packet. Queued behind ARP if the next hop isn't known yet. */
  function sendIp(dst, protocol, payload) {
    if (dst === BROADCAST_IP || (config.mask && (dst | config.mask) === BROADCAST_IP && onLink(dst))) {
      return sendIpTo(BROADCAST_MAC, dst, protocol, payload);
    }
    const hop = onLink(dst) || !config.gateway ? dst : config.gateway;
    const known = arpCache.get(hop);
    if (known) return sendIpTo(known, dst, protocol, payload);
    resolve(hop, [dst, protocol, payload]).catch((e) => log(`net: ${e.message}`));
  }

  function receiveIp(p) {
    if (p.length < IP_HEADER || p[0] >> 4 !== 4) return;
    const headerLength = (p[0] & 0x0f) * 4;
    const total = u16(p, 2);
    if (headerLength < IP_HEADER || total < headerLength || total > p.length) return;
    if (checksum(p, 0, headerLength) !== 0) return void stats.dropped++;
    if ((u16(p, 6) & 0x3fff) !== 0) return void stats.dropped++; // a fragment
    const src = u32(p, 12);
    const dst = u32(p, 16);
    const broadcast = dst === BROADCAST_IP || (config.mask && (dst | config.mask) === BROADCAST_IP);
    // Until DHCP has given us an address, only take what is sent to DHCP's port.
    if (dst !== config.ip && !broadcast && config.ip !== 0) return;
    const body = p.subarray(headerLength, total);
    const protocol = p[9];
    if (protocol === ICMP) receiveIcmp(src, dst, body);
    else if (protocol === UDP) receiveUdp(src, dst, body);
    else if (protocol === TCP && dst === config.ip && !broadcast) tcp.receive(src, dst, body);
  }

  // ----------------------------------------------------------------- ICMP

  function receiveIcmp(src, dst, p) {
    if (p.length < 8 || checksum(p) !== 0 || dst !== config.ip) return;
    if (p[0] === 8 && p[1] === 0) {
      const reply = p.slice();
      reply[0] = 0;
      put16(reply, 2, 0);
      put16(reply, 2, checksum(reply));
      sendIp(src, ICMP, reply);
    } else if (p[0] === 0 && p[1] === 0) {
      const key = `${u16(p, 4)}:${u16(p, 6)}:${src}`;
      const waiter = pings.get(key);
      if (waiter) waiter(timers.now());
    }
  }

  /** Echo once. Resolves with the round-trip time in milliseconds. */
  function ping(dst, { timeout = 2000, sequence = 1 } = {}) {
    const id = pingId = (pingId + 1) & 0xffff;
    const p = new Uint8Array(8 + 32);
    p[0] = 8;
    put16(p, 4, id);
    put16(p, 6, sequence);
    for (let i = 8; i < p.length; i++) p[i] = i;
    put16(p, 2, checksum(p));
    const key = `${id}:${sequence}:${dst}`;
    return new Promise((resolve, reject) => {
      const started = timers.now();
      const timer = timers.setTimeout(() => {
        pings.delete(key);
        reject(netError(504, `no echo reply from ${formatIp(dst)}`));
      }, timeout);
      pings.set(key, (at) => {
        pings.delete(key);
        timers.clearTimeout(timer);
        resolve(at - started);
      });
      sendIp(dst, ICMP, p);
    });
  }

  // ------------------------------------------------------------------ UDP

  function receiveUdp(src, dst, p) {
    if (p.length < 8) return;
    const length = u16(p, 4);
    if (length < 8 || length > p.length) return;
    if (u16(p, 6) !== 0 && checksum(p, 0, length, pseudoSum(src, dst, UDP, length)) !== 0) return void stats.dropped++;
    const handler = udpPorts.get(u16(p, 2));
    if (!handler) return;
    if (config.ip === 0 && u16(p, 2) !== 68) return;
    handler(p.slice(8, length), { src, srcPort: u16(p, 0), dst });
  }

  const udp = {
    bind(port, handler) {
      if (udpPorts.has(port)) throw netError(409, `UDP port ${port} is in use`);
      udpPorts.set(port, handler);
      return { close: () => udpPorts.delete(port) };
    },
    send(dst, dstPort, srcPort, data) {
      const p = new Uint8Array(8 + data.length);
      put16(p, 0, srcPort);
      put16(p, 2, dstPort);
      put16(p, 4, p.length);
      p.set(data, 8);
      const c = checksum(p, 0, p.length, pseudoSum(config.ip, dst, UDP, p.length));
      put16(p, 6, c === 0 ? 0xffff : c);
      sendIp(dst, UDP, p);
    },
  };

  // ------------------------------------------------------------- Ethernet

  /** One received frame, owned by the stack: the kernel made the copy. */
  function onFrame(frame) {
    stats.framesIn++;
    if (frame.length < ETHERNET) return;
    const dst = frame.subarray(0, 6);
    if (!sameBytes(dst, mac) && !sameBytes(dst, BROADCAST_MAC)) return;
    const type = u16(frame, 12);
    const payload = frame.subarray(ETHERNET);
    if (type === ARP) receiveArp(payload);
    else if (type === IPV4) receiveIp(payload);
  }

  const stack = {
    mac,
    config,
    stats,
    timers,
    log,
    onFrame,
    sendIp,
    resolve,
    ping,
    udp,
    /** Take an address: from DHCP, or a static one. Announces it with ARP. */
    configure({ ip, mask, gateway = 0, dns = [] }) {
      Object.assign(config, { ip, mask, gateway, dns });
      if (ip) sendFrame(BROADCAST_MAC, ARP, arpPacket(1, new Uint8Array(6), ip)); // gratuitous ARP
    },
  };
  const tcp = createTcp(stack);
  stack.tcp = tcp;
  return stack;
}
