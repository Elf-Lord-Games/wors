#!/usr/bin/env node
/*
 * npx wors: serve WOrS on 127.0.0.1 and open it in your browser.
 *
 * The web server is the desktop app's (desktop/server.js), minus Electron:
 * static files, plus a /_host/ API whose poweroff stops this process.
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { start } = require('../desktop/server.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = require('../package.json');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

if (flag('-h') || flag('--help')) {
  console.log(`wors ${version}: the Web Operating System, served from your computer.

Usage: npx wors [--port 8000] [--no-open]

  --port N    listen on 127.0.0.1:N (default 8000, or the next free port)
  --no-open   don't open a browser; just print the address

Stop it with Ctrl+C, or shut WOrS down from its start menu.`);
  process.exit(0);
}
if (flag('-v') || flag('--version')) { console.log(version); process.exit(0); }

const wanted = Number(value('--port') || process.env.PORT || 8000);
if (!Number.isInteger(wanted) || wanted < 1 || wanted > 65535) {
  console.error(`wors: 400 Bad Request: --port must be a port number, not ${value('--port')}`);
  process.exit(2);
}

function openBrowser(url) {
  const [cmd, cmdArgs] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true });
    child.on('error', () => console.log(`Couldn't open a browser. Open ${url} yourself.`));
    child.unref();
  } catch { console.log(`Couldn't open a browser. Open ${url} yourself.`); }
}

let server, port = wanted;
for (; port < wanted + 20; port++) {
  try {
    server = await start({
      root: () => root,
      port,
      info: () => ({ kind: 'npx', name: 'WOrS (npx)', version, update: false }),
      power: (action) => {
        if (action === 'poweroff') { console.log('WOrS shut down. 410 Gone.'); process.exit(0); }
        console.log('WOrS is rebooting. (The server stays up; the page reloads.)');
      },
      updater: null,
    });
    break;
  } catch (e) {
    if (e.code !== 'EADDRINUSE' || value('--port')) { console.error(`wors: 503 Service Unavailable: can't listen on 127.0.0.1:${port} (${e.code || e.message})`); process.exit(1); }
  }
}
if (!server) { console.error(`wors: 503 Service Unavailable: ports ${wanted}-${port - 1} are all taken`); process.exit(1); }

const url = `http://127.0.0.1:${port}/`;
console.log(`WOrS ${version} is up: ${url}
Every syscall is an HTTP request; your files live in this browser's IndexedDB for ${url}.
Ctrl+C to stop.`);
if (!flag('--no-open')) openBrowser(url);
process.on('SIGINT', () => { console.log('\n499 Client Closed Request. Bye.'); process.exit(0); });
