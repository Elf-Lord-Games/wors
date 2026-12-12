import { Memory, PAGE, align } from './memory.js';

const fail = message => { throw new Error(`Cannot execute ARM ELF: ${message}`); };

function parseELF(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 52) fail('truncated ELF header');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, false) !== 0x7f454c46) fail('not an ELF file');
  if (bytes[4] !== 1 || bytes[5] !== 1 || bytes[6] !== 1) fail('expected 32-bit little-endian ELF');
  if (v.getUint16(18, true) !== 40) fail('expected an ARM executable (EM_ARM)');
  const type = v.getUint16(16, true);
  if (type !== 2 && type !== 3) fail('expected ET_EXEC or ET_DYN');
  if (v.getUint32(36, true) & 0x400) fail('hard-float ABI requires an FPU; use -march=armv4t -mfloat-abi=soft');
  const entry = v.getUint32(24, true), phoff = v.getUint32(28, true);
  const phsize = v.getUint16(42, true), phnum = v.getUint16(44, true);
  if (v.getUint32(20, true) !== 1 || phsize !== 32 || !phnum || phnum > 1024 || phoff + phsize * phnum > bytes.length) fail('invalid program header table');
  const segments = [];
  let interpreter = null, dynamic = false;
  for (let i = 0; i < phnum; i++) {
    const h = phoff + i * phsize, kind = v.getUint32(h, true);
    const offset = v.getUint32(h + 4, true), addr = v.getUint32(h + 8, true);
    const filesz = v.getUint32(h + 16, true), memsz = v.getUint32(h + 20, true), flags = v.getUint32(h + 24, true);
    if (kind === 2) dynamic = true;
    if (kind === 3) {
      if (interpreter !== null || filesz < 2 || filesz > 4096 || offset + filesz > bytes.length) fail('invalid PT_INTERP');
      const path = bytes.subarray(offset, offset + filesz);
      if (path[path.length - 1] !== 0 || path.subarray(0, -1).includes(0) || path[0] !== 47) fail('PT_INTERP must be an absolute, NUL-terminated path');
      interpreter = new TextDecoder().decode(path.subarray(0, -1));
    }
    if (kind !== 1) continue;
    const alignment = v.getUint32(h + 28, true);
    if (filesz > memsz || offset + filesz > bytes.length || addr + memsz > 0x40000000 ||
        (alignment > 1 && ((alignment & (alignment - 1)) !== 0 || addr % alignment !== offset % alignment))) fail('invalid or oversized load segment');
    segments.push({ offset, addr, filesz, memsz, flags, alignment });
  }
  if (!segments.some(s => s.flags & 1 && (entry & ~1) >= s.addr && (entry & ~1) < s.addr + s.memsz)) fail('entry point is not in an executable segment');
  return { bytes, type, entry, phoff, phsize, phnum, segments, interpreter, dynamic };
}

export function getELFInterpreter(input) { return parseELF(input).interpreter; }

function mapELF(memory, elf, preferredBase) {
  const base = elf.type === 3 ? preferredBase : 0;
  let end = 0, phdr = 0;
  // Check the whole image before mapping; shared pages within one ELF are valid.
  for (const s of elf.segments) {
    const addr = base + s.addr;
    if (addr < PAGE || addr + s.memsz > 0x40000000 || (s.alignment > 1 && base % s.alignment)) fail('invalid relocated load segment');
    for (let p = Math.floor(addr / PAGE) * PAGE; s.memsz && p < align(addr + s.memsz); p += PAGE) {
      if (memory.pages.has(p)) fail('executable and interpreter load segments overlap');
    }
  }
  for (const s of elf.segments) {
    const addr = base + s.addr;
    if (s.memsz) memory.map(addr, s.memsz, (s.flags & 4 ? 1 : 0) | (s.flags & 2 ? 2 : 0) | (s.flags & 1 ? 4 : 0), true);
    memory.write(addr, elf.bytes.subarray(s.offset, s.offset + s.filesz), true);
    if (elf.phoff >= s.offset && elf.phoff + elf.phsize * elf.phnum <= s.offset + s.filesz) phdr = addr + elf.phoff - s.offset;
    end = Math.max(end, addr + s.memsz);
  }
  return { base, entry: base + elf.entry, phdr, end };
}

// Relocations and DT_NEEDED resolution belong to the guest PT_INTERP loader.
export function loadELF(input, { argv = ['/bin/program'], env = ['PATH=/bin:/usr/bin', 'HOME=/home/user', 'TERM=dumb'], random, interpreter } = {}) {
  const elf = parseELF(input);
  if (!elf.interpreter && (elf.type === 3 || elf.dynamic)) fail('PIE/dynamic executables require PT_INTERP; static PIE relocation is not supported');
  if (elf.interpreter && !interpreter) fail(`missing interpreter ${elf.interpreter}; install it in the WOrS filesystem`);
  const memory = new Memory(), main = mapELF(memory, elf, 0x10000000);
  let loader = null;
  if (elf.interpreter) {
    const ld = parseELF(interpreter);
    if (ld.interpreter) fail('the interpreter cannot request another interpreter');
    loader = mapELF(memory, ld, 0x20000000);
    if (!main.phdr) fail('dynamic executable program headers must be in a load segment');
  }
  const stackTop = 0x7ff00000;
  memory.map(stackTop - 1024 * 1024, 1024 * 1024, 3);
  let sp = stackTop;
  const pushBytes = b => { sp -= b.length; if (sp < stackTop - 1024 * 1024) fail('arguments exceed the stack size'); memory.write(sp, b); return sp; };
  const pushString = s => pushBytes(new TextEncoder().encode(String(s) + '\0'));
  const argPointers = argv.map(pushString), envPointers = env.map(pushString);
  const platform = pushString('v4l'), execfn = pushString(argv[0] || '/bin/program');
  const entropy = new Uint8Array(16); if (random) random(entropy);
  const randomPtr = pushBytes(entropy);
  const aux = [3, main.phdr, 4, elf.phsize, 5, elf.phnum, 6, PAGE, 7, loader?.base || 0, 8, 0, 9, main.entry, 11, 1000, 12, 1000, 13, 1000, 14, 1000, 15, platform, 16, 0, 17, 100, 23, 0, 25, randomPtr, 31, execfn, 0, 0];
  const words = [argv.length, ...argPointers, 0, ...envPointers, 0, ...aux];
  sp = Math.floor((sp - words.length * 4) / 16) * 16;
  if (sp < stackTop - 1024 * 1024) fail('arguments exceed the stack size');
  words.forEach((word, i) => memory.store32(sp + i * 4, word));
  return { memory, entry: loader ? loader.entry : main.entry, sp, brk: align(main.end),
    segments: elf.segments.map(s => ({ ...s, addr: main.base + s.addr })), interpreter: elf.interpreter, loadBias: main.base };
}
