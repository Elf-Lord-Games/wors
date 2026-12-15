# WASI programs in WOrS

WOrS runs command-line programs compiled to WebAssembly for WASI preview 1
(`wasm32-wasip1`). WASI is WebAssembly's standard system interface: a list of
about 45 functions such as `fd_read`, `path_open` and `clock_time_get` that a
program imports instead of making Linux syscalls. Clang, Rust, Go, Zig and
others can all target it, so a `.wasm` built for wasmtime or Node's `node:wasi`
runs in WOrS unchanged.

```text
user@wors:~$ wasi-hello one "two words"
user@wors:~$ cat WASI-demos.md | wasi-wc
user@wors:~$ wasm ./program.wasm args...      # any .wasm file
user@wors:~$ ./program.wasm args...           # the same, found by its signature
user@wors:~$ qjs -e "console.log(6 * 7)"      # QuickJS-ng, a real third-party WASI build
```

Double-clicking a `.wasm` file in Files runs it in Terminal. The demos and their
C source are in [`examples/wasi/`](../examples/wasi/README.md).

## How it runs

1. Terminal sees the `\0asm` signature (the first four bytes of the file) and
   starts a process with architecture `wasm32-wasi`, so it shows up in Task
   Manager and `ps`.
2. [`os/run.js`](../os/run.js) starts a module Web Worker,
   [`os/wasi/worker.js`](../os/wasi/worker.js), and sends it the path, the
   arguments, the environment, the working folder and the bytes of stdin.
3. The worker fetches the program from the kernel (`GET fs/...`), compiles it
   with the browser's `WebAssembly.compile`, and instantiates it with the
   imports from [`os/wasi/wasi.js`](../os/wasi/wasi.js).
4. WASI calls are synchronous, so file calls go to the kernel as synchronous
   `XMLHttpRequest`s from the worker: `GET`, `PUT`, `PROPFIND`, `MKCOL`,
   `DELETE` and `MOVE` on `fs/`, the same WebDAV requests every app makes.
   Workers may still use synchronous XHR, and the kernel (the service worker)
   answers them like any other request.
5. Every write to stdout or stderr is posted to Terminal as it happens, so
   output streams, pipes (`wasi-hello | wc -l`) and redirects (`> file`) work
   as they do for the ARM runner.
6. Ctrl+C, closing the Terminal, or killing the process (`kill`, Task Manager,
   `DELETE sys/proc/<pid>`) terminates the worker. A program in an endless loop
   can't ignore it.

When the program exits, Terminal prints its exit status. If it called anything
WOrS doesn't support, those calls returned `ENOSYS` (errno 52) and Terminal
lists them afterwards, as it does for ARM syscalls.

### Why this is still a web app

WOrS's rule is that it stays a web app ([roadmap](roadmap.md#webassembly-power-when-we-need-it)).
The built-in apps run in QuickJS, but WASI programs run on the browser's own
WebAssembly engine, not on a WebAssembly interpreter inside QuickJS. That fits
the rule:

- **It's how a web page runs WebAssembly.** A Web Worker calling
  `WebAssembly.instantiate` is plain web platform. No plugin, native helper or
  host API is involved, and it works the same in WOrS Lite, the desktop app and
  on bare metal.
- **The system interface is still WOrS's.** The program never touches the
  browser directly. Its only imports are the WASI functions, and those are
  JavaScript that turns each call into one of WOrS's HTTP syscalls. Open
  DevTools > Network and you can watch `wasi-cp` copy a file.
- **QuickJS is for code WOrS has to control, not for speed.** Apps run in
  QuickJS so the OS can bridge, inspect and stop them. A WASI program is
  already sandboxed by WebAssembly itself (it can only reach what it imports),
  and it can be stopped by terminating its worker. Running it in QuickJS would
  make it hundreds of times slower and add no safety.
- **It's the same reason the kernel is QuickJS compiled to WebAssembly.**
  WebAssembly is a web standard. Using it where JavaScript is too slow, or
  where good code already exists in another language, is what the roadmap
  allows.

## What a program can see

- **Arguments** are the program's path followed by its arguments.
- **Environment:** `HOME`, `USER`, `PWD`, `PATH`, `LANG=C.UTF-8` and
  `TERM=dumb`.
