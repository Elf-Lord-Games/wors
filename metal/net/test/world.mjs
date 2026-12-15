// A simulated Ethernet segment for the stack's tests: stacks on one switch,
// a fake clock shared by all of them, and an optional rule to drop frames.

import { createStack } from '../stack.js';
import { createTimers } from '../timers.js';
import { parseIp } from '../wire.js';

export function createWorld({ drop = () => false } = {}) {
  let time = 0;
  const timers = createTimers(() => time);
  const queue = [];
  const stacks = [];
  const world = {
    timers,
    stacks,
    drop,
    delivered: 0,
    dropped: 0,
    get time() {
      return time;
    },
    /** A stack with a static address, or none for DHCP to fill in. */
    add(index, ip = null, gateway = null) {
      const mac = new Uint8Array([0x52, 0x54, 0, 0x12, 0x34, index]);
      const stack = createStack({ mac, send: (frame) => queue.push([stack, frame]), timers });
      if (ip) stack.configure({ ip: parseIp(ip), mask: parseIp('255.255.255.0'), gateway: gateway ? parseIp(gateway) : 0 });
      stacks.push(stack);
      return stack;
    },
    /** Deliver frames and run timers until nothing is left, or `ms` have passed. */
    async run(ms = 60000, until = () => false) {
      const end = time + ms;
      for (;;) {
        await new Promise((resolve) => setImmediate(resolve)); // let promise jobs run
        if (until()) return true;
        if (queue.length) {
          const [from, frame] = queue.shift();
          if (world.drop(frame, from)) {
            world.dropped++;
            continue;
          }
          world.delivered++;
          for (const s of stacks) if (s !== from) s.receive(frame);
          continue;
        }
        if (timers.run()) continue;
        const next = timers.next();
        if (next < 0 || time + next > end) break;
        time += Math.max(next, 0.001);
      }
      await new Promise((resolve) => setImmediate(resolve));
      time = Math.max(time, end);
      return until();
    },
  };
  return world;
}

/** A deterministic pseudo-random sequence, for repeatable loss. */
export function random(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

export const bytes = (n, seed = 7) => {
  const next = random(seed);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (next() * 256) | 0;
  return out;
};
