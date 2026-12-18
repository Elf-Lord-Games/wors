# What WPE WebKit asks of the kernel

This checklist comes from recording every Linux system call WPE WebKit 2.54.0
made while WOrS ran on it. The build is the software-only one in the
[README](README.md): no OpenGL, no JIT. The run was the engine probe's boot
test (sign in, desktop, Terminal, write a file, reload, restart), and it passed
5 of 5. Measured on 2026-12-16 on Debian 13; the kernel column is `07f2fd0`.

WOrS's own kernel needs none of this. It is the native floor under the one
trusted engine program.

## Sizes

Highest values in one process:

| | WebKit used | Kernel limit today |
|---|---|---|
| Address space, default settings | 128 GiB | 64 MiB of mappings |
| Address space, smallest tested that works | 1.7 GiB (passes with a 2 GiB limit, fails with 1 GiB) | 64 MiB |
| Threads | 33 created in the web process, 15 in the network process, 10 in the browser process | 16 |
| Descriptors | number 43 | 32 |
| Message | 3,840 bytes, plus a descriptor | 256 bytes |
| Shared memory object | 4,096,000 bytes (one 1280x800 frame) | none |

These settings bring the address space down from 128 GiB:

```sh
GIGACAGE_ENABLED=0 JSC_structureHeapSizeInKB=65536 JSC_useWasmFastMemory=0
```

The run also set `MALLOC_ARENA_MAX=1`, which only matters to glibc.
`GIGACAGE_ENABLED=0` turns off a WebKit hardening feature, so it should come
back once large reservations work.

Peak memory of the web process was 164 MiB with the default settings and about
550 MiB with `JSC_useWasmFastMemory=0`. Large, cheap reservations are worth
having for that reason too.

## Needed, and missing today

In suggested order:

1. **Pages allocated on first touch.** `WORS_MAP_ANONYMOUS` allocates and clears
   every writable page at once. WebKit maps far more than it touches, so this
   needs a page-fault handler, and mappings well beyond 64 MiB.
2. **Higher limits** for threads, descriptors, and message size.
3. **Shared memory.** Create, set the size, and map it in two processes, one of
   them read-only. A run creates hundreds to about 1,750 objects in the network
   process alone, most of them about 8 KiB, so creating and freeing them must be
   cheap and must not leak.
4. **Connected message sockets.** `socketpair(SOCK_SEQPACKET)`, `sendmsg`, and
   `recvmsg`, non-blocking, with message boundaries kept and a descriptor
   attached.
5. **Starting a process.** The browser process starts one network process and
   one web process, and hands each a socket. The patch opens WebKit's
   `WPEProcessManager` hook, which was Android-only, so this can be one native
   call: start this program, with these arguments and this one descriptor.
6. **Stopping a thread.** The garbage collector stopped a thread 16 times over
   the two launches, through `SIGUSR1` and `sigsuspend`. It needs the stopped
   thread's registers.
7. **Random bytes.** Every process reads `/dev/urandom` or calls `getrandom`.
   The kernel has no random source. WebCrypto and session tokens depend on it,
   so it must be a real one, such as RDSEED or virtio-rng, and it must fail
   rather than return predictable bytes.
8. **Directory listing**, for fonts and storage.
9. **Writable files**, in the network process only: SQLite databases for
   IndexedDB, localStorage, and service workers, plus temporary blob files. The
   calls are create, `pwrite`, `ftruncate`, `fdatasync`, `link`, `unlink`,
   `mkdir`, and `rmdir`. Please carry these over IPC to the JavaScript host
   instead of adding native file-write calls.
10. **HTTP to `127.0.0.1:8765`**, in the network process only, 33 connections
    over the two launches. WebKit needs no change to send these through the
   JavaScript host. In the libc, `connect` asks the host to open the connection
   and gets a local stream back. A Linux stand-in for that libc passed 5 of 5
   with no network socket created in any WebKit process
   (`linux-test/host-connect.c`). It covers loopback IPv4 only, not DNS.

## Not needed

- `epoll`: never called. `poll` is enough.
- `fork`: processes are only started, never copied.
- Executable anonymous memory: none was mapped.
- Any graphics device: no `ioctl` was made.
- Native threads outside the engine, or any other native program.

## Probably avoidable, not tested

- `timerfd` and `eventfd`: WebKit and GLib compile without them.
- File locks: only the network process opens the databases, so locks that always
  succeed may do.
- `inotify`, D-Bus, and netlink: GIO uses them for optional features. D-Bus's
  session socket was already missing in this run.
