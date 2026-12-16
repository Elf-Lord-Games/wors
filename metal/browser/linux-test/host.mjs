// Stands in for the JavaScript host: opens connections for the engine, loopback only.
import net from 'node:net';
let opened = 0, refused = 0;
net.createServer((local) => {
  let head = Buffer.alloc(0);
  const first = (chunk) => {
    head = Buffer.concat([head, chunk]); const end = head.indexOf(10); if (end < 0) return;
    local.off('data', first); local.pause();
    const [, host, port] = /^CONNECT (\S+):(\d+)$/.exec(head.subarray(0, end).toString()) || [];
    if (host !== '127.0.0.1') { refused++; return local.destroy(); }
    const remote = net.connect(Number(port), host, () => { opened++; remote.write(head.subarray(end + 1)); local.pipe(remote).pipe(local); local.resume(); });
    remote.on('error', () => local.destroy()); local.on('close', () => remote.destroy());
  };
  local.on('data', first); local.on('error', () => {});
}).listen(process.argv[2]);
process.on('SIGTERM', () => { console.log('host opened', opened, 'connections, refused', refused); process.exit(0); });
