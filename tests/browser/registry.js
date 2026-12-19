// The npm registry, faked with real gzipped tarballs.
import { gzipSync } from 'node:zlib';

export const REGISTRY = 'https://registry.npmjs.org';

export function tar(files) {
  const blocks = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const h = Buffer.alloc(512);
    const put = (s, at, len) => h.write(s, at, len, 'latin1');
    if (name.length > 100) {
      // A GNU long name, like npm's tarballs sometimes have.
      const long = Buffer.from(name + '\0');
      const lh = Buffer.alloc(512);
      lh.write('././@LongLink', 0); lh.write('0000644\0', 100); lh.write('0000000\0', 108); lh.write('0000000\0', 116);
      lh.write(long.length.toString(8).padStart(11, '0') + '\0', 124); lh.write('00000000000\0', 136); lh.write('L', 156);
      lh.write('ustar  \0', 257); lh.fill(' ', 148, 156);
      let sum = 0; for (const b of lh) sum += b; lh.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
      blocks.push(lh, long, Buffer.alloc((512 - (long.length % 512)) % 512));
    }
    put(name.slice(0, 100), 0, 100); put('0000644\0', 100, 8); put('0000000\0', 108, 8); put('0000000\0', 116, 8);
    put(data.length.toString(8).padStart(11, '0') + '\0', 124, 12); put('14500000000\0', 136, 12);
    put('0', 156, 1); put('ustar\0', 257, 6); put('00', 263, 2);
    h.fill(' ', 148, 156);
    let sum = 0; for (const b of h) sum += b;
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}
