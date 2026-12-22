// A small TCP (RFC 9293) for one interface: passive and active open, an
// in-order receiver, a sender that honours the peer's window and a
// congestion window (slow start, congestion avoidance), retransmission on a
// timer estimated from round trips (RFC 6298, Karn's rule), fast retransmit
// after three duplicate ACKs, zero-window probes, and orderly close.
//
// Deliberate limits: out-of-order segments are dropped and re-requested, not
// buffered; no window scaling, SACK or timestamps. The receive window is
// 64 KB less what's held for an application that has called pause().

import { u16, u32, put16, put32, checksum, pseudoSum, formatIp, parseIp, netError } from './wire.js';

const TCP = 6;

const FIN = 0x01;
const SYN = 0x02;
const RST = 0x04;
const PSH = 0x08;
const ACK = 0x10;

const HEADER = 20;
const OUR_MSS = 1460;
const DEFAULT_MSS = 536;
const RECEIVE_WINDOW = 0xffff;
const RTO_INITIAL = 1000;
const RTO_MIN = 200;
const RTO_MAX = 60000;
const RETRIES = 12;
const SYN_RETRIES = 5;
const TIME_WAIT_MS = 2000; // 2 MSL, shortened: the stack serves one link
const PERSIST_MS = 500;
const FIN_WAIT_2_MS = 2 * RTO_MAX + 30000;

const seqAdd = (a, n) => (a + n) >>> 0;
const seqDiff = (a, b) => (a - b) | 0;
const seqLt = (a, b) => seqDiff(a, b) < 0;
const seqLe = (a, b) => seqDiff(a, b) <= 0;

/** Bytes waiting to be sent or acknowledged, as a list of chunks. */
class ByteQueue {
  constructor() {
    this.chunks = [];
    this.head = 0; // offset into chunks[0]
    this.length = 0;
  }

  push(bytes) {
    if (bytes.length === 0) return;
    this.chunks.push(bytes);
    this.length += bytes.length;
  }

  read(offset, n) {
    const out = new Uint8Array(n);
    let skip = offset + this.head;
    let i = 0;
    while (skip >= this.chunks[i].length) skip -= this.chunks[i++].length;
    let at = 0;
    while (at < n) {
      const c = this.chunks[i++];
      const take = Math.min(c.length - skip, n - at);
      out.set(c.subarray(skip, skip + take), at);
      at += take;
      skip = 0;
    }
    return out;
  }

  drop(n) {
    this.length -= n;
    n += this.head;
    while (this.chunks.length && n >= this.chunks[0].length) n -= this.chunks.shift().length;
    this.head = n;
  }
}