- **Folders:** two preopened directories, `.` (the folder you ran it in) and
  `/home/user`. wasi-libc maps relative paths to `.` and absolute ones to the
  longest preopen that matches, so `cat ./x` and `cat /home/user/x` both work.
  Anything outside them, including `..` past the top of `.`, fails with
  `ENOTCAPABLE` ("Capabilities insufficient"), as in wasmtime. Run a program
  from `/` to give it the whole filesystem.
- **stdin** is whatever was piped in (`echo hi | prog`), read up front.
  Without a pipe, stdin is empty.
- **Clocks:** realtime and monotonic (from `performance.now()`), plus process
  and thread CPU time approximated by elapsed time.
- **Random numbers** from `crypto.getRandomValues`.

## Coverage

All 46 WASI preview 1 functions are imported. Ones WOrS can't do return
`ENOSYS` and are listed when the program exits.

| Group | Functions | Status |
| --- | --- | --- |
| Arguments and environment | `args_get`, `args_sizes_get`, `environ_get`, `environ_sizes_get` | Supported |
| Clocks | `clock_time_get`, `clock_res_get` | Supported |
| Random | `random_get` | Supported |
| Process | `proc_exit`, `sched_yield` | Supported |
| Process | `proc_raise` | `ENOSYS` |
| Polling | `poll_oneoff` | Clocks and file/stdin/stdout readiness. Sleeps busy-wait (see limits) |
| File data | `fd_read`, `fd_write`, `fd_pread`, `fd_pwrite`, `fd_seek`, `fd_tell`, `fd_close`, `fd_sync`, `fd_datasync`, `fd_allocate`, `fd_advise`, `fd_renumber` | Supported |
| File status | `fd_fdstat_get`, `fd_fdstat_set_flags` (append), `fd_fdstat_set_rights`, `fd_filestat_get`, `fd_filestat_set_size`, `path_filestat_get` | Supported |
| Timestamps | `fd_filestat_set_times`, `path_filestat_set_times` | `ENOSYS` (WOrS sets modification times itself) |
| Directories | `fd_prestat_get`, `fd_prestat_dir_name`, `fd_readdir`, `path_create_directory`, `path_remove_directory` | Supported |
| Paths | `path_open` (create, exclusive, truncate, directory), `path_rename`, `path_unlink_file` | Supported |
| Links | `path_readlink` | `EINVAL` (there are no symlinks to read) |
| Links | `path_link`, `path_symlink` | `ENOSYS` |
| Sockets | `sock_accept`, `sock_recv`, `sock_send`, `sock_shutdown` | `ENOSYS` |

A module that imports anything else is refused with `501 Not Implemented`
before it starts: Emscripten builds (which import `env`), the older
`wasi_unstable` snapshot, and WASI preview 2 components. A file that isn't
valid WebAssembly is `415 Unsupported Media Type`. A trap (an out-of-bounds
access, `unreachable`) prints `wasm trap: ...` and exits with status 134, like
an abort.

## Limits

- **Sleeping busy-waits.** `sleep()` and `poll_oneoff` timeouts spin on the
  clock, because blocking a worker properly (`Atomics.wait`) needs
  `SharedArrayBuffer`, and that needs cross-origin isolation, which would stop
  WOrS embedding other sites. A sleeping program uses a CPU core.
- **stdin isn't interactive.** It's read in full before the program starts,
  so a program can't prompt you and wait for a line. Pipe its input in.
- **Files are read whole.** Opening a file reads all of it, and writes go back
  to the filesystem on close, `fd_sync` or exit. Fine for documents and source
  code; slow for gigabytes. Two programs writing the same file at once each
  write their own copy, and the last to close wins.
- **Output is capped** at 64 MiB per program, to keep a runaway loop from
  filling the Terminal.
- **No threads** (`wasi-threads`), no sockets, no symlinks, no signals other
  than being killed, and no WASI preview 2.
- **Tested in Chromium** (Playwright) and Edge. Firefox and Safari also allow
  synchronous XHR in workers, but the runner hasn't been tested there.

## Tests

- `tests/wasi.test.js` (`npm test`) runs the demos and QuickJS-ng in Node
  against an in-memory filesystem: arguments, stdin, files, the preopen
  sandbox, `ENOSYS` listing and the refusal of non-WASI modules.
- `tests/browser/wasi.spec.js` (`npx playwright test`) runs them in Terminal:
  hello, pipes and redirects, reading and writing files through the preopens,
  QuickJS-ng, opening from Files, Ctrl+C and kill, and a WOrS hosted at a
  subpath.
