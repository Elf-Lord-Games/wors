# Experimental WOrS boot image

This x86-64 image boots a freestanding Zig kernel through UEFI. The kernel owns
its stack, descriptor tables, page tables, and physical frame allocator. It
logs through COM1 and draws directly into the framebuffer. Periodic PIT
interrupts wake the kernel to poll QEMU's PS/2 keyboard and mouse. Press Space
to invert the colors and press it again to restore them. Mouse motion moves
the framebuffer cursor and the left button changes its fill. The kernel also
reports relative mouse motion and buttons on the serial console.
The kernel delivers raw set 2 keyboard press, repeat, and release events,
including extended keys, through the runtime event queue.
The image is intended for QEMU with OVMF and standard VGA. The Linux-based
desktop ISO is built separately.

On Ubuntu, install Zig 0.16.0 and the `qemu-system-x86`, `ovmf`, `fdisk`, and
`mtools` and `binutils` packages. Build and test from the repository root.

```sh
mkdir -p .cache/metal
zig test metal/memory.zig
bash metal/build-user-demo.sh
zig build-exe metal/boot.zig -target x86_64-uefi -O ReleaseSafe -femit-bin=.cache/metal/bootx64.efi
bash metal/make-image.sh .cache/metal/bootx64.efi .cache/metal/wors-metal.img
python3 metal/test-boot.py .cache/metal/wors-metal.img .cache/metal/smoke
```

The smoke test verifies the serial markers for the firmware handoff, memory,
heap, and timer. The guest runs three built-in x86-64 user-mode probes. One
returns a value to the kernel. Another verifies that the processor rejects
a read through a supervisor-only page mapping. The third probe verifies
that the user stack is non-executable. User heap pages and ELF segments
without an execute flag also use the processor's NX permission.
The kernel also loads a separately linked static ELF, verifies initialized
data and zeroed BSS, and checks its exit value. The boot fixture uses an
x86-64 `int 0x80` ABI with the syscall number in `rax`, arguments in
`rdi`, `rsi`, `r8`, and `r10`, and the result in `rax`. It exercises exit
(0), serial write (1), monotonic milliseconds (2), and read-only file access
(3). The file call takes an absolute path and byte length, followed by an
output pointer and capacity up to 8192 bytes. The fixture verifies every
byte of a fragmented file and checks that an undersized buffer or a buffer
mapped read-only returns an error. The fixture waits for the clock to
advance in user mode and checks the errors for a supervisor pointer and an
unknown syscall. Display calls report the dimensions (5) and copy a row of
RGBX pixels from user memory (4). QEMU checks the pixels submitted by the
freestanding C fixture against the framebuffer screenshot. The input call
(6) polls for a keyboard or pointer event. It returns zero when no event is
ready and one when it writes an event to a 16-byte aligned buffer.
The C fixture redraws after receiving keyboard and mouse events
from QEMU. Guest C code can use the syscall wrapper in `metal/user-api.h`.
Memory calls (7 and 8) allocate zeroed, page-aligned ranges from an 8 MiB user
heap and release them by base address. Physical pages are allocated on demand.
The fixture checks allocation across
two pages, invalid releases, and zeroing on reuse.
The x86-64 transition preserves the kernel's general registers and x87/SSE
state. The fixture begins with zeroed vector registers and checks that a
returning syscall preserves a live SSE value.

