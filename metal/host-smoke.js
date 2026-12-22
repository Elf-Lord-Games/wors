import { startHost } from './host/core/host.js';
import { fromUtf8, utf8 } from './host/core/bytes.js';

function request(connect, method, path, trusted = false) {
  return new Promise((resolve, reject) => {
    let response;
    const connection = {
      write(bytes) {
        response = bytes;
        return true;
      },
      close() {
        if (!response) reject(new Error('host closed the request without a response'));
        else resolve(response);
      },
    };
    connect(connection);
    connection.onData(utf8(`${method} ${path} HTTP/1.1\r\nHost: localhost:8765\r\n`));
    connection.onData(utf8(trusted ? 'X-WOrS-Host: 1\r\n\r\n' : '\r\n'));
  });
}

function parseResponse(bytes) {
  for (let i = 3; i < bytes.length; i++) {
    if (bytes[i - 3] === 13 && bytes[i - 2] === 10 && bytes[i - 1] === 13 && bytes[i] === 10) {
      const header = fromUtf8(bytes.subarray(0, i - 3));
      const status = Number(header.split(' ', 2)[1]);
      return { status, header, body: bytes.subarray(i + 1) };
    }
  }
  throw new Error('host response has no header terminator');
}

export async function checkHost(nativePlatform) {
  let connect;
  const platform = Object.create(nativePlatform);
  platform.listen = (host, port, onConnection) => {
    if (host !== '127.0.0.1' || port !== 8765) throw new Error('unexpected listen address');
    connect = onConnection;
    return { close() { connect = undefined; } };
  };
  const server = startHost({
    platform,
    machine: { name: 'standalone', features: {} },
    config: { root: '/wors', state: '/state', port: 8765 },
  });
  try {
    const homepage = parseResponse(await request(connect, 'GET', '/'));
    const index = platform.files.readFile('/wors/index.html');
    if (homepage.status !== 200 || !homepage.header.includes('Content-Type: text/html') ||
        homepage.body.length !== index.length || homepage.body.some((byte, i) => byte !== index[i])) {
      throw new Error('HTTP did not return the packaged WOrS homepage');
    }
    const script = parseResponse(await request(connect, 'HEAD', '/runtime/dist/index-0.js'));
    const size = platform.files.stat('/wors/runtime/dist/index-0.js').size;
    if (script.status !== 200 || !script.header.includes(`Content-Length: ${size}`) || script.body.length !== 0) {
      throw new Error('HTTP did not return the packaged script metadata');
    }
    const browser = parseResponse(await request(connect, 'GET', '/runtime/dist/browser.js'));
    if (browser.status !== 200 ||
        browser.body.length !== platform.files.stat('/wors/runtime/dist/browser.js').size) {
      throw new Error('HTTP did not return the packaged browser bundle');
    }
    const info = parseResponse(await request(connect, 'GET', '/_host/info', true));
    if (info.status !== 200) throw new Error('HTTP did not return host info');
    const host = JSON.parse(fromUtf8(info.body));
    if (host.arch !== 'x86_64' || host.kind !== 'bare-metal' || typeof host.version !== 'string' ||
        host.hostname !== 'wors' || 'linux' in host) {
      throw new Error('HTTP reported incorrect standalone system information');
    }
    const missing = parseResponse(await request(connect, 'GET', '/missing-standalone-asset.html'));
    if (missing.status !== 404) throw new Error('HTTP did not report a missing asset');
  } finally {
    server.stop();
  }
  return 1;
}

// A request as the engine makes it: a connection the platform marks as a guest.
function guestRequest(connect, method, path, body = new Uint8Array(0)) {
  return new Promise((resolve, reject) => {
    const parts = [];
    const connection = {
      guest: true,
      write(bytes) {
        parts.push(bytes);
        return true;
      },
      close() {
        const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        parts.reduce((at, p) => (all.set(p, at), at + p.length), 0);
        try { resolve(parseResponse(all)); } catch (e) { reject(e); }
      },
    };
    connect(connection);
    connection.onData(utf8(`${method} ${path} HTTP/1.1\r\nHost: localhost:8765\r\nContent-Length: ${body.length}\r\n\r\n`));
    if (body.length) connection.onData(body);
  });
}

// Counts boots in the engine's files, through /_host/state/ and the state
// disk, so a reboot test can see a saved file come back.
export async function countBoots(connect) {
  const path = '/_host/state/smoke/boots';
  const before = await guestRequest(connect, 'GET', path);
  if (before.status !== 200 && before.status !== 404) throw new Error(`reading the boot count gave ${before.status}`);
  const boots = (before.status === 200 ? Number(fromUtf8(before.body)) : 0) + 1;
  const after = await guestRequest(connect, 'PUT', path, utf8(String(boots)));
  if (after.status !== (boots === 1 ? 201 : 200)) throw new Error(`saving the boot count gave ${after.status}`);
  return boots;
}
