// The WASI demo programs in examples/wasi/, built with Clang and wasi-libc.
// No native toolchain needed: YoWASP's Clang is itself a WebAssembly program.
//
//   npm install --no-save @yowasp/clang@22.0.0-git20695-13
//   node scripts/build-wasi-demos.mjs
//
// The .wasm files are committed, so `npm run build` doesn't need Clang.
import { readFile, writeFile } from 'node:fs/promises';

const { runClang } = await import('@yowasp/clang');
const dir = new URL('../examples/wasi/', import.meta.url);
for (const name of ['hello', 'wc', 'cp', 'spin']) {
  const source = await readFile(new URL(`${name}.c`, dir), 'utf8');
  const out = await runClang(['clang', '--target=wasm32-wasip1', '-Os', '-s', `${name}.c`, '-o', `${name}.wasm`], { [`${name}.c`]: source });
  await writeFile(new URL(`${name}.wasm`, dir), out[`${name}.wasm`]);
  console.log(`examples/wasi/${name}.wasm  ${out[`${name}.wasm`].length} bytes`);
}
