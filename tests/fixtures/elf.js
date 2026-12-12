// Small actual ARM/Thumb instruction streams, wrapped in a valid static ELF.
// No cross compiler is needed to run the conformance tests.
export function elf(code, data = new Uint8Array(), { thumb = false } = {}) {
  const bytes = new Uint8Array(84 + code.length + data.length), v = new DataView(bytes.buffer);
  bytes.set([127, 69, 76, 70, 1, 1, 1]);
  v.setUint16(16, 2, true); v.setUint16(18, 40, true); v.setUint32(20, 1, true);
  v.setUint32(24, 0x10000 + 84 + (thumb ? 1 : 0), true); v.setUint32(28, 52, true);
  v.setUint32(36, 0x05000200, true); v.setUint16(40, 52, true); v.setUint16(42, 32, true); v.setUint16(44, 1, true);
  v.setUint32(52, 1, true); v.setUint32(60, 0x10000, true); v.setUint32(64, 0x10000, true);
  v.setUint32(68, bytes.length, true); v.setUint32(72, bytes.length + 4096, true);
  v.setUint32(76, 7, true); v.setUint32(80, 4096, true);
  bytes.set(code, 84); bytes.set(data, 84 + code.length); return bytes;
}
export function words(values, size = 4) {
  const bytes = new Uint8Array(values.length * size), v = new DataView(bytes.buffer);
  values.forEach((x, i) => size === 4 ? v.setUint32(i * size, x, true) : v.setUint16(i * size, x, true)); return bytes;
}
export const helloARM = () => elf(words([0xe3a00001, 0xe28f1014, 0xe3a02006, 0xe3a07004, 0xef000000, 0xe3a00007, 0xe3a07001, 0xef000000]), new TextEncoder().encode('hello\n'));
export const helloThumb = () => elf(words([0x2001, 0xa103, 0x2206, 0x2704, 0xdf00, 0x2009, 0x2701, 0xdf00], 2), new TextEncoder().encode('thumb\n'), { thumb: true });

// A position-independent image with optional PT_INTERP and PT_DYNAMIC headers.
export function dynamicELF(code, { interpreter = null, pie = true, thumb = false } = {}) {
  const path = interpreter ? new TextEncoder().encode(interpreter + '\0') : new Uint8Array();
  const bytes = new Uint8Array(256 + code.length), v = new DataView(bytes.buffer);
  bytes.set([127, 69, 76, 70, 1, 1, 1]);
  const base = pie ? 0 : 0x10000;
  v.setUint16(16, pie ? 3 : 2, true); v.setUint16(18, 40, true); v.setUint32(20, 1, true);
  v.setUint32(24, base + 256 + (thumb ? 1 : 0), true); v.setUint32(28, 52, true);
  v.setUint32(36, 0x05000200, true); v.setUint16(40, 52, true); v.setUint16(42, 32, true); v.setUint16(44, interpreter ? 3 : 2, true);
  v.setUint32(52, 1, true); v.setUint32(60, base, true);
  v.setUint32(68, bytes.length, true); v.setUint32(72, bytes.length + 4096, true);
  v.setUint32(76, 7, true); v.setUint32(80, 4096, true);
  v.setUint32(84, 2, true); // PT_DYNAMIC: guest linker owns its contents.
  if (interpreter) {
    v.setUint32(116, 3, true); v.setUint32(120, 160, true); v.setUint32(132, path.length, true);
    bytes.set(path, 160);
  }
  bytes.set(code, 256); return bytes;
}
