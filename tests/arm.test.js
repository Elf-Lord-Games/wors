import test from 'node:test';
import assert from 'node:assert/strict';
import { runARM } from '../os/arm/run.js';
import { loadELF } from '../os/arm/elf.js';
import { Linux } from '../os/arm/linux.js';
import { Memory } from '../os/arm/memory.js';
import { elf, words, helloARM, helloThumb, dynamicELF } from './fixtures/elf.js';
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

function auxv(image) {
  const m = image.memory;
  let p = image.sp + 4 * (m.load32(image.sp) + 2);
  while (m.load32(p)) p += 4;
  const values = new Map();
  for (p += 4; m.load32(p); p += 8) values.set(m.load32(p), m.load32(p + 4) >>> 0);
  return values;
}

for (const pie of [false, true]) {
  test(`dynamic ${pie ? 'PIE' : 'ET_EXEC'} starts its interpreter with Linux auxv and zeroed BSS`, () => {
    const program = dynamicELF(words([0xe3a07001, 0xef000000]), { interpreter: '/lib/ld-test.so', pie });
    const interpreter = dynamicELF(words([0x2701, 0xdf00], 2), { thumb: true });
    const image = loadELF(program, { interpreter, argv: ['/bin/test', 'arg'], env: ['LD_LIBRARY_PATH=/lib'] });
    const aux = auxv(image), base = pie ? 0x10000000 : 0x10000;
    assert.equal(image.entry, 0x20000101);
    assert.equal(aux.get(3), base + 52); assert.equal(aux.get(5), 3);
    assert.equal(aux.get(7), 0x20000000); assert.equal(aux.get(9), base + 256);
    assert.equal(image.brk, base + 8192); assert.equal(image.sp % 16, 0);
    assert.equal(image.memory.load32(base + 512), 0);
    assert.equal(image.memory.string(aux.get(31)), '/bin/test');
  });
}

test('guest interpreter opens/maps a shared object, calls it, and transfers to AT_ENTRY', async () => {
  const code = [
    0xe59d8044, // ldr r8,[sp,#68]: AT_ENTRY with one argv and an empty env
    0, // adr r0,library pathname
    0xe3a01000, 0xe3a07005, 0xef000000, // open(path, O_RDONLY)
    0xe1a04000, 0xe3a00000, 0xe3a01a01, 0xe3a02005, 0xe3a03002, 0xe3a05000,
    0xe3a070c0, 0xef000000, // mmap2(NULL,4096,PROT_READ|PROT_EXEC,MAP_PRIVATE,fd,0)
    0xe1a0e00f, 0xe12fff10, // call mapped code with mov lr,pc; bx r0
    0xe12fff18, // bx r8
  ];
  code[1] = 0xe28f0000 | (code.length * 4 - 12);
  const instructions = words(code), path = new TextEncoder().encode('/lib/libanswer.so\0');
  const payload = new Uint8Array(instructions.length + path.length); payload.set(instructions); payload.set(path, instructions.length);
  const files = new Map([
    ['/lib/ld-test.so', dynamicELF(payload)],
    ['/lib/libanswer.so', words([0xe3a00025, 0xe12fff1e])], // return 37
  ]);
  const opened = [];
  const fs = { stat: async p => files.has(p) ? { type: 'file', size: files.get(p).length } : null,
    readBlob: async p => { opened.push(p); if (!files.has(p)) throw new Error('not found'); return new Blob([files.get(p)]); } };
  for (const pie of [false, true]) {
    const result = await runARM(dynamicELF(words([0xe3a07001, 0xef000000]), { interpreter: '/lib/ld-test.so', pie }), { fs, env: [] });
    assert.equal(result.exitCode, 37); assert.deepEqual(result.unsupportedSyscalls, []);
  }
  assert.deepEqual(opened, ['/lib/ld-test.so', '/lib/libanswer.so', '/lib/ld-test.so', '/lib/libanswer.so']);
});

