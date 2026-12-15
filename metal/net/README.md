# Networking for the standalone kernel

The JavaScript in this folder runs the network: Ethernet, ARP, IPv4, ICMP echo, UDP, DHCP, TCP and an HTTP/1.1 `fetch`. Native code only moves frames. `device.zig` is a polled legacy virtio-net driver.

This file is the contract between the network and the kernel. The kernel owns its event loop, the QuickJS context and the wiring.

```sh
zig test metal/net/device.zig     # the driver, against a fake card
node --test metal/net/test/net.test.mjs       # the stack, over a fake kernel loop
```

## The kernel's side

- The kernel owns a bounded event queue. Device polling and interrupt work only add to it. JavaScript is never called from an interrupt.
- The kernel loop calls one retained JavaScript dispatcher for each event. It drains QuickJS promise jobs after each dispatch. Timers go through the same loop.

## The driver: `device.zig`

`Device(Io)` is the driver for one card. `Io` is the kernel's port I/O:
- `readPort`/`writePort` (8 bits), `read16`/`write16`, `read32`/`write32`, as in `metal/io.zig`;
- `pause()`, a short wait such as `timer.idle`.

The tests pass `fake_virtio.zig` instead.

| Call | What it does |
|---|---|
| `Device(Io).start(allocator)` | Finds the first transitional virtio-net card on PCI bus 0, resets it, negotiates only the MAC feature and offers up to 128 receive buffers. The allocator must give identity-mapped memory below 16 TiB, such as the kernel's frame allocator. |
| `device.mac` | The card's MAC address. |
| `device.receiveInto(&queue)` | Copies every frame the card has received into a `FrameQueue`, then gives the buffers back to the card. Returns how many there were. It may run from an interrupt handler or the idle loop, as long as nothing else touches the queue at the same time. |
| `device.pending()` | True when the card has a frame waiting. |
| `device.send(frame)` | Copies the frame into a transmit slot and returns `true`. Returns `false`, and counts it in `tx_full`, when every slot is in flight. It never waits. A frame shorter than 14 or longer than 1514 bytes is `error.InvalidFrame`. |

`FrameQueue(capacity)` (`frames.zig`) is the bounded receive queue: owned copies of frames, in order.
- `push(frame)` copies a frame in. When the queue is full it returns false and counts the frame in `rx_dropped`.
- `front()` gives the oldest frame, and `discard()` removes it.

`start` can fail with these errors, and the dispatcher should report them as status codes:

| Error | Status |
|---|---|
| `NoNetworkDevice` | 503 |
| `NetworkWithoutMac` | 500 |
| `InvalidNetworkPort` | 500 |
| `NetworkResetFailed` | 500 |
| `InvalidNetworkQueue` | 500 |

## The JavaScript link

The kernel gives the stack a `link` object:

| Member | Contract |
|---|---|
| `mac()` | The card's MAC as a `Uint8Array` of 6 bytes. |
| `sendFrame(bytes)` | Copies the bytes, or queues them, before returning, so the stack may reuse its buffer. Returns `false` when the transmit queue is full. TCP, ARP and DHCP then send again on their own timers. |
| `counters()` | `{rxDropped, txFull}`: `FrameQueue.rx_dropped` and `Device.tx_full`. |

Real errors throw `{status, message}`, as the host hooks do:

| Status | When |
|---|---|
| 503 | No network card. |
| 400 | A frame of the wrong length. |

This legacy driver doesn't negotiate link status, so a down link looks like a quiet one.

The stack's other half is `onFrame(frame)`. The kernel calls it once per received frame, in the order received. Each frame is an owned `Uint8Array` copy, never borrowed DMA memory, so the stack may keep it.

`timers` is `{now(), setTimeout(fn, ms), clearTimeout(id)}`, with `now()` in milliseconds. That is the kernel's `runtime-timers.js` plus its clock. TCP's retransmission timer works at 10 ms resolution, though a finer clock helps the round-trip estimate.

## Starting the network: `boot.js`

```js
import { startNetwork } from './net/boot.js';
const net = startNetwork({ link, timers, config, say });
// For each received-frame event:
net.onFrame(frame);
// For host/core:
platform.listen = net.listen;
```

- **No boot settings:** the kernel asks DHCP for an address on its own link and makes no other network request.
- **Boot settings,** for example `{"ping": "10.0.2.2", "fetch": "http://10.0.2.2:8000/blob", "serve": {"port": 8081, "bytes": 1048576}}`, ask for one echo, one GET, and a test pattern served on a port.
- **Reporting:** `say` gets one line per result, such as `DHCP 10.0.2.15 mask 255.255.255.0 via 10.0.2.2`, which the kernel logs as `WORS_METAL: net: <line>`. Failures are status codes, such as `failed: 504 no DHCP server answered`.
- **`net.ready`** settles when the boot settings are done.

`net.listen(host, port, onConnection)` is the host hooks' `listen` over this TCP. Each `conn` has `onData`, `write` and `close`. There is no loopback interface yet, so `127.0.0.1` listens on the card's address too. QEMU's `hostfwd` reaches it from the host machine.

## Measured in QEMU

Branch `claude/metal-net-qemu-proof` has its own glue, written before this contract, and runs this stack in the kernel. Under QEMU 10.0.13 user networking it does the following:
- takes a DHCP lease from 10.0.2.2;
- gets an echo reply from the gateway;
- fetches 1 MiB from a local server, with the bytes and User-Agent checked;
- serves 1 MiB back to the host;
- makes no request on a boot without settings.

| | Guest receives | Guest sends |
|---|---|---|
| TCG | 1.3 to 4 MB/s | 1.7 to 2.9 MB/s |
| KVM | about 30 MB/s | 16 to 18 MB/s |

Two lessons from that glue:
- **Keep polling while frames arrive.** That branch kept polling for 20 ms after the last frame, so a busy connection doesn't wait for the next 10 ms tick on every round trip.
- **The general-purpose kernel heap was too slow for TCP's allocations.** That branch used a size-class allocator.

## Not done

- DNS: fetching a host name gives 400.
- TLS: `https` gives 501.
- IP fragments: dropped, and sent with Don't Fragment.
- DHCP lease renewal.
- Buffering of out-of-order TCP segments: they are dropped, and the sender resends them.
- Interrupt-driven receive.
