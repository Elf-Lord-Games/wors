import { Memory, PAGE, align } from './memory.js';

export function loadELF(input, { argv = ['/bin/program'], env = ['PATH=/bin:/usr/bin', 'HOME=/home/user', 'TERM=dumb'], random } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const fail = message => { throw new Error(`Cannot execute ARM ELF: ${message}`); };
  if (bytes.length < 52) fail('truncated ELF header');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, false) !== 0x7f454c46) fail('not an ELF file');
  if (bytes[4] !== 1 || bytes[5] !== 1 || bytes[6] !== 1) fail('expected 32-bit little-endian ELF');
  if (v.getUint16(18, true) !== 40) fail('expected an ARM executable (EM_ARM)');
  if (v.getUint16(16, true) !== 2) fail('only fixed-address static ET_EXEC programs are supported; PIE/shared libraries need a dynamic loader');
  if (v.getUint32(36, true) & 0x400) fail('hard-float ABI requires an FPU; use -march=armv4t -mfloat-abi=soft');
  const entry = v.getUint32(24, true), phoff = v.getUint32(28, true);
  const phsize = v.getUint16(42, true), phnum = v.getUint16(44, true);
  if (v.getUint32(20, true) !== 1 || phsize !== 32 || !phnum || phnum > 1024 || phoff + phsize * phnum > bytes.length) fail('invalid program header table');
  const memory = new Memory(), segments = [];
  let end = 0, phdr = 0;
  for (let i = 0; i < phnum; i++) {
    const h = phoff + i * phsize, type = v.getUint32(h, true);
    if (type === 3 || type === 2) fail('dynamic linking is not supported; compile with -static -no-pie');
    if (type === 6) phdr = v.getUint32(h + 8, true);
    if (type !== 1) continue;
    const offset = v.getUint32(h + 4, true), addr = v.getUint32(h + 8, true);
    const filesz = v.getUint32(h + 16, true), memsz = v.getUint32(h + 20, true), flags = v.getUint32(h + 24, true);
    if (filesz > memsz || offset + filesz > bytes.length || addr < PAGE || addr + memsz > 0x40000000) fail('invalid or oversized load segment');
    if (memsz) memory.map(addr, memsz, (flags & 4 ? 1 : 0) | (flags & 2 ? 2 : 0) | (flags & 1 ? 4 : 0), true);
    memory.write(addr, bytes.subarray(offset, offset + filesz), true);
    if (phoff >= offset && phoff + phsize * phnum <= offset + filesz) phdr = addr + phoff - offset;
    segments.push({ addr, memsz, flags }); end = Math.max(end, addr + memsz);
  }
  const codeEntry = entry & ~1;
  if (!segments.some(s => s.flags & 1 && codeEntry >= s.addr && codeEntry < s.addr + s.memsz)) fail('entry point is not in an executable segment');
  const stackTop = 0x7ff00000;
  memory.map(stackTop - 1024 * 1024, 1024 * 1024, 3);
  let sp = stackTop;
  const pushBytes = b => { sp -= b.length; if (sp < stackTop - 1024 * 1024) fail('arguments exceed the stack size'); memory.write(sp, b); return sp; };
  const pushString = s => pushBytes(new TextEncoder().encode(String(s) + '\0'));
  const argPointers = argv.map(pushString), envPointers = env.map(pushString);
  const platform = pushString('v4l'), execfn = pushString(argv[0] || '/bin/program');
  const entropy = new Uint8Array(16); if (random) random(entropy);
  const randomPtr = pushBytes(entropy);
  const aux = [3, phdr, 4, phsize, 5, phnum, 6, PAGE, 7, 0, 8, 0, 9, entry, 11, 1000, 12, 1000, 13, 1000, 14, 1000, 15, platform, 16, 0, 17, 100, 23, 0, 25, randomPtr, 31, execfn, 0, 0];
  const words = [argv.length, ...argPointers, 0, ...envPointers, 0, ...aux];
  sp = Math.floor((sp - words.length * 4) / 16) * 16;
  words.forEach((word, i) => memory.store32(sp + i * 4, word));
  return { memory, entry, sp, brk: align(end), segments };
}
