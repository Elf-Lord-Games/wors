// A fake of the kernel's side of the contract in ../README.md, so the stack's
// tests run with the same semantics as the kernel:
// - Received frames wait in a bounded queue as owned copies. When it is full
//   the frame is dropped and counted (rxDropped).
// - The loop hands JavaScript one frame per dispatch, in order, and the caller
//   drains promise jobs after each dispatch.
// - sendFrame copies the frame into a bounded transmit queue, or returns false
//   and counts txFull when it is full.
// - Without a card, mac() and sendFrame() throw {status: 503}.

import { netError } from '../wire.js';

export function createKernel({ mac, rxCapacity = 128, txCapacity = 128 }) {
  const received = [];
  const transmit = [];
  const counters = { rxDropped: 0, txFull: 0 };
  const kernel = {
    present: true,
    /** Set by whoever starts the stack: the retained JavaScript dispatcher. */
    onFrame: null,
    counters,
    link: {
      mac() {
        if (!kernel.present) throw netError(503, 'there is no network card');
        return mac.slice();
      },
      sendFrame(bytes) {
        if (!kernel.present) throw netError(503, 'there is no network card');
        if (transmit.length >= txCapacity) {
          counters.txFull++;
          return false;
        }
        transmit.push(Uint8Array.from(bytes));
        return true;
      },
      counters: () => ({ ...counters }),
    },
    /** The card received a frame from the wire. */
    deliver(frame) {
      if (received.length >= rxCapacity) {
        counters.rxDropped++;
        return false;
      }
      received.push(Uint8Array.from(frame));
      return true;
    },
    /** The card takes up to `count` frames from the transmit queue. */
    takeTransmitted(count = Infinity) {
      return transmit.splice(0, count);
    },
    /** One dispatch: the oldest received frame goes to onFrame. */
    dispatchFrame() {
      const frame = received.shift();
      if (!frame) return false;
      kernel.onFrame(frame);
      return true;
    },
    get waiting() {
      return received.length;
    },
  };
  return kernel;
}
