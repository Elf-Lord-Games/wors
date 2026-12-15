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
