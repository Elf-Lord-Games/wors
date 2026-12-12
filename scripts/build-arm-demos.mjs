// Reproducible ARMv4T smoke-test binaries, without a cross compiler.
// The demo interpreter loads one fixed ELF dependency and calls its entry;
// it is intentionally not a general-purpose symbol/relocation linker.
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const encode = text => new TextEncoder().encode(text);
function words(values, size = 4) {
  const bytes = new Uint8Array(values.length * size), view = new DataView(bytes.buffer);
  values.forEach((value, i) => size === 4 ? view.setUint32(i * size, value, true) : view.setUint16(i * size, value, true));
  return bytes;
}
function concat(...parts) {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
}

function elf(code, { pie = true, thumb = false, interpreter = null } = {}) {
  const bytes = new Uint8Array(256 + code.length), v = new DataView(bytes.buffer), base = pie ? 0 : 0x10000;
  bytes.set([127, 69, 76, 70, 1, 1, 1]);
  v.setUint16(16, pie ? 3 : 2, true); v.setUint16(18, 40, true); v.setUint32(20, 1, true);
  v.setUint32(24, base + 256 + Number(thumb), true); v.setUint32(28, 52, true);
  v.setUint32(36, 0x05000200, true); v.setUint16(40, 52, true); v.setUint16(42, 32, true); v.setUint16(44, interpreter ? 3 : 2, true);
  // PT_LOAD: whole file, plus a page of zero-filled BSS.
  v.setUint32(52, 1, true); v.setUint32(60, base, true);
  v.setUint32(68, bytes.length, true); v.setUint32(72, bytes.length + 4096, true);
  v.setUint32(76, 7, true); v.setUint32(80, 4096, true);
  // PT_DYNAMIC: just DT_NULL. The demo loader uses a fixed dependency path.
  v.setUint32(84, 2, true); v.setUint32(88, 224, true); v.setUint32(92, base + 224, true);
  v.setUint32(100, 8, true); v.setUint32(104, 8, true); v.setUint32(108, 6, true); v.setUint32(112, 4, true);
  if (interpreter) {
    const path = encode(interpreter + '\0');
    if (path.length > 64) throw new Error('demo interpreter path is too long');
    v.setUint32(116, 3, true); v.setUint32(120, 160, true); v.setUint32(124, base + 160, true);
    v.setUint32(132, path.length, true); v.setUint32(136, path.length, true); v.setUint32(140, 4, true);
    bytes.set(path, 160);
  }
  bytes.set(code, 256); return bytes;
}

function hello(text, { thumb = false, library = false } = {}) {
  const message = encode(text);
  if (thumb) return concat(words([
    0x2001, 0xa103, 0x2200 | message.length, 0x2704, 0xdf00, // write(1, text, length)
    0x2000, 0x2701, 0xdf00, // exit(0)
  ], 2), message);
  return concat(words([
    0xe3a00001, 0xe28f1014, 0xe3a02000 | message.length, 0xe3a07004, 0xef000000,
    0xe3a00000, library ? 0xe12fff1e : 0xe3a07001, library ? 0xe1a00000 : 0xef000000,
  ]), message);
}

function interpreter() {
  const code = [], labels = new Map(), patches = [];
  const emit = (...instructions) => code.push(...instructions);
  const label = name => labels.set(name, code.length * 4);
  const branch = (name, opcode = 0xea000000) => { patches.push({ index: code.length, name, opcode }); emit(0); };
  const adr = (register, name) => { patches.push({ index: code.length, name, register }); emit(0); };
  // Find auxv after argc, argv and envp; arguments/environment may have any length.
  emit(0xe1a0400d, 0xe4940004, 0xe0844100, 0xe2844004); // r4=sp; argc=*r4++; r4+=argc*4+4
  label('env'); emit(0xe4940004, 0xe3500000); branch('env', 0x1a000000);
  label('aux'); emit(0xe4940004, 0xe4948004, 0xe3500009); branch('found', 0x0a000000);
  emit(0xe3500000); branch('aux', 0x1a000000); branch('fail');
  label('found');
  adr(0, 'path'); emit(0xe3a01000, 0xe3a07005, 0xef000000); // open(path,O_RDONLY)
  emit(0xe3500000); branch('fail', 0xba000000); // negative errno
  emit(0xe1a04000, 0xe3a00000, 0xe3a01a01, 0xe3a02005, 0xe3a03002, 0xe3a05000,
    0xe3a070c0, 0xef000000); // mmap2(NULL,4096,READ|EXEC,PRIVATE,fd,0)
  emit(0xe3500000); branch('fail', 0xba000000);
  emit(0xe5901018, 0xe0800001, 0xe1a0e00f, 0xe12fff10); // call mapping + ELF e_entry
  emit(0xe1a00004, 0xe3a07006, 0xef000000, 0xe12fff18); // close(fd); bx AT_ENTRY
  label('fail');
  const failure = encode('ARM demo: could not load /lib/wors/libdemo.so\n');
  emit(0xe3a00002); adr(1, 'error');
  emit(0xe3a02000 | failure.length, 0xe3a07004, 0xef000000, 0xe3a0007f, 0xe3a07001, 0xef000000);
  label('path');
  const path = encode('/lib/wors/libdemo.so\0');
  labels.set('error', code.length * 4 + path.length);
  for (const patch of patches) {
    const delta = labels.get(patch.name) - (patch.index * 4 + 8);
    if (patch.register !== undefined) {
      if (delta < 0 || delta > 255) throw new Error('demo ADR is out of range');
      code[patch.index] = 0xe28f0000 | patch.register << 12 | delta;
    } else code[patch.index] = patch.opcode | (delta / 4 & 0x00ffffff);
  }
  return concat(words(code), path, failure);
}

export async function buildARMDemos() {
  const loader = '/lib/wors/ld-demo.so';
  const files = {
    'dynamic-hello.elf': elf(hello('Hello from dynamic ET_EXEC!\n'), { pie: false, interpreter: loader }),
    'pie-hello.elf': elf(hello('Hello from ARM PIE!\n'), { interpreter: loader }),
    'thumb-pie.elf': elf(hello('Hello from Thumb PIE!\n', { thumb: true }), { thumb: true, interpreter: loader }),
    'ld-demo.so': elf(interpreter()),
    'libdemo.so': elf(hello('Hello from the shared ARM library.\n', { library: true })),
  };
  for (const [name, bytes] of Object.entries(files)) {
    if (bytes.length > 4096) throw new Error(`demo ${name} exceeds the loader's single-page mapping`);
    await writeFile(new URL('../examples/arm/' + name, import.meta.url), bytes);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await buildARMDemos();