export function createTcp(stack) {
  const { timers, log } = stack;
  const listeners = new Map(); // port → onConnection
  const connections = new Map(); // "remoteIp:remotePort:localPort" → Connection
  const stats = { segmentsIn: 0, segmentsOut: 0, retransmits: 0, resets: 0 };
  let ephemeral = 49152 + Math.floor(Math.random() * 16000);

  const keyOf = (remoteIp, remotePort, localPort) => `${remoteIp}:${remotePort}:${localPort}`;

  const windowOf = (c) => Math.max(0, RECEIVE_WINDOW - (c.heldBytes || 0));

  /** Hand held data to an application that has resumed, then the close if it came meanwhile. */
  function release(c) {
    while (c.held.length && !c.paused && !c.closed) {
      const chunk = c.held.shift();
      c.heldBytes -= chunk.length;
      if (c.onData) c.onData(chunk);
    }
    if (c.held.length || c.paused || c.closed) return;
    if (c.heldFin) {
      c.heldFin = false;
      if (c.onData) c.onData(null);
    }
  }

  function segment(c, flags, seq, payload = null, mss = false) {
    const options = mss ? 4 : 0;
    const length = payload ? payload.length : 0;
    const s = new Uint8Array(HEADER + options + length);
    put16(s, 0, c.localPort);
    put16(s, 2, c.remotePort);
    put32(s, 4, seq);
    put32(s, 8, flags & ACK ? c.rcvNxt : 0);
    s[12] = ((HEADER + options) / 4) << 4;
    s[13] = flags;
    put16(s, 14, windowOf(c));
    if (mss) {
      s[20] = 2;
      s[21] = 4;
      put16(s, 22, OUR_MSS);
    }
    if (payload) s.set(payload, HEADER + options);
    put16(s, 16, checksum(s, 0, s.length, pseudoSum(stack.config.ip, c.remoteIp, TCP, s.length)));
    stats.segmentsOut++;
    stack.sendIp(c.remoteIp, TCP, s);
  }

  function reset(src, dst, srcPort, dstPort, seq, ack, flags, length) {
    if (flags & RST) return;
    const fake = { localPort: dstPort, remotePort: srcPort, remoteIp: src, rcvNxt: 0 };
    stats.resets++;
    if (flags & ACK) {
      segment(fake, RST, ack);
    } else {
      fake.rcvNxt = seqAdd(seq, length + (flags & SYN ? 1 : 0) + (flags & FIN ? 1 : 0));
      segment(fake, RST | ACK, 0);
    }
  }

  class Connection {
    constructor(remoteIp, remotePort, localPort) {
      this.remoteIp = remoteIp;
      this.remotePort = remotePort;
      this.localPort = localPort;
      this.key = keyOf(remoteIp, remotePort, localPort);
      this.state = 'CLOSED';
      this.iss = (Math.random() * 0x100000000) >>> 0;
      this.sndUna = this.iss;
      this.sndNxt = this.iss;
      this.sndMax = this.iss; // the highest sequence number sent, even after going back
      this.sndWnd = 0;
      this.rcvNxt = 0;
      this.mss = DEFAULT_MSS;
      this.queue = new ByteQueue();
      this.finQueued = false; // the application closed its side
      this.finSent = false;
      this.finEverSent = false;
      this.finAcked = false;
      this.finSeq = 0;
      this.cwnd = 0;
      this.ssthresh = 0xffffffff;
      this.dupAcks = 0;
      this.srtt = 0;
      this.rttvar = 0;
      this.rto = RTO_INITIAL;
      this.retries = 0;
      this.timer = 0;
      this.timing = null; // [seq, sentAt] of the segment being timed
      this.ackPending = false;
      this.onData = null;
      this.paused = false;
      this.held = []; // in-order data received while paused
      this.heldBytes = 0;
      this.heldFin = false;
      this.onEstablished = null;
      this.onFailed = null;
      this.closed = false; // gone: reset, timed out, or fully closed
    }

    get remote() {
      return `${formatIp(this.remoteIp)}:${this.remotePort}`;
    }

    // ------------------------------------------------- the application side

    write(bytes) {
      if (this.closed || this.finQueued || !(this.state === 'ESTABLISHED' || this.state === 'CLOSE_WAIT')) return false;
      this.queue.push(bytes.slice());
      pump(this);
      return true;
    }

    /** Stop delivering data. What arrives is held, and the window we advertise shrinks to match. */
    pause() {
      this.paused = true;
    }

    /** Deliver what was held, and tell the peer the window is open again. */
    resume() {
      if (!this.paused) return;
      const wasShut = windowOf(this) < OUR_MSS;
      this.paused = false;
      release(this);
      if (wasShut && !this.closed) segment(this, ACK, this.sndNxt);
    }

    close() {
      if (this.closed || this.finQueued) return;
      if (this.state === 'SYN_SENT' || this.state === 'SYN_RCVD') return abort(this, false);
      this.finQueued = true;
      if (this.state === 'ESTABLISHED') this.state = 'FIN_WAIT_1';
      else if (this.state === 'CLOSE_WAIT') this.state = 'LAST_ACK';
      pump(this);
    }

    /** Drop the connection at once and tell the peer with a reset. */
    abort() {
      abort(this, true);
    }

    /** Bytes written but not yet acknowledged. */
    get pending() {
      return this.queue.length;
    }
  }

  function finish(c) {
    if (c.closed) return;
    c.closed = true;
    timers.clearTimeout(c.timer);
    connections.delete(c.key);
  }

  function abort(c, sendReset) {
    if (c.closed) return;
    if (sendReset && c.state !== 'SYN_SENT') segment(c, RST | ACK, c.sndNxt);
    const wasOpen = c.state !== 'SYN_SENT' && c.state !== 'SYN_RCVD';
    c.state = 'CLOSED';
    finish(c);
    if (c.onFailed) c.onFailed(netError(502, `connection to ${c.remote} was reset`));
    if (wasOpen && c.onData) c.onData(null);
  }

  // ------------------------------------------------------------- sending

  function armTimer(c) {
    timers.clearTimeout(c.timer);
    c.timer = timers.setTimeout(() => expire(c), c.rto);
  }

  function inFlight(c) {
    return seqDiff(c.sndNxt, c.sndUna);
  }

  /** Send what the windows allow: new data, then the FIN once all data is out. */
  function pump(c) {
    if (c.closed || !(c.state === 'ESTABLISHED' || c.state === 'CLOSE_WAIT' || c.state === 'FIN_WAIT_1' ||
      c.state === 'LAST_ACK' || c.state === 'CLOSING')) return;
    let sentSomething = false;
    for (;;) {
      const sent = inFlight(c) - (c.finSent ? 1 : 0); // data bytes already out
      const unsent = c.queue.length - sent;
      const window = Math.min(c.sndWnd, c.cwnd) - inFlight(c);
      if (unsent > 0 && window > 0) {
        const n = Math.min(unsent, c.mss, window);
        const payload = c.queue.read(sent, n);
        if (!c.timing && c.sndNxt === c.sndMax) c.timing = [c.sndNxt, timers.now()]; // Karn: only new data
        segment(c, ACK | (n === unsent ? PSH : 0), c.sndNxt, payload);
        c.sndNxt = seqAdd(c.sndNxt, n);
        if (seqLt(c.sndMax, c.sndNxt)) c.sndMax = c.sndNxt;
        sentSomething = true;
        continue;
      }
      if (unsent === 0 && c.finQueued && !c.finSent) {
        c.finSeq = c.sndNxt;
        segment(c, FIN | ACK, c.sndNxt);
        c.sndNxt = seqAdd(c.sndNxt, 1);
        if (seqLt(c.sndMax, c.sndNxt)) c.sndMax = c.sndNxt;
        c.finSent = true;
        c.finEverSent = true;
        sentSomething = true;
      }
      break;
    }
    if (sentSomething) c.ackPending = false;
    if (inFlight(c) > 0) {
      if (!c.timerArmed) {
        c.timerArmed = true;
        armTimer(c);
      }
    } else if (c.queue.length > 0 && c.sndWnd === 0) {
      // The peer's window is shut: probe it so we hear when it opens.
      timers.clearTimeout(c.timer);
      c.timer = timers.setTimeout(() => probe(c), PERSIST_MS);
    }
  }

  function probe(c) {
    if (c.closed || c.queue.length === 0 || c.sndWnd !== 0 || inFlight(c) !== 0) return;
    segment(c, ACK, seqAdd(c.sndUna, -1)); // an old sequence number draws an ACK with the window
    c.timer = timers.setTimeout(() => probe(c), PERSIST_MS);
  }

  function expire(c) {
    c.timerArmed = false;
    if (c.closed) return;
    if (++c.retries > (c.state === 'SYN_SENT' || c.state === 'SYN_RCVD' ? SYN_RETRIES : RETRIES)) {
      log(`tcp: ${c.remote} timed out in ${c.state}`);
      if (c.onFailed) c.onFailed(netError(504, `no answer from ${c.remote}`));
      return abort(c, true);
    }
    stats.retransmits++;
    c.rto = Math.min(c.rto * 2, RTO_MAX);
    c.timing = null; // Karn: never time a retransmitted segment
    if (c.state === 'SYN_SENT') {
      segment(c, SYN, c.iss, null, true);
    } else if (c.state === 'SYN_RCVD') {
      segment(c, SYN | ACK, c.iss, null, true);
    } else if (inFlight(c) > 0) {
      // Go back to the oldest unacknowledged byte, with one segment's window.
      c.ssthresh = Math.max(Math.floor(inFlight(c) / 2), 2 * c.mss);
      c.cwnd = c.mss;
      c.sndNxt = c.sndUna;
      if (c.finSent && !c.finAcked) c.finSent = false;
      pump(c);
    }
    c.timerArmed = true;
    armTimer(c);
  }

  function sampleRtt(c, ms) {
    if (c.srtt === 0) {
      c.srtt = ms;
      c.rttvar = ms / 2;
    } else {
      c.rttvar = 0.75 * c.rttvar + 0.25 * Math.abs(c.srtt - ms);
      c.srtt = 0.875 * c.srtt + 0.125 * ms;
    }
    c.rto = baseRto(c);
  }

  /** The RTO from the round-trip estimate, without any backoff. */
  function baseRto(c) {
    if (c.srtt === 0) return RTO_INITIAL;
    return Math.min(RTO_MAX, Math.max(RTO_MIN, c.srtt + Math.max(10, 4 * c.rttvar)));
  }

  function scheduleAck(c) {
    if (c.ackPending) return;
    c.ackPending = true;
    // Acknowledge once the current batch of frames is handled, so several
    // segments that arrive together share one ACK, or ride on our own data.
    timers.setTimeout(() => {
      if (c.ackPending && !c.closed) {
        c.ackPending = false;
        segment(c, ACK, c.sndNxt);
      }
    }, 0);
  }

  // ------------------------------------------------------------ receiving

  function parseMss(s, headerLength) {
    for (let i = HEADER; i < headerLength;) {
      const kind = s[i];
      if (kind === 0) break;
      if (kind === 1) {
        i++;
        continue;
      }
      const len = s[i + 1];
      if (len < 2 || i + len > headerLength) break;
      if (kind === 2 && len === 4) return u16(s, i + 2);
      i += len;
    }
    return DEFAULT_MSS;
  }

  function established(c) {
    c.state = 'ESTABLISHED';
    c.retries = 0;
    c.rto = c.srtt ? c.rto : RTO_INITIAL;
    c.cwnd = 10 * c.mss; // RFC 6928
    timers.clearTimeout(c.timer);
    c.timerArmed = false;
  }

  function receive(src, dst, s) {
    if (s.length < HEADER || checksum(s, 0, s.length, pseudoSum(src, dst, TCP, s.length)) !== 0) return;
    stats.segmentsIn++;
    const srcPort = u16(s, 0);
    const dstPort = u16(s, 2);
    const seq = u32(s, 4);
    const ack = u32(s, 8);
    const headerLength = (s[12] >> 4) * 4;
    const flags = s[13];
    const window = u16(s, 14);
    if (headerLength < HEADER || headerLength > s.length) return;
    const payload = s.subarray(headerLength);

    let c = connections.get(keyOf(src, srcPort, dstPort));
    if (!c) {
      const onConnection = listeners.get(dstPort);
      if (!onConnection || (flags & (SYN | ACK | RST)) !== SYN) return reset(src, dst, srcPort, dstPort, seq, ack, flags, payload.length);
      // A passive open: answer the SYN and wait for the handshake's last ACK.
      c = new Connection(src, srcPort, dstPort);
      c.state = 'SYN_RCVD';
      c.rcvNxt = seqAdd(seq, 1);
      c.mss = Math.min(parseMss(s, headerLength), OUR_MSS);
      c.sndWnd = window;
      c.sndNxt = seqAdd(c.iss, 1);
      c.sndMax = c.sndNxt;
      c.onEstablished = () => onConnection(c);
      connections.set(c.key, c);
      segment(c, SYN | ACK, c.iss, null, true);
      c.timerArmed = true;
      armTimer(c);
      return;
    }

    if (c.state === 'SYN_SENT') {
      if (flags & ACK && seqDiff(ack, c.sndNxt) !== 0) return reset(src, dst, srcPort, dstPort, seq, ack, flags, payload.length);
      if (flags & RST) {
        if (flags & ACK) {
          c.state = 'CLOSED';
          finish(c);
          if (c.onFailed) c.onFailed(netError(502, `${c.remote} refused the connection`));
        }
        return;
      }
      if (!(flags & SYN) || !(flags & ACK)) return; // no simultaneous open
      c.rcvNxt = seqAdd(seq, 1);
      c.sndUna = ack;
      c.sndWnd = window;
      c.mss = Math.min(parseMss(s, headerLength), OUR_MSS);
      if (c.timing) sampleRtt(c, timers.now() - c.timing[1]);
      c.timing = null;
      established(c);
      segment(c, ACK, c.sndNxt);
      if (c.onEstablished) c.onEstablished();
      return;
    }

    // Is the segment inside our receive window? (RFC 9293, 3.10.7.4)
    const offset = seqDiff(seq, c.rcvNxt);
    const wnd = windowOf(c);
    const acceptable = payload.length === 0 ? offset >= 0 && offset < wnd || offset === 0
      : offset < wnd && offset + payload.length > 0;
    if (!acceptable) {
      if (!(flags & RST)) segment(c, ACK, c.sndNxt);
      return;
    }
    if (flags & RST) {
      if (offset === 0) abort(c, false);
      else segment(c, ACK, c.sndNxt); // a challenge ACK (RFC 5961)
      return;
    }
    if (flags & SYN) {
      segment(c, ACK, c.sndNxt);
      return;
    }
    if (!(flags & ACK)) return;

    // The handshake's last ACK.
    if (c.state === 'SYN_RCVD') {
      if (seqDiff(ack, c.sndNxt) !== 0) return reset(src, dst, srcPort, dstPort, seq, ack, flags, payload.length);
      c.sndUna = ack;
      c.sndWnd = window;
      established(c);
      if (c.onEstablished) c.onEstablished();
      if (c.closed) return;
    }

    // Acknowledgements.
    if (seqLt(c.sndUna, ack) && seqLe(ack, c.sndMax)) {
      // After a timeout sends go back to sndUna, but the peer may already
      // hold more than that: skip ahead to what it acknowledges.
      if (seqLt(c.sndNxt, ack)) c.sndNxt = ack;
      let acked = seqDiff(ack, c.sndUna);
      if (c.finEverSent && !c.finAcked && seqDiff(ack, c.finSeq) === 1) {
        c.finAcked = true;
        c.finSent = true;
        acked--;
      }
      c.queue.drop(Math.min(acked, c.queue.length));
      c.sndUna = ack;
      c.sndWnd = window;
      c.dupAcks = 0;
      c.retries = 0;
      c.rto = baseRto(c); // new data got through: drop the backoff, as Linux does
      if (c.timing && seqLt(c.timing[0], ack)) {
        sampleRtt(c, timers.now() - c.timing[1]);
        c.timing = null;
      }
      c.cwnd += c.cwnd < c.ssthresh ? Math.min(acked, c.mss) : Math.max(1, Math.floor(c.mss * c.mss / c.cwnd));
      timers.clearTimeout(c.timer);
      c.timerArmed = false;
      if (inFlight(c) > 0) {
        c.timerArmed = true;
        armTimer(c);
      }
    } else if (seqDiff(ack, c.sndUna) === 0) {
      const opened = window > c.sndWnd;
      c.sndWnd = window;
      if (payload.length === 0 && !(flags & FIN) && inFlight(c) > 0 && !opened && ++c.dupAcks === 3) {
        // Fast retransmit of the segment the peer keeps asking for.
        stats.retransmits++;
        c.ssthresh = Math.max(Math.floor(inFlight(c) / 2), 2 * c.mss);
        c.cwnd = c.ssthresh;
        const sent = inFlight(c) - (c.finSent ? 1 : 0);
        const n = Math.min(sent, c.mss);
        c.timing = null;
        if (n > 0) segment(c, ACK, c.sndUna, c.queue.read(0, n));
        else segment(c, FIN | ACK, c.finSeq);
      }
    } else if (seqLt(c.sndMax, ack)) {
      segment(c, ACK, c.sndNxt); // it acknowledges something we never sent
      return;
    }

    if (c.finAcked) {
      if (c.state === 'FIN_WAIT_1') c.state = 'FIN_WAIT_2';
      else if (c.state === 'CLOSING') timeWait(c);
      else if (c.state === 'LAST_ACK') {
        c.state = 'CLOSED';
        finish(c);
        return;
      }
    }

    if (c.state === 'FIN_WAIT_2') {
      // Don't wait forever for a peer that has gone quiet without closing.
      timers.clearTimeout(c.timer);
      c.timer = timers.setTimeout(() => abort(c, true), FIN_WAIT_2_MS);
    }

    // Data, in order only; anything ahead of rcvNxt is dropped and re-asked.
    let gotFin = (flags & FIN) !== 0;
    if (payload.length > 0) {
      const receiving = c.state === 'ESTABLISHED' || c.state === 'FIN_WAIT_1' || c.state === 'FIN_WAIT_2';
      if (offset > 0 || !receiving) {
        segment(c, ACK, c.sndNxt); // a duplicate ACK asks for the gap
        gotFin = false;
      } else {
        const fresh = payload.subarray(-offset, -offset + wnd);
        if (fresh.length < payload.length + offset) gotFin = false; // past the window: the peer sends the rest again
        c.rcvNxt = seqAdd(c.rcvNxt, fresh.length);
        scheduleAck(c);
        if (fresh.length && c.paused) {
          c.held.push(fresh.slice());
          c.heldBytes += fresh.length;
        } else if (fresh.length && c.onData) c.onData(fresh.slice());
        if (c.closed) return;
      }
    } else if (gotFin && offset !== 0) {
      gotFin = false;
    }

    if (gotFin && (c.state === 'ESTABLISHED' || c.state === 'FIN_WAIT_1' || c.state === 'FIN_WAIT_2')) {
      c.rcvNxt = seqAdd(c.rcvNxt, 1);
      c.ackPending = false;
      segment(c, ACK, c.sndNxt);
      if (c.state === 'ESTABLISHED') c.state = 'CLOSE_WAIT';
      else if (c.state === 'FIN_WAIT_1') c.state = c.finAcked ? 'TIME_WAIT' : 'CLOSING';
      else timeWait(c);
      if (c.state === 'TIME_WAIT' && !c.timeWaitTimer) timeWait(c);
      if (c.held.length || c.paused) c.heldFin = true;
      else if (c.onData) c.onData(null);
      return;
    }
    if (gotFin && c.state === 'TIME_WAIT') segment(c, ACK, c.sndNxt);

    pump(c);
  }

  function timeWait(c) {
    c.state = 'TIME_WAIT';
    timers.clearTimeout(c.timer);
    c.timerArmed = false;
    if (c.timeWaitTimer) timers.clearTimeout(c.timeWaitTimer);
    c.timeWaitTimer = timers.setTimeout(() => finish(c), TIME_WAIT_MS);
  }

  return {
    stats,
    connections,
    receive,

    /** Accept connections on a port. onConnection(conn) runs once each is established. */
    listen(port, onConnection) {
      if (listeners.has(port)) throw netError(409, `TCP port ${port} is in use`);
      listeners.set(port, onConnection);
      return { close: () => listeners.delete(port) };
    },

    /** Open a connection. Resolves with it once established. */
    connect(host, port) {
      const ip = typeof host === 'number' ? host : parseIp(host);
      if (ip === null) return Promise.reject(netError(400, `${host} isn't an IPv4 address`));
      if (!stack.config.ip) return Promise.reject(netError(503, 'the network has no address yet'));
      let localPort;
      do {
        localPort = ephemeral;
        ephemeral = ephemeral >= 65535 ? 49152 : ephemeral + 1;
      } while (connections.has(keyOf(ip, port, localPort)) || listeners.has(localPort));
      const c = new Connection(ip, port, localPort);
      return new Promise((resolve, reject) => {
        c.onEstablished = () => {
          c.onFailed = null;
          resolve(c);
        };
        c.onFailed = reject;
        c.state = 'SYN_SENT';
        c.sndNxt = seqAdd(c.iss, 1);
        c.sndMax = c.sndNxt;
        connections.set(c.key, c);
        c.timing = [c.iss, timers.now()];
        segment(c, SYN, c.iss, null, true);
        c.timerArmed = true;
        armTimer(c);
      });
    },
  };
}