test('dynamic loader rejects missing, malformed, recursive, and overlapping interpreters', async () => {
  const program = dynamicELF(words([0xeafffffe]), { interpreter: '/lib/ld-test.so' });
  assert.throws(() => loadELF(program), /missing interpreter \/lib\/ld-test.so/);
  await assert.rejects(runARM(program), /cannot read interpreter \/lib\/ld-test.so/);
  await assert.rejects(runARM(program, { fs: { readBlob: async () => { throw new Error('not found'); } } }), /ld-test.so: not found/);
  assert.throws(() => loadELF(program, { interpreter: program }), /another interpreter/);
  const fixed = dynamicELF(words([0xeafffffe]), { interpreter: '/lib/ld-test.so', pie: false });
  assert.throws(() => loadELF(fixed, { interpreter: helloARM() }), /overlap/);
  assert.throws(() => loadELF(program, { interpreter: new Uint8Array(2) }), /truncated/);
  const broken = program.slice(); broken[160] = 65;
  assert.throws(() => loadELF(broken), /absolute/);
  const unclosed = program.slice(); unclosed[175] = 65;
  assert.throws(() => loadELF(unclosed), /NUL-terminated/);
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
  assert.equal(await linux.syscall(180, new Int32Array([fd, buf, 2, 123, 1, 0])), 2);
  assert.equal(new TextDecoder().decode(image.memory.read(buf, 2)), 'yz');
  assert.equal(linux.fd(fd).pos, 3); // pread64 does not change the open file offset.
  assert.equal(await linux.syscall(180, new Int32Array([fd, buf, 2, 0, 0, -1])), -22);
  assert.equal(await linux.syscall(999, new Int32Array(7)), -38);
  assert.equal(await linux.syscall(3, new Int32Array([123, buf, 3])), -9);
});
test('the ARM interpreter itself runs inside QuickJS WebAssembly', async () => {
  const bundle = await build({ stdin: { contents: `import { runARM } from './os/arm/run.js'; globalThis.runARM = runARM;`, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife' });
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  let output = '';
  const vm = await createVM({ fixture: helloThumb(), dynamic: dynamicELF(words([0xeafffffe]), { interpreter: '/lib/ld-test.so' }),
    interpreter: dynamicELF(words([0x202b, 0x2701, 0xdf00], 2), { thumb: true }), TextDecoder, TextEncoder, performance, crypto,
    setTimeout, stdout: b => { output += new TextDecoder().decode(b); }, finish: result => finish(result) });
  try {
    vm.evaluate(bundle.outputFiles[0].text);
    // Typed array bindings are references; fetch-style buffers are copied by value.
    vm.evaluate(`runARM(new Uint8Array(Array.from(fixture)), { stdout }).then(finish);`);
    assert.equal((await done).exitCode, 9); assert.equal(output, 'thumb\n');
    const dynamicDone = new Promise(resolve => { finish = resolve; });
    // The callback already bound into the VM delegates to this mutable closure.
    vm.evaluate(`runARM(new Uint8Array(Array.from(dynamic)), {
      fs: { readBlob: async () => ({ arrayBuffer: async () => new Uint8Array(Array.from(interpreter)).buffer }) }
    }).then(finish);`);
    assert.equal((await dynamicDone).exitCode, 43);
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

for (const [name, message] of [['dynamic-hello', 'Hello from dynamic ET_EXEC!'], ['pie-hello', 'Hello from ARM PIE!'], ['thumb-pie', 'Hello from Thumb PIE!']]) {
  test(`bundled ${name} demo loads its ELF dependency and exits successfully`, async () => {
    const files = new Map();
    for (const file of ['ld-demo.so', 'libdemo.so']) files.set('/lib/wors/' + file, await readFile(new URL('../examples/arm/' + file, import.meta.url)));
    const fs = { stat: async path => files.has(path) ? { type: 'file', size: files.get(path).length } : null,
      readBlob: async path => { assert.ok(files.has(path), path); return new Blob([files.get(path)]); } };
    let output = '';
    const bytes = await readFile(new URL('../examples/arm/' + name + '.elf', import.meta.url));
    const result = await runARM(bytes, { fs, args: ['one', 'two'], env: ['DEMO=test', 'HOME=/home/user'],
      stdout: bytes => { output += new TextDecoder().decode(bytes); } });
    assert.equal(result.exitCode, 0); assert.deepEqual(result.unsupportedSyscalls, []);
    assert.equal(output, `Hello from the shared ARM library.\n${message}\n`);
  });
}

test('bundled demo interpreter reports a missing shared ELF dependency', async () => {
  let stderr = '';
  const fs = { stat: async () => null,
    readBlob: async path => { assert.equal(path, '/lib/wors/ld-demo.so'); return new Blob([await readFile(new URL('../examples/arm/ld-demo.so', import.meta.url))]); } };
  const result = await runARM(await readFile(new URL('../examples/arm/pie-hello.elf', import.meta.url)), {
    fs, stderr: bytes => { stderr += new TextDecoder().decode(bytes); },
  });
  assert.equal(result.exitCode, 127); assert.match(stderr, /could not load \/lib\/wors\/libdemo.so/);
});
