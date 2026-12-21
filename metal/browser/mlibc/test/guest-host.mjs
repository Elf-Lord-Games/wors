// The host core under Node, with every connection marked as a guest, the way
// the kernel marks streams from WORS_HOST_CONNECT. For test-host-client.sh.
//   node guest-host.mjs HOST_CORE_JS STATE_DIR PORT ECHO_PORT
// resolve() knows one name, echo.test, at 127.0.0.1; dial() reaches only
// ECHO_PORT, an echo server, and refuses everything else with 502.
import fs from 'node:fs';
import net from 'node:net';
import { pathToFileURL } from 'node:url';

const [hostCore, state, port, echoPort] = process.argv.slice(2);
const { startHost } = await import(pathToFileURL(hostCore).href);

function wrap(socket) {
  const conn = { guest: true };
  let closing = false;
  conn.write = (b) => (closing || socket.destroyed ? false : (socket.write(Buffer.from(b)), true));
  conn.close = () => { closing = true; socket.end(); };
  socket.on('data', (d) => conn.onData && conn.onData(new Uint8Array(d)));
  socket.on('end', () => conn.onData && conn.onData(null));
  socket.on('error', () => {});
  return conn;
}

const stat = (p) => { try { const s = fs.statSync(p); return { type: s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other', size: s.size }; } catch { return null; } };
const files = {
  stat,
  realpath: (p) => { try { return fs.realpathSync(p); } catch { return null; } },
  readFile: (p) => { try { return new Uint8Array(fs.readFileSync(p)); } catch { return null; } },
  writeFile: (p, b) => fs.writeFileSync(p, b),
  mkdir: (p) => fs.mkdirSync(p, { recursive: true }),
  remove: (p) => fs.rmSync(p, { recursive: true, force: true }),
  rename: (a, b) => fs.renameSync(a, b),
  list: (p) => { try { return fs.readdirSync(p); } catch { return null; } },
};

const echo = net.createServer((s) => s.pipe(s)).listen(Number(echoPort), '127.0.0.1');
const machine = {
  name: 'test',
  features: {},
  resolve: (name) => (name === 'echo.test' ? ['127.0.0.1'] : []),
  dial: (h, p) => new Promise((resolve, reject) => {
    if (h !== '127.0.0.1' || p !== Number(echoPort)) return reject(Object.assign(new Error('refused'), { status: 502 }));
    const s = net.connect(p, h, () => resolve(wrap(s)));
    s.on('error', (e) => reject(Object.assign(e, { status: 502 })));
  }),
};
const platform = {
  listen: (h, p, onConnection) => net.createServer((s) => { s.pause(); onConnection(wrap(s)); s.resume(); }).listen(p, h),
  setTimeout, clearTimeout,
  log: (t) => console.error(t),
  files,
  system: () => ({ hostname: 'test', arch: 'x86_64', os: 'WOrS', release: '0' }),
};
fs.mkdirSync(state, { recursive: true });
startHost({ platform, machine, config: { root: state, state, port: Number(port) } });
process.on('SIGTERM', () => { echo.close(); process.exit(0); });
