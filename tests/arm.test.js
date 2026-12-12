import test from 'node:test';
import assert from 'node:assert/strict';
import { runARM } from '../os/arm/run.js';
import { loadELF } from '../os/arm/elf.js';
import { Linux } from '../os/arm/linux.js';
import { Memory } from '../os/arm/memory.js';
import { elf, words, helloARM, helloThumb } from './fixtures/elf.js';
import { createVM } from '../runtime/bridge.js';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

for (const [name, fixture, text, code] of [['ARM', helloARM, 'hello\n', 7], ['Thumb', helloThumb, 'thumb\n', 9]]) {
  test(`executes ${name} ELF machine code and Linux write/exit syscalls`, async () => {
    let output = '';
    const result = await runARM(fixture(), { stdout: b => { output += new TextDecoder().decode(b); } });
    assert.equal(output, text); assert.equal(result.exitCode, code);
  });
}
test('Linux stack carries argc and ARM/Thumb interworking executes BX', async () => {
  const argc = elf(words([0xe59d0000, 0xe3a07001, 0xef000000]));
  assert.equal((await runARM(argc, { args: ['one', 'two'] })).exitCode, 3);
  const mixed = elf(words([0xe28f3001, 0xe12fff13]).map(x => x), words([0x2017, 0x2701, 0xdf00], 2));
  assert.equal((await runARM(mixed)).exitCode, 23);
});
test('rejects incompatible and malformed executables before execution', () => {
  for (const mutate of [v => v.setUint16(18, 183, true), v => v.setUint16(16, 3, true), v => v.setUint32(52, 3, true), v => v.setUint32(68, 0x7fffffff, true)]) {
    const bytes = helloARM(); mutate(new DataView(bytes.buffer)); assert.throws(() => loadELF(bytes), /Cannot execute ARM ELF/);
  }
  assert.throws(() => loadELF(new Uint8Array(2)), /truncated/);
});
test('bounded execution terminates loops and memory faults', async () => {
  await assert.rejects(runARM(elf(words([0xeafffffe])), { maxInstructions: 100 }), /instruction limit/);
  await assert.rejects(runARM(elf(words([0xe3a00000, 0xe5901000]))), /memory fault/);
  const m = new Memory(4096); assert.throws(() => m.map(4096, 8192), /memory limit/);
});
test('Linux file descriptors persist writes through the WOrS filesystem adapter', async () => {
  const files = new Map([['/home/user/input', new TextEncoder().encode('abc')]]);
  const fs = {
    stat: async p => files.has(p) ? { type: 'file', size: files.get(p).length } : null,
    readBlob: async p => new Blob([files.get(p)]),
    write: async (p, b) => { files.set(p, new Uint8Array(b)); },
  };
  const image = loadELF(helloARM()), linux = new Linux(image, { fs });
  const ptr = image.sp - 4096, buf = ptr + 64;
  image.memory.write(ptr, new TextEncoder().encode('input\0'));
  let r = new Int32Array([ptr, 2]); const fd = await linux.syscall(5, r);
  assert.equal(await linux.syscall(3, new Int32Array([fd, buf, 3])), 3);
  assert.equal(new TextDecoder().decode(image.memory.read(buf, 3)), 'abc');
  await linux.syscall(19, new Int32Array([fd, 0, 0]));
  image.memory.write(buf, new TextEncoder().encode('xyz'));
  assert.equal(await linux.syscall(4, new Int32Array([fd, buf, 3])), 3);
  assert.equal(new TextDecoder().decode(files.get('/home/user/input')), 'xyz');
  assert.equal(await linux.syscall(999, new Int32Array(7)), -38);
  assert.equal(await linux.syscall(3, new Int32Array([123, buf, 3])), -9);
});
test('the ARM interpreter itself runs inside QuickJS WebAssembly', async () => {
  const bundle = await build({ stdin: { contents: `import { runARM } from './os/arm/run.js'; globalThis.runARM = runARM;`, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife' });
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  let output = '';
  const vm = await createVM({ fixture: helloThumb(), TextDecoder, TextEncoder, performance, crypto,
    setTimeout, stdout: b => { output += new TextDecoder().decode(b); }, finish });
  try {
    vm.evaluate(bundle.outputFiles[0].text);
    // Typed array bindings are references; fetch-style buffers are copied by value.
    vm.evaluate(`runARM(new Uint8Array(Array.from(fixture)), { stdout }).then(finish);`);
    assert.equal((await done).exitCode, 9); assert.equal(output, 'thumb\n');
  } finally { vm.dispose(); }
});
test('compiler-produced static C executable receives argv and writes a file', async () => {
  const bytes = new Uint8Array(await readFile(new URL('../examples/arm/hello.elf', import.meta.url)));
  const files = new Map(); let output = '';
  const fs = { stat: async p => files.has(p) ? { type: 'file', size: files.get(p).length } : null,
    write: async (p, bytes) => files.set(p, new Uint8Array(bytes)), readBlob: async p => new Blob([files.get(p)]) };
  const result = await runARM(bytes, { fs, args: ['-f', 'hello'], stdout: b => { output += new TextDecoder().decode(b); } });
  assert.equal(result.exitCode, 0);
  assert.match(output, /Hello from ARMv4T/); assert.match(output, /argument: hello/);
  assert.equal(new TextDecoder().decode(files.get('/home/user/arm-output.txt')), 'Written by an ARM Linux executable.\n');
});