`make-image.sh` accepts `--user-program program.elf` after the optional desktop
checkout. It installs a trusted startup program at `/EFI/WORS/USER.ELF`.
On a VirtIO boot disk, the kernel reads the file from FAT32 and runs it in
user mode alongside QuickJS. The program uses the static ELF layout
in `metal/user-demo.ld` and returns zero through syscall 0. The current
loader accepts files up to 256 MiB and reserves a 256 MiB virtual image.
It reads ELF headers and segments directly from the disk in bounded batches.
Physical image pages are allocated only for ELF loadable segments. Each
program has a 2 MiB stack with a guard page. The disk demo reads a 192 KiB
asset, verifies writable zeroed data 3 MiB into its BSS, and writes 96 KiB
below the stack top. The startup program owns input while it runs. Syscall 9
yields to the kernel and returns zero when execution resumes. The test
serves the desktop over TCP while the program actively polls for input
without yielding, then sends a key to let it exit. Timer interrupts can
preempt the foreground program and the kernel resumes it on the next pass
through the event loop. A timer tick during a syscall takes effect when the
syscall returns. A load error or nonzero exit is logged on COM1.
`--worker-program worker.elf` installs a second startup executable at
`/EFI/WORS/WORKER.ELF`. The kernel alternates the two programs with separate
address spaces and register state. The foreground program owns the display
and input. The TCP smoke test checks that the background program retains
its private state and exits while the foreground program is still active.
The two startup programs can exchange messages using send (10) and receive
(11). Both calls take a user buffer address and byte length. A message holds
1 to 256 bytes, and each receiver has room for four messages. Calls return
the byte count on success and a negative error when they would block.
Receive returns zero after its peer exits and queued messages are drained.
Each startup program has its own descriptor table. Calls 13–19 open and read
regular files on the EFI disk, seek, fetch basic metadata, close descriptors,
and write to the console. Relative paths are resolved from the disk root.
The FAT boot volume holds read-only system assets and executables. The
JavaScript host owns user files, browser storage, network connections and DNS.
Call 12 sets the thread-local storage pointer. Calls 20–22 manage private
anonymous mappings in a separate 2 GiB address range. Reservations with
MAP_NORESERVE receive physical pages on first access and release them on
discard advice. The mlibc allocator also uses this address range. Each process
supports 128 file descriptors.
Calls 23–27 create and exit a thread, return its ID, and wait or wake on a
shared 32-bit value. Each process can schedule up to 64 threads that share
its address space and descriptors. Each thread has its own register state,
stack, and thread-local storage. Call 28 returns UTC milliseconds.
Calls 29–31 create process-local pipes, poll descriptors, and duplicate
descriptors. Duplicate file descriptors share a seek position. Poll and
blocking pipe operations suspend only the calling thread.
Call 32 returns the process ID. Call 33 reads and changes descriptor flags,
including close-on-exec and nonblocking mode.
Call 34 validates memory advice for a private anonymous mapping. Discard
advice clears the contents of backed pages while preserving the mapping
and its access permissions.
Call 35 counts the process’s backed user pages. Call 36 and
`/dev/urandom` supply bytes from the CPU’s RDRAND instruction when
available. The QEMU entropy test uses the `max` CPU model.
Call 37 reports the main thread's guarded two-megabyte stack range.
mlibc exposes the stack bounds of the main thread and created threads through
`pthread_getattr_np()`. File access checks use the boot filesystem's metadata.
Calls 38–40 suspend a sibling thread, resume it, or copy its saved user
registers while suspended. The scheduler preserves the thread's existing
wait state. The mlibc fixture verifies that a stopped worker makes no progress,
its saved stack pointer is in its pthread stack, and it resumes successfully.
Call 41 reports managed and presently free physical-page counts from the
frame allocator. mlibc exposes these through `sysconf()` for WebKit's heap
sizing and memory-pressure handling.
Calls 42 and 43 request a native child executable and collect its exit
status. The scheduler loads the executable from the boot disk into a new
address space and initializes its command-line arguments. The child fixture
starts two programs and receives their distinct exit statuses. Auxiliary
executables can be bundled with the repeatable `--auxiliary-program` option
to `make-image.sh`.
Calls 44–50 provide local UNIX sequenced-packet sockets, native descriptor
inheritance, cross-process readiness notifications, and child lifecycle
control. Messages support socket and shared-memory descriptor transfer.
Calls 51–53 allocate and map shared memory; mappings retain their backing
after a descriptor is closed. Call 54 enumerates FAT directory entries for
the native libc. The socket fixture verifies that data and changes to a
shared page are visible across separate guest address spaces.
Call 55 checks whether a user address range has physical backing. The native
kernel does not swap or evict backed user pages, so mlibc uses this check to
implement memory locking for WebKit's cryptographic memory pools.
The smoke test sends a request from the worker and verifies the renderer's
reply before the worker can exit.
The test sends Space
events, checks the framebuffer colors, and attaches a temporary FAT32 disk
via VirtIO. The kernel updates and flushes a preallocated test file, reads it
again after a fresh QEMU boot, and the host checks its final contents. The
guest also lists a nested directory and reads a
fragmented, long-named asset whose directory records cross a sector boundary.
FAT32 reads group adjacent clusters into a single device request. The test
saves logs and screenshots in the output directory. Use `--ovmf-code` and
`--ovmf-vars` for firmware outside the default Ubuntu paths.

