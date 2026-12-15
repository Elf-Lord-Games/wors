// A simulated Ethernet segment for the stack's tests: machines on one switch,
// each with a fake kernel (kernel.mjs), a fake clock shared by all of them,
// and an optional rule to drop frames on the wire.

import { createStack } from '../stack.js';
import { createTimers } from '../timers.js';
import { parseIp } from '../wire.js';
import { createKernel } from './kernel.mjs';
import { startNetwork } from '../boot.js';

const jobs = () => new Promise((resolve) => setImmediate(resolve));

/**
 * rxCapacity and txCapacity size each kernel's queues. txPerTurn is how many
 * frames each card puts on the wire per turn of the loop.
 */
export function createWorld({ drop = () => false, rxCapacity = 128, txCapacity = 128, txPerTurn = Infinity } = {}) {
  let time = 0;
  const timers = createTimers(() => time);
  const wire = [];
  const machines = [];
  const world = {
    timers,
    machines,
    drop,
    delivered: 0,
    dropped: 0,
    get time() {
      return time;
    },
    /** A stack with a static address, or none for DHCP to fill in. */
    add(index, ip = null, gateway = null) {
      const kernel = createKernel({ mac: new Uint8Array([0x52, 0x54, 0, 0x12, 0x34, index]), rxCapacity, txCapacity });
      const stack = createStack({ link: kernel.link, timers });
      kernel.onFrame = stack.onFrame;
      if (ip) stack.configure({ ip: parseIp(ip), mask: parseIp('255.255.255.0'), gateway: gateway ? parseIp(gateway) : 0 });
      stack.kernel = kernel;
      machines.push({ kernel, stack });
      return stack;
    },
    /** A machine that starts its network like the kernel does (../boot.js). */
    boot(index, options = {}) {
      const kernel = createKernel({ mac: new Uint8Array([0x52, 0x54, 0, 0x12, 0x34, index]), rxCapacity, txCapacity });
      const net = startNetwork({ link: kernel.link, timers, ...options });
      kernel.onFrame = net.onFrame;
      net.stack.kernel = kernel;
      machines.push({ kernel, stack: net.stack });
      return net;
    },
    /** Run the kernels' loops until `until()`, nothing is left, or `ms` have passed. */
    async run(ms = 60000, until = () => false) {
      const end = time + ms;
      for (;;) {
        await jobs(); // the kernel drains promise jobs after every dispatch
        if (until()) return true;
        for (const { kernel, stack } of machines) {
          for (const frame of kernel.takeTransmitted(txPerTurn)) wire.push([stack, frame]);
        }
        if (wire.length) {
          const [from, frame] = wire.shift();
          if (world.drop(frame, from)) {
            world.dropped++;
            continue;
          }
          world.delivered++;
          for (const { kernel, stack } of machines) if (stack !== from) kernel.deliver(frame);
          continue;
        }
        let dispatched = false;
        for (const { kernel } of machines) dispatched = kernel.dispatchFrame() || dispatched;
        if (dispatched) continue;
        if (timers.run()) continue;
        const next = timers.next();
        if (next < 0 || time + next > end) break;
        time += Math.max(next, 0.001);
      }
      await jobs();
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
