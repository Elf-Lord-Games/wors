# WASI programs

WOrS runs WebAssembly programs built for WASI (`wasm32-wasip1`), the standard
system interface for WebAssembly. Open Terminal and try:

```sh
wasi-hello one "two words"
echo hello | wasi-hello --stdin
wasi-wc WASI-demos.md
cat WASI-demos.md | wasi-wc
wasi-cp -u WASI-demos.md LOUD.md
qjs -e "console.log(6 * 7)"
wasi-spin                      # then Ctrl+C, or kill it in Task Manager
```

`wasm ./program.wasm args...` runs any `.wasm` file, and so does `./program.wasm`
or double-clicking it in Files. The programs in `/bin` are ordinary `.wasm` files
without the extension: Terminal tells WebAssembly from ARM ELF by the first four
bytes.

| Command | Source | What it exercises |
| --- | --- | --- |
| `wasi-hello` | `hello.c` | Arguments, environment, clocks, random numbers, stdin (`--stdin`) |
| `wasi-wc` | `wc.c` | Reading stdin, or files through the preopened folders |
| `wasi-cp` | `cp.c` | Creating and writing files (`-u` uppercases on the way) |
| `wasi-spin` | `spin.c` | A loop that never ends, for Ctrl+C and Task Manager |
| `qjs` | [QuickJS-ng](https://github.com/quickjs-ng/quickjs) 0.18.0 | A real third-party WASI program: `qjs-wasi.wasm` from QuickJS-ng's release, unmodified (MIT, see `quickjs-ng/LICENSE`) |

A program sees two folders: the one you ran it in (as `.`) and your home
(`/home/user`). Paths outside them fail with "Capabilities insufficient", as in
other WASI runtimes. That's WASI's sandbox, not WOrS's: `wasi-wc ../x` from
`~/src` can't read `~/x` through `.`, but `wasi-wc /home/user/x` can.

## Building them

They're C, compiled with Clang and wasi-libc. You don't need a native
toolchain: [YoWASP](https://yowasp.org)'s Clang is itself a WebAssembly
program on npm.

```sh
npm install --no-save @yowasp/clang@22.0.0-git20695-13
node scripts/build-wasi-demos.mjs
```

The build is reproducible, and the `.wasm` files are committed, so
`npm run build` doesn't need Clang. Any WASI toolchain works the same way, for
example `clang --target=wasm32-wasip1 -Os -s hello.c -o hello.wasm` with the
[wasi-sdk](https://github.com/WebAssembly/wasi-sdk), or
`cargo build --target wasm32-wasip1` for Rust.

How the runner works, and what WASI calls it has, is in `docs/wasi.md` in the WOrS repository.