The QuickJS-NG host test exercises evaluation, relative ES module imports,
promise jobs, exceptions, and cleanup using the kernel heap. A second image
embeds the statically linked engine. The guest imports a module with top-level
`await`, checks a regular expression and the kernel's UTC clock, and retains
the module while the kernel loop delivers timer, keyboard, and pointer events
through a bounded queue. The guest checks JavaScript `setTimeout` and `clearTimeout`
against the kernel's monotonic clock. Timer interrupts use a separate stack
while QuickJS waits for the block device. The trusted bootstrap script uses
`platform.files` to read and list the FAT32 fixture and `platform.system()` to
identify the guest as WOrS. The filesystem hooks are read-only.

```sh
git clone --depth 1 --branch v0.18.0 https://github.com/quickjs-ng/quickjs .cache/metal/quickjs-ng
git clone --depth 1 --branch v1.2.5 https://github.com/ifduyue/musl .cache/metal/musl
bash metal/test-quickjs.sh .cache/metal/quickjs-ng
bash metal/build-quickjs.sh .cache/metal/quickjs-ng .cache/metal/musl
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-runtime.img
python3 metal/test-boot.py .cache/metal/wors-runtime.img .cache/metal/runtime-smoke --quickjs
```

To package the desktop and verify access from QuickJS, pass the Git checkout
that contains the desktop assets. The builder copies the committed shell and
app files from that checkout's `HEAD` into `/wors` on the EFI System Partition.
The test boots this image as the only VirtIO disk.

```sh
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-desktop.img .
python3 metal/test-boot.py .cache/metal/wors-desktop.img .cache/metal/desktop-smoke --packaged-assets
```

For the HTTP smoke test, pass a checkout containing `host/core/host.js` and
`host/core/bytes.js` as the third argument to `build-quickjs.sh`. Rebuild the
desktop disk with that EFI binary and pass `--packaged-assets --host-core` to
`test-boot.py`. The guest runs the host core against the real FAT32 hooks.
Add `--network` to attach a transitional VirtIO NIC. The guest gets a DHCP
lease and runs the host on TCP port 8765. The test reaches it through a
QEMU port forward bound to the test machine's loopback address. Without a NIC
the test uses an in-memory connection.

The runtime build uses GNU binutils. Distribute runtime images with the
QuickJS-NG and musl notices in `.cache/metal/runtime-build/`.

## What standalone means for WOrS

The [WPE WebKit port](browser/README.md) documents the browser adapter, the
engine smoke test, and the current standalone cross-build dependency.

The release target is a bootable system with its own kernel and userspace. It
must run the existing desktop, Terminal, Browser, and apps. Verify that files
survive a cold reboot, keyboard and mouse input work, the Browser can reach
external sites, and an update can be rolled back. Run those checks in QEMU and
on one reference machine before changing the default ISO.

Kernel work starts with memory ownership, interrupts, timers, and device I/O.
In parallel, test candidate browser engines against the existing shell and
measure the native services each port would need. Use the same `/_host`
conformance tests for the current and replacement hosts so the desktop keeps
the same API contract.

Native code provides hardware access and the runtime needed to start WOrS.
The desktop and user-facing applications stay HTML, CSS, and JavaScript, and
WOrS talks to the host through HTTP. The FAT32 test file exercises block
persistence. User files remain in WOrS's web filesystem.
