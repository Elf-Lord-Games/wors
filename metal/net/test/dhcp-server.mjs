// A DHCP server like QEMU's, for the tests: shared by net.test.mjs and dns.test.mjs.
import { parseIp as ip, put32 } from '../wire.js';

/** A DHCP server like QEMU's: it offers 10.0.2.15 behind 10.0.2.2. */
export function dhcpServer(stack, { nakFirst = false } = {}) {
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
