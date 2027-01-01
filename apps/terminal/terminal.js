/* wsh: the WOrS web shell. Every command is a pile of fetch() calls. */

import W, { fs, proc, req, norm, VERSION } from '../../os/sdk.js';
import * as gh from '../../os/gh.js';
import { runARM } from '../../os/arm/run.js';
import { runWASI, runNode, isWasm } from '../../os/run.js';
import { chatStore, cleanText, problem, OUTBOX } from '../../os/chat/store.js';
import { formatDate, formatTime } from '../../os/prefs.js';
import { INSTALLABLE } from '../store/installable.js';
import { install as installApp, slugOf, sourceId } from '../store/install.js';

W.applyTheme('terminal');

const term = document.getElementById('term');
let cwd = W.args.cwd || '/home/user';
let host = 'wors';
let showHttp = localStorage.getItem('wors-term-http') !== 'off';
const hist = JSON.parse(localStorage.getItem('wors-term-history') || '[]');
let histPos = hist.length;
let busy = false;
let jobController = null; // the running ARM or WASI program, for Ctrl+C
// When the Assistant runs a command, it reads the output back from a file.
// Inter-process communication is a PUT and a GET, like everything else here.
let capture = null;
document.addEventListener('keydown', e => {
  if (e.ctrlKey && e.key === 'c' && jobController) { e.preventDefault(); jobController.abort(); }
});

/* ---------------------------------------------------------------- output */

function print(text = '', cls = '') {
  const d = document.createElement('div');
  d.className = 'term-line ' + cls;
  d.textContent = text;
  if (capture && cls !== 'term-http') {
    capture.lines.push(text);
    if (cls === 'term-err') capture.errors++;
  }
  term.insertBefore(d, inputLine);
  term.scrollTop = term.scrollHeight;
  return d;
}

W.onTrace((r) => {
  if (!showHttp || !busy) return;
  const d = print('', 'term-http');
  const cls = r.status === 418 ? 'status-418' : `status-${Math.floor(r.status / 100)}xx`;
  const m = document.createElement('span'); m.className = 'm'; m.textContent = `  ↳ ${r.method} `;
  const p = document.createTextNode(r.path.length > 70 ? r.path.slice(0, 67) + '...' : r.path);
  const s = document.createElement('span'); s.className = cls; s.textContent = `  ${r.status} ${r.statusText}`;
  const t = document.createTextNode(`  ${r.ms.toFixed(1)}ms`);
  d.append(m, p, s, t);
});

/* ----------------------------------------------------------------- input */

const inputLine = document.createElement('div');
inputLine.className = 'term-input-line';
const promptEl = document.createElement('span');
promptEl.className = 'term-prompt';
const input = document.createElement('input');
input.className = 'term-input';
input.spellcheck = false;
input.autocomplete = 'off';
input.setAttribute('aria-label', 'Command');
inputLine.append(promptEl, input);
term.append(inputLine);

const tilde = (p) => (p === '/home/user' ? '~' : p.startsWith('/home/user/') ? '~' + p.slice(10) : p);
function renderPrompt() {
  promptEl.replaceChildren();
  const u = document.createElement('span'); u.className = 'term-prompt-user'; u.textContent = `user@${host}`;
  const pth = document.createElement('span'); pth.className = 'term-prompt-path'; pth.textContent = tilde(cwd);
  promptEl.append(u, ':', pth, '$ ');
}

term.addEventListener('mouseup', () => { if (!getSelection().toString()) input.focus(); });

/** Ask the user for a line of input mid-command. Secret answers are not echoed or kept in history. */
let asking = null;
function ask(label, { secret = false } = {}) {
  return new Promise((resolve) => {
    asking = { resolve, secret, label };
    promptEl.textContent = label;
    input.type = secret ? 'password' : 'text';
    inputLine.style.visibility = '';
    input.focus();
  });
}
function answer(value) {
  const a = asking;
  asking = null;
  input.value = '';
  input.type = 'text';
  inputLine.style.visibility = 'hidden';
  print(a.label + (value === null ? '^C' : a.secret ? '(hidden)' : value));
  a.resolve(value);
}

// Typed ahead while a command runs: whole lines wait their turn, as in any
// terminal, and a part line is back in the input when the prompt is.
const typeahead = [];
let pending = '';
async function runTyped(line) {
  // The input line goes while commands run: its coming back is how anyone
  // (a person, or a test) knows the shell is ready.
  inputLine.style.visibility = 'hidden';
  busy = true;
  try {
    for (; line !== undefined; line = asking ? undefined : typeahead.shift()) {
      const echo = print('', '');
      echo.append(promptEl.cloneNode(true), line);
      if (line.trim()) {
        hist.push(line);
        if (hist.length > 200) hist.shift();
        localStorage.setItem('wors-term-history', JSON.stringify(hist));
      }
      histPos = hist.length;
      await execLine(line);
      renderPrompt();
    }
  } finally {
    busy = false;
    inputLine.style.visibility = '';
    renderPrompt();
    input.value = pending + input.value;
    pending = '';
    term.scrollTop = term.scrollHeight;
    input.focus();
  }
}
// A hidden input takes no text, even while it has focus, so keys typed
// during a run are caught here, before the input's own handler sees them.
document.addEventListener('keydown', (e) => {
  if (!busy || asking || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Enter') { typeahead.push(pending); pending = ''; } else if (e.key === 'Backspace') pending = pending.slice(0, -1);
  else if (e.key.length === 1) pending += e.key;
  else return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

input.addEventListener('keydown', async (e) => {
  if (asking) {
    if (e.key === 'Enter') { e.preventDefault(); answer(input.value); } else if (e.key === 'c' && e.ctrlKey) { e.preventDefault(); answer(null); }
    return;
  }
  if (e.key === 'Enter') {
    const line = input.value;
    input.value = '';
    if (busy) { typeahead.push(line); return; }
    await runTyped(line);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (histPos > 0) input.value = hist[--histPos];
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    histPos = Math.min(hist.length, histPos + 1);
    input.value = hist[histPos] || '';
  } else if (e.key === 'Tab') {
    e.preventDefault();
    await complete();
  } else if (e.key === 'l' && e.ctrlKey) {
    e.preventDefault();
    clear();
  } else if (e.key === 'c' && e.ctrlKey && !getSelection().toString()) {
    print(promptEl.textContent + input.value + '^C');
    input.value = '';
  }
});

/** The word being typed, as tokenize() will read it, and where it starts. */
function lastWord(s) {
  let start = 0, word = '', q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; else word += c; } else if (c === '"' || c === "'") q = c;
    else if (c === '\\') word += s[++i] || '';
    else if (/[\s;|>]/.test(c) || (c === '&' && s[i + 1] === '&')) { start = i + (c === '&' ? 2 : 1); i = start - 1; word = ''; } else word += c;
  }
  return { start, word };
}

async function complete() {
  const v = input.value;
  const { start, word: last } = lastWord(v);
  if (!start) {
    const hits = Object.keys(COMMANDS).filter((c) => c.startsWith(last));
    if (hits.length === 1) input.value = hits[0] + ' ';
    else if (hits.length > 1) print(hits.join('  '), 'term-dim');
    return;
  }
  const slash = last.lastIndexOf('/');
  const dirPart = slash >= 0 ? last.slice(0, slash + 1) : '';
  const stem = slash >= 0 ? last.slice(slash + 1) : last;
  try {
    const list = await fs.list(norm(dirPart.replace(/^~(?=\/)/, '/home/user') || '.', cwd));
    const hits = list.filter((x) => x.name.startsWith(stem));
    if (hits.length === 1) {
      const name = dirPart + hits[0].name;
      input.value = v.slice(0, start) + W.shellPath(name.startsWith('-') ? './' + name : name) + (hits[0].type === 'dir' ? '/' : ' ');
    } else if (hits.length > 1) print(hits.map((x) => x.name + (x.type === 'dir' ? '/' : '')).join('  '), 'term-dim');
  } catch { /* nothing to complete */ }
}

function clear() {
  while (term.firstChild !== inputLine) term.firstChild.remove();
}

/* ---------------------------------------------------------------- parser */

function tokenize(s) {
  const toks = [];
  let cur = '', q = null, has = false;
  const push = () => { if (cur || has) toks.push(cur); cur = ''; has = false; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; else cur += c; continue; }
    if (c === '"' || c === "'") { q = c; has = true; continue; }
    if (c === '\\' && i + 1 < s.length) { cur += s[++i]; continue; }
    if (c === ' ' || c === '\t') { push(); continue; }
    if (c === ';') { push(); toks.push({ op: ';' }); continue; }
    if (c === '&' && s[i + 1] === '&') { push(); toks.push({ op: '&&' }); i++; continue; }
    if (c === '|' && s[i + 1] === '|') { push(); toks.push({ op: '||' }); i++; continue; }
    if (c === '|') { push(); toks.push({ op: '|' }); continue; }
    if (c === '>') {
      const fd = !has && /^[12]$/.test(cur) ? cur : ''; // 2> is the errors, 1> the same as >
      if (fd) cur = '';
      push();
      if (s[i + 1] === '>') i++;
      toks.push({ op: (fd === '2' ? '2' : '') + (s[i - 1] === '>' ? '>>' : '>') });
      continue;
    }
    cur += c;
  }
  push();
  return toks.map((t) => (typeof t === 'string' ? t.replace(/^~(?=\/|$)/, '/home/user') : t));
}

/**
 * A command line: pipelines joined by `;` (run the next one anyway), `&&`
 * (only if this one worked) and `||` (only if it failed), as in sh.
 */
async function execLine(line) {
  const toks = tokenize(line.trim());
  if (!toks.length) return;
  const list = [{ op: ';', toks: [] }];
  for (const t of toks) {
    if (t.op === ';' || t.op === '&&' || t.op === '||') list.push({ op: t.op, toks: [] });
    else list[list.length - 1].toks.push(t);
  }
  // A trailing `;` is fine, as in sh; an empty command anywhere else is a mistake.
  if (list.length > 1 && !list[list.length - 1].toks.length && list[list.length - 1].op === ';') list.pop();
  const empty = list.findIndex((c) => !c.toks.length);
  if (empty >= 0) return print(`wsh: syntax error near ${empty ? list[empty].op : list[1] ? list[1].op : ';'}`, 'term-err');
  let ok = true;
  for (const { op, toks: cmd } of list) {
    if ((op === '&&' && !ok) || (op === '||' && ok)) continue;
    ok = await execPipeline(cmd);
  }
}

/** One pipeline, with its redirect. Resolves false if it failed: an error, or a program's non-zero exit status. */
async function execPipeline(toks) {
  globalThis.lastExitCode = 0;
  const redirects = [];
  for (let i; (i = toks.findIndex((t) => /^2?>>?$/.test(t.op))) >= 0;) {
    const [{ op }, target] = toks.splice(i, 2);
    if (typeof target !== 'string') { print('wsh: syntax error near redirect', 'term-err'); return false; }
    if (/^&\d$/.test(target)) { print(`wsh: ${op}${target} is not supported. Errors go to a file with 2> file.`, 'term-err'); return false; }
    redirects.push({ err: op[0] === '2', append: op.endsWith('>>'), path: norm(target, cwd) });
  }
  // As in sh: each file named is made, and the last one gets the text.
  const redirect = redirects.findLast((r) => !r.err), errorsTo = redirects.findLast((r) => r.err);
  let errors = '';
  const fail = (text) => { if (errorsTo) errors += text + '\n'; else print(text, 'term-err'); };
  const save = async (wanted) => {
    for (const r of redirects) {
      if (r.err !== wanted || r.path === '/dev/null') continue;
      let body = r === redirect ? data : r === errorsTo ? errors : '';
      if (typeof body === 'string' && body && !body.endsWith('\n')) body += '\n';
      try {
        const old = r.append && (await fs.exists(r.path)) ? await fs.readBlob(r.path) : null;
        await fs.write(r.path, old ? new Blob([old, body], { type: old.type }) : body);
      } catch (e) { print(`wsh: ${r.path}: ${e.status || ''} ${e.message}`, 'term-err'); return false; }
    }
    return true;
  };
  const stages = [[]];
  for (const t of toks) { if (t.op === '|') stages.push([]); else stages[stages.length - 1].push(t); }
  let data = null;
  for (let i = 0; i < stages.length; i++) {
    const [cmd, ...args] = stages[i];
    if (!cmd) { print('wsh: syntax error near |', 'term-err'); return false; }
    const fn = COMMANDS[cmd] || ((args, stdin, ctx) => execProgram(cmd, args, stdin, ctx));
    try {
      const out = await fn(args, data, { piped: i < stages.length - 1 || !!redirect, ...(errorsTo ? { stderr: (text) => { errors += text; } } : {}) });
      data = out === undefined || out === null ? '' : out instanceof Blob ? out : String(out);
    } catch (e) {
      const code = e && e.status ? `${e.status} ${e.statusText}: ` : '';
      fail(`${cmd}: ${code}${e && e.message ? e.message : e}`);
      await save(true);
      return false;
    }
  }
  if (!(await save(true))) return false;
  if (redirect) return (await save(false)) && !globalThis.lastExitCode;
  if (data) {
    const t = data.endsWith('\n') ? data.slice(0, -1) : data;
    for (const l of t.split('\n')) print(l);
  }
  return !globalThis.lastExitCode;
}

/* -------------------------------------------------------------- commands */

/**
 * Run a program file: an ARM Linux ELF or a WASI WebAssembly module, told apart
 * by their first four bytes. `only` ('arm' or 'wasm') insists on one kind.
 */
async function execProgram(command, args, stdin, ctx = {}, only = null) {
  let path;
  for (const candidate of command.includes('/') ? [P(command)] : [`/bin/${command}`, `/usr/bin/${command}`]) {
    if ((await fs.stat(candidate))?.type === 'file') { path = candidate; break; }
  }
  if (!path) throw new Error(only ? `${command}: no such file` : `${command}: command not found; try help`);
  // Only the signature crosses into QuickJS: a big .wasm stays a Blob on the browser's side.
  const head = new Uint8Array(await (await fs.readBlob(path)).slice(0, 4).arrayBuffer());
  const elf = head[0] === 127 && head[1] === 69 && head[2] === 76 && head[3] === 70;
  if (isWasm(head) && only !== 'arm') return execWASM(command, path, args, stdin, ctx);
  if (!elf || only === 'wasm') {
    throw Object.assign(new Error(`${path}: not ${only === 'wasm' ? 'a WebAssembly module' : only === 'arm' ? 'an ARM Linux ELF executable' : 'a program WOrS can run (an ARM Linux ELF or a WASI .wasm)'}`), { status: 415, statusText: 'Unsupported Media Type' });
  }
  return execARM(command, path, args, stdin, ctx);
}

/** A program's process in sys/proc (so ps, kill and Task Manager see it), Ctrl+C, and its output. */
async function job(command, path, spec, ctx, run) {
  const process = await proc.spawn({ name: command.split('/').pop(), headless: true, ...spec });
  const controller = jobController = new AbortController();
  const off = W.on(message => { if (message.type === 'signal' && message.machine === W.machine && message.pid === process.pid) controller.abort(); });
  const output = []; // bytes and text, for a file or the next program
  const lines = { out: null, err: null };
  // A line is made when text arrives for it, so output ending in "\n" leaves no empty line behind.
  const stream = (text, stderr = false) => {
    const k = stderr ? 'err' : 'out', cls = stderr ? 'term-err' : '';
    for (const [i, part] of text.split('\n').entries()) {
      if (i) { if (!lines[k]) print('', cls); lines[k] = null; }
      if (part) (lines[k] ||= print('', cls)).textContent += part;
    }
  };
  const io = { signal: controller.signal, pid: process.pid,
    stdout: text => { if (ctx.piped) output.push(text); else if (text) stream(text); }, stderr: text => { if (ctx.stderr) ctx.stderr(text); else if (text) stream(text, true); } };
  try {
    const { exitCode, note } = await run(io);
    globalThis.lastExitCode = exitCode;
    if (exitCode) print(`${command}: exited with status ${exitCode}`, 'term-dim');
    if (note) print(note, 'term-dim');
    if (!ctx.piped) return '';
    const blob = new Blob(output);
    const text = await blob.arrayBuffer().then((b) => new TextDecoder('utf-8', { fatal: true }).decode(b)).then(() => true, () => false);
    return text ? new Blob([blob], { type: 'text/plain; charset=utf-8' }) : blob;
  } finally {
    off(); jobController = null;
    await proc.kill(process.pid).catch(() => {});
  }
}

function execARM(command, path, args, stdin, ctx) {
  return job(command, path, { entry: `arm:${path}`, architecture: 'armv4t' }, ctx, async (io) => {
    const bytes = new Uint8Array(await (await fs.readBlob(path)).arrayBuffer());
    const out = new TextDecoder(), err = new TextDecoder();
    const result = await runARM(bytes, { fs, cwd, path, args, stdin: stdin instanceof Blob ? new Uint8Array(await stdin.arrayBuffer()) : stdin || '', pid: io.pid, signal: io.signal,
      stdout: bytes => io.stdout(ctx.piped ? bytes : out.decode(bytes, { stream: true })), stderr: bytes => io.stderr(err.decode(bytes, { stream: true })) });
    io.stdout(out.decode()); io.stderr(err.decode());
    return { exitCode: result.exitCode, note: result.unsupportedSyscalls.length && `ARM: unsupported Linux syscalls: ${result.unsupportedSyscalls.join(', ')} (returned ENOSYS)` };
  });
}

/** WASI: the program runs in a Web Worker on the browser's WebAssembly engine (os/wasi/). */
function execWASM(command, path, args, stdin, ctx) {
  return job(command, path, { entry: `wasm:${path}`, architecture: 'wasm32-wasi' }, ctx, async (io) => {
    try {
      const result = await runWASI({ path, argv: [command, ...args], cwd, stdin: stdin || '', binary: !!ctx.piped, signal: io.signal, stdout: io.stdout, stderr: io.stderr });
      return { exitCode: result.exitCode, note: result.unsupported.length && `WASI: unsupported calls: ${result.unsupported.join(', ')} (returned ENOSYS)` };
    } catch (e) {
      if (e.interrupted) throw new Error('^C (WebAssembly program interrupted)');
      throw e;
    }
  });
}

const flags = (args) => {
  const f = new Set(); const rest = [];
  for (const [i, a] of args.entries()) {
    if (a === '--') { rest.push(...args.slice(i + 1)); break; }
    if (/^-[a-zA-Z]+$/.test(a)) for (const c of a.slice(1)) f.add(c);
    else rest.push(a);
  }
  return [f, rest];
};
const P = (p) => {
  // "" would be the current folder, which is never what `rm -r ""` meant.
  if (p === '') throw Object.assign(new Error("'': No such file or directory"), { status: 404, statusText: 'Not Found' });
  return norm(p, cwd);
};
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);

async function readInputs(files, stdin) {
  if (!files.length) return stdin instanceof Blob ? stdin.text() : stdin || '';
  let out = '';
  for (const f of files) out += await fs.read(P(f));
  return out;
}

/**
 * MOVE and COPY replace a whole folder with whatever lands on it. In sh, cp
 * merges two folders, and mv only replaces an empty one.
 */
async function place(op, from, to) {
  const there = to === from || to.startsWith(from + '/') ? null : await fs.stat(to);
  const here = there && await fs.stat(from);
  const conflict = (message) => Object.assign(new Error(message), { status: 409, statusText: 'Conflict' });
  if (here && here.type !== there.type) throw conflict(`${to} is already there, and is a ${there.type === 'dir' ? 'folder' : 'file'}`);
  if (here?.type === 'dir') {
    if (op === 'copy') {
      for (const e of await fs.list(from)) await place(op, `${from}/${e.name}`, `${to}/${e.name}`);
      return;
    }
    if ((await fs.list(to)).length) throw conflict(`${to} is already there, and is not empty`);
  }
  await fs[op](from, to);
}

/** mv and cp: the last path is where the others go, and with several it has to be a folder. */
async function transfer(name, op, args) {
  const [, paths] = flags(args);
  if (paths.length < 2) throw new Error(`usage: ${name} <source..> <dest>`);
  const target = paths.pop();
  const dir = (await fs.stat(P(target)))?.type === 'dir';
  const notDir = () => Object.assign(new Error(`${target}: not a folder`), { status: 409, statusText: 'Conflict' });
  if (!dir && paths.length > 1) throw notDir();
  const made = new Set();
  for (const a of paths) {
    const from = P(a);
    if (!dir && target.endsWith('/') && (await fs.stat(from))?.type === 'file') throw notDir();
    const to = dir ? norm(P(target) + '/' + from.split('/').pop()) : P(target);
    if (made.has(to)) throw Object.assign(new Error(`${a}: ${to} was just made from another file`), { status: 409, statusText: 'Conflict' });
    made.add(to);
    await place(op, from, to);
  }
}

async function findApp(name) {
  const list = await fs.list('/apps');
  const target = name.toLowerCase().replace(/\.wapp$/, '');
  for (const e of list) {
    if (!e.name.endsWith('.wapp')) continue;
    const slugName = e.name.slice(0, -5);
    if (slugName === target) return `/apps/${e.name}`;
    try { const w = await fs.readJson(`/apps/${e.name}`); if (w.name.toLowerCase() === target) return `/apps/${e.name}`; } catch { /* skip */ }
  }
  return null;
}

const HELP = `WOrS web shell (wsh). Every command below is implemented as HTTP requests to the kernel.

Files      ls [-la] [path]   cd [dir]   pwd   cat <file..>   head/tail [-n N] [file]
           touch <file>   mkdir [-p] <dir>   rm [-r] <path..>   mv <a..> <b>   cp <a..> <b>
           grep [-iv] <pattern> [file]   wc [-l] [file]   sort [file]   echo <text>   edit <file>
           find [dir] [-name pat]   trash <path..>   zip <out.zip> <path..>   unzip [-o] <file.zip> [dest]
Processes  ps   kill [-SIGNAL] <pid..>   open <app|path|url>   apps   top   notify <title> [body]
Apps       store   store ls   store install <app>   uninstall <app>   (store install downloads it to /apps/<app>/)
Programs   ./program [args...]   /bin/<program> [args...]   (ARM ELF or WASI .wasm, by its first bytes)
ARMv4T     arm <ELF path> [args...]   ARM Linux ELF, soft-float; dynamic/PIE needs an installed guest linker.
WASI       wasm <file.wasm> [args...]   WebAssembly on the browser's engine; sees the current folder and ~.
           Try wasi-hello, wasi-wc, wasi-cp, qjs. Pipes, redirects and Ctrl+C work for both.
Web        curl [-i] [-X METHOD] [-d data] [-H "K: V"] <url|/sys/..>   wget <url> [file]   ping <host>
           install <url> [name]   uninstall <app>
People     chat   chat <name> [-n N]   chat <name> <message>   (lists people, shows a conversation, sends)
npm        npm install <pkg>[@range]..   npm uninstall <pkg>..   npm ls   npm search <words>   npm apps [words]
           in a project: npm install (its package.json, into ./node_modules)   npm run [script]   node <script>
           npx <pkg> (install and launch a WOrS app package)   Packages go in /node_modules.
System     uname [-a]   date   uptime   free   df   dmesg   whoami   hostname   neofetch
           sudo <cmd>   http on|off   update [check|install]   panic   reboot   shutdown   history   clear   exit
Hacking    gh auth login|status|logout   gh repo clone [owner/repo] [dir] [-b ref]   gh status
           gh diff [path..]   gh pr create -t <title> [-b body] [--branch name] [--draft]   gh pr view
           code [path]   hack [dir] [--bundles] | hack ls | hack rm <name>   (docs/self-hosting.md has the tour)

Pipes (|) and redirects (>, >>, 2>) work. The kernel's source is /boot/kernel.js.`;

/** The nearest folder at or above the current one with a package.json, as npm finds it. */
async function projectDir() {
  for (let d = cwd; ; d = d.slice(0, d.lastIndexOf('/')) || '/') {
    if ((await fs.stat(`${d === '/' ? '' : d}/package.json`))?.type === 'file') return d;
    if (d === '/') return null;
  }
}

/**
 * An npm script, in its project's folder. Each `&&`-separated part is a WOrS
 * command; `node <file>` runs in the node runner (os/node/worker.js). No pipes
 * or other shells' syntax: WOrS has no sh.
 */
async function runScript(script, extra, dir) {
  const parts = script.split('&&').map((p) => p.trim());
  let output = '';
  for (const [i, part] of parts.entries()) {
    const [cmd, ...args] = tokenize(part);
    if (typeof cmd !== 'string' || args.some((a) => typeof a !== 'string') || /[;|<>`$]/.test(part)) {
      throw Object.assign(new Error(`can't run "${part}": WOrS runs npm scripts made of commands joined with &&, without pipes or redirects`), { status: 501, statusText: 'Not Implemented' });
    }
    const all = i === parts.length - 1 ? [...args, ...extra] : args;
    globalThis.lastExitCode = 0;
    if (cmd === 'node') output += await COMMANDS.node(all, null, { cwd: dir });
    else if (COMMANDS[cmd] && !['npm', 'npx', 'cd', 'exit'].includes(cmd)) output += (await COMMANDS[cmd](all, null, {})) ?? '';
    else throw Object.assign(new Error(`can't run "${part}": ${cmd} is not a WOrS command`), { status: 501, statusText: 'Not Implemented' });
    if (globalThis.lastExitCode) throw Object.assign(new Error(`"${part}" exited with status ${globalThis.lastExitCode}`), { status: 500, statusText: 'Internal Server Error' });
  }
  return output;
}

const COMMANDS = {
  help: () => HELP,
  arm: ([path, ...args], stdin, ctx) => { if (!path) throw new Error('usage: arm <ELF path> [args...]'); return execProgram(P(path), args, stdin, ctx, 'arm'); },
  async node(args, stdin, ctx = {}) {
    const dir = ctx.cwd || cwd;
    if (args[0] === '-v' || args[0] === '--version') return 'v22.0.0 (WOrS: Node build scripts, bundled by esbuild-wasm and run in a Web Worker)';
    if (!args.length || args[0].startsWith('-')) throw Object.assign(new Error(args.length ? `node ${args[0]}: WOrS runs script files only: node <script> [args...]` : 'usage: node <script.mjs> [args...] (build scripts: fs, path, crypto, esbuild; docs/self-hosting.md)'), { status: args.length ? 501 : 400, statusText: args.length ? 'Not Implemented' : 'Bad Request' });
    const [script, ...rest] = args;
    const path = norm(script, dir);
    if ((await fs.stat(path))?.type !== 'file') throw Object.assign(new Error(`Cannot find module '${path}'`), { status: 404, statusText: 'Not Found' });
    return job('node', path, { entry: `node:${path}`, architecture: 'js-worker' }, ctx, async (io) => {
      try { return { exitCode: (await runNode({ script: path, args: rest, cwd: dir, signal: io.signal, stdout: io.stdout, stderr: io.stderr })).exitCode }; } catch (e) {
        if (e.interrupted) throw new Error('^C (interrupted)');
        throw e;
      }
    });
  },
  wasm: ([path, ...args], stdin, ctx) => { if (!path) throw new Error('usage: wasm <file.wasm> [args...]'); return execProgram(path.includes('/') ? path : './' + path, args, stdin, ctx, 'wasm'); },
  man: ([page]) => (page ? `No manual entry for ${page}. It's a web app: try clicking things until it works.` : 'What manual page do you want?'),

  async ls(args, stdin, ctx) {
    const [f, paths] = flags(args);
    const targets = paths.length ? paths : ['.'];
    const out = [];
    for (const t of targets) {
      const p = P(t);
      const st = await fs.stat(p);
      if (!st) throw Object.assign(new Error(`cannot access '${t}': No such file or directory`), { status: 404, statusText: 'Not Found' });
      let entries = st.type === 'dir' ? await fs.list(p) : [{ name: t, type: 'file', size: st.size, mtime: Date.parse(st.mtime) }];
      if (!f.has('a')) entries = entries.filter((e) => !e.name.startsWith('.'));
      if (targets.length > 1) out.push(`${t}:`);
      if (f.has('l')) {
        for (const e of entries) {
          const date = new Date(e.mtime || 0);
          const ds = date.toLocaleDateString([], { month: 'short', day: '2-digit' }) + ' ' + date.toTimeString().slice(0, 5);
          out.push(`${e.type === 'dir' ? 'drwxr-xr-x' : '-rw-r--r--'}  user  ${lpad(e.type === 'dir' ? '-' : W.fmtBytes(e.size), 8)}  ${pad(ds, 13)} ${e.name}${e.type === 'dir' ? '/' : ''}`);
        }
      } else if (ctx.piped) {
        out.push(...entries.map((e) => e.name));
      } else {
        const names = entries.map((e) => e.name + (e.type === 'dir' ? '/' : ''));
        if (names.length) out.push(names.join('   '));
      }
    }
    return out.join('\n');
  },

  async cd([dir = '/home/user']) {
    const p = P(dir);
    const st = await fs.stat(p);
    if (!st) throw Object.assign(new Error(`${dir}: No such file or directory`), { status: 404, statusText: 'Not Found' });
    if (st.type !== 'dir') throw new Error(`${dir}: Not a directory`);
    cwd = p;
    W.setTitle(`Terminal: ${tilde(cwd)}`).catch(() => {});
  },
  pwd: () => cwd,
  echo: (args) => args.join(' '),
  async cat(args, stdin, ctx) {
    if (!ctx.piped) return readInputs(args, stdin);
    if (!args.length) return stdin;
    // Bytes, not text: cat photo.png > copy.png has to be a copy, with or without another cat between.
    const parts = [];
    for (const a of args) parts.push(await fs.readBlob(P(a)));
    return new Blob(parts, { type: parts[0].type });
  },

  async head(args, stdin) {
    let n = 10; const files = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-n') n = parseInt(args[++i], 10);
      else if (/^-?\d+$/.test(args[i])) n = Math.abs(parseInt(args[i], 10));
      else files.push(args[i]);
    }
    return (await readInputs(files, stdin)).split('\n').slice(0, n).join('\n');
  },
  async tail(args, stdin) {
    let n = 10; const files = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-n') n = parseInt(args[++i], 10);
      else if (/^-?\d+$/.test(args[i])) n = Math.abs(parseInt(args[i], 10));
      else files.push(args[i]);
    }
    const lines = (await readInputs(files, stdin)).replace(/\n$/, '').split('\n');
    return lines.slice(-n).join('\n');
  },
  async grep(args, stdin) {
    const [f, rest] = flags(args);
    const [pattern, ...files] = rest;
    if (!pattern) throw new Error('usage: grep [-iv] <pattern> [file..]');
    const re = new RegExp(pattern, f.has('i') ? 'i' : '');
    return (await readInputs(files, stdin)).split('\n').filter((l) => re.test(l) !== f.has('v')).join('\n');
  },
  async wc(args, stdin) {
    const [f, files] = flags(args);
    const t = await readInputs(files, stdin);
    const lines = t ? t.replace(/\n$/, '').split('\n').length : 0;
    if (f.has('l')) return String(lines);
    return `${lpad(lines, 6)} ${lpad(t.split(/\s+/).filter(Boolean).length, 6)} ${lpad(new Blob([t]).size, 7)}`;
  },
  async sort(args, stdin) {
    const [f, files] = flags(args);
    const lines = (await readInputs(files, stdin)).replace(/\n$/, '').split('\n').sort();
    return (f.has('r') ? lines.reverse() : lines).join('\n');
  },

  async touch(args) {
    for (const a of args) { const p = P(a); if (!(await fs.exists(p))) await fs.write(p, ''); }
  },
  async mkdir(args) {
    const [f, dirs] = flags(args);
    for (const d of dirs) await fs.mkdir(P(d), { parents: f.has('p') });
  },
  async rm(args) {
    const [f, paths] = flags(args);
    if (!paths.length) throw new Error('missing operand');
    const failed = [];
    for (const p of paths) {
      try {
        if (/(^|\/)\.\.?\/*$/.test(p)) throw Object.assign(new Error(`refusing to delete '${p}'`), { status: 403, statusText: 'Forbidden' });
        await fs.rm(P(p), { recursive: f.has('r') || f.has('R') });
      } catch (e) { if (!f.has('f') || e.status !== 404) failed.push(e); }
    }
    if (failed.length === 1) throw failed[0];
    if (failed.length) throw new Error(failed.map((e) => `${e.status} ${e.statusText}: ${e.message}`).join('\nrm: '));
  },
  rmdir: async (args) => { for (const d of args) await fs.rm(P(d)); },
  mv: (args) => transfer('mv', 'move', args),
  cp: (args) => transfer('cp', 'copy', args),
  async edit([file]) {
    if (!file) throw new Error('usage: edit <file>');
    const p = P(file);
    if (!(await fs.exists(p))) await fs.write(p, '');
    await W.run('notepad', { path: p });
    return `Opened ${p} in Notepad.`;
  },
  nano: (a) => COMMANDS.edit(a),
  async vim(a) { print('vim: this is a web app, so you get Notepad. On the bright side, you can exit it.', 'term-dim'); return COMMANDS.edit(a); },

  async ps() {
    const list = await proc.list();
    const rows = [`${lpad('PID', 5)} ${lpad('PPID', 5)} STAT ${lpad('PRI', 4)}  NAME`];
    for (const p of list) rows.push(`${lpad(p.pid, 5)} ${lpad(p.ppid, 5)} ${pad(p.state, 4)} ${lpad(p.priority || 0, 4)}  ${p.title || p.name}${p.bundled ? '  [bundled WOrS]' : ''}`);
    return rows.join('\n');
  },
  async kill(args) {
    let signal = 'TERM'; const pids = [];
    for (const a of args) {
      if (/^-/.test(a)) signal = a.slice(1) === '9' ? 'KILL' : a.slice(1).replace(/^SIG/i, '');
      else pids.push(a);
    }
    if (!pids.length) throw new Error('usage: kill [-SIGNAL] <pid..>');
    const out = [];
    for (const p of pids) { const r = await proc.kill(p, signal); out.push(`killed ${r.killed.join(', ')} with ${r.signal}`); }
    return out.join('\n');
  },
  async open([target]) {
    if (!target) throw new Error('usage: open <app|path|url>');
    const app = await findApp(target);
    if (app) { const p = await W.launch(app); return `Started ${p.name} (pid ${p.pid}).`; }
    const p = await W.open(/^https?:/.test(target) ? target : P(target));
    return `Opened with ${p.name} (pid ${p.pid}).`;
  },
  run: (a) => COMMANDS.open(a),
  'xdg-open': (a) => COMMANDS.open(a),
  async top() { await W.run('taskmgr'); return 'Opened Task Manager.'; },
  async apps() {
    const list = await fs.list('/apps');
    const out = [];
    for (const e of list) {
      if (!e.name.endsWith('.wapp')) continue;
      try { const w = await fs.readJson(`/apps/${e.name}`); out.push(`${pad(w.icon + ' ' + w.name, 22)} ${pad(w.size || '', 12)} ${w.bundled ? 'bundles its own WOrS' : 'uses the shared kernel'}`); } catch { /* skip */ }
    }
    return out.join('\n');
  },

  async curl(args) {
    let method = 'GET', data, include = false, url; const headers = {};
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-X') method = args[++i].toUpperCase();
      else if (a === '-d' || a === '--data') { data = args[++i]; if (method === 'GET') method = 'POST'; }
      else if (a === '-H') { const [k, ...v] = args[++i].split(':'); headers[k.trim()] = v.join(':').trim(); }
      else if (a === '-i' || a === '-v') include = true;
      else if (a === '-I') { include = true; method = 'HEAD'; }
      else url = a;
    }
    if (!url) throw new Error('usage: curl [-i] [-X METHOD] [-d data] [-H "K: V"] <url|/sys/...>');
    const target = /^https?:\/\//.test(url) ? url : url.replace(/^\//, '');
    const r = await req(method, target, { body: data, headers });
    let out = '';
    if (include) {
      out += `HTTP/1.1 ${r.status} ${r.statusText}\n`;
      if (r.headers) r.headers.forEach((v, k) => { out += `${k}: ${v}\n`; });
      out += '\n';
    }
    if (r.status === 0) throw new Error('could not connect (the site probably blocks cross-origin requests; the web is like that)');
    const ct = (r.headers && r.headers.get('content-type')) || '';
    if (/text|json|javascript|xml|svg/.test(ct) || !ct) out += await r.text();
    else out += `[${W.fmtBytes(r.blob.size)} of ${ct}]`;
    return out;
  },
  async wget([url, file]) {
    if (!url) throw new Error('usage: wget <url> [file]');
    const r = await req('GET', url);
    if (!r.ok) throw Object.assign(new Error(`server said ${r.status} ${r.statusText}`), { status: r.status, statusText: r.statusText });
    const name = file || decodeURIComponent(new URL(url, location.href).pathname.split('/').pop() || 'index.html');
    await fs.write(P(name), r.blob);
    return `Saved ${W.fmtBytes(r.blob.size)} to ${P(name)}`;
  },
  async ping([host]) {
    if (!host) throw new Error('usage: ping <host>');
    const url = /^https?:/.test(host) ? host : `https://${host}/`;
    const out = [`PING ${host} via HTTPS (because ICMP is not a web API)`];
    for (let i = 0; i < 4; i++) {
      const t0 = performance.now();
      try {
        await fetch(url, { mode: 'no-cors', cache: 'no-store' });
        out.push(`response from ${host}: seq=${i} time=${(performance.now() - t0).toFixed(1)} ms`);
      } catch {
        out.push(`request to ${host} failed: seq=${i}`);
      }
    }
    return out.join('\n');
  },
  async install([url, ...nameParts]) {
    if (!url) throw new Error('usage: install <url> [name]');
    let name = nameParts.join(' ');
    if (!name) { try { name = new URL(url).hostname.replace(/^www\./, ''); } catch { throw new Error('not a URL'); } }
    const bundled = (await fs.read('/etc/kernel.css')).match(/--wapp-mode:\s*shared/) ? false : true;
    const p = await W.installUrl(name, url, { bundled });
    return `Installed ${name} -> ${p}${bundled ? ' (2.4 GB, includes a complimentary copy of WOrS)' : ''}`;
  },
  async uninstall([name]) {
    if (!name) throw new Error('usage: uninstall <app>');
    const app = await findApp(name);
    if (!app) throw Object.assign(new Error(`${name}: no such app`), { status: 404, statusText: 'Not Found' });
    const w = await fs.readJson(app);
    if (w.system) throw Object.assign(new Error(`${w.name} is a system app. It's load-bearing.`), { status: 403, statusText: 'Forbidden' });
    return `Uninstalled ${w.name}.${await W.uninstall(app) ? '' : " What it saved in the browser couldn't be cleared."}`;
  },

  async npm([sub, ...rest]) {
    const log = (line) => print(line, line.startsWith('GET ') ? 'term-http' : '');
    const usage = 'usage: npm install <pkg>[@range].. | uninstall <pkg>.. | ls | search <words> | apps [words] | prefix | root';
    switch (sub) {
      case 'ci': case 'i': case 'install': case 'add': {
        const specs = rest.filter((a) => !a.startsWith('-'));
        if (!specs.length || sub === 'ci') {
          // In a project: its package.json's dependencies, into its node_modules.
          const dir = await projectDir();
          if (!dir) throw Object.assign(new Error('npm install with no package, and no package.json here or above. Name a package to install it into /node_modules.'), { status: 400, statusText: 'Bad Request' });
          const dev = !rest.some((a) => a === '--production' || a === '--omit=dev');
          const { packages } = await W.npm.installProject(dir, { log, dev });
          return packages.length ? '' : `${dir}/package.json has no dependencies`;
        }
        const { packages } = await W.npm.install(specs, { log });
        return packages.map((p) => p.app
          ? `${p.name}@${p.version} is a WOrS app: it's on your desktop (${p.app}). Or run: npx ${p.name}`
          : `${p.name}@${p.version} is a library: import it from '/node_modules/${p.name}'`).join('\n');
      }
      case 'un': case 'rm': case 'remove': case 'uninstall':
        await W.npm.uninstall(rest.filter((a) => !a.startsWith('-')), { log });
        return '';
      case 'ls': case 'list': {
        const list = await W.npm.ls();
        if (!list.length) return `${W.npm.ROOT}\n└── (empty)`;
        return [W.npm.ROOT, ...list.map((p, i) => `${i === list.length - 1 ? '└──' : '├──'} ${p.name}@${p.version}${p.app ? '  (app)' : ''}${p.explicit ? '' : '  (dependency)'}`)].join('\n');
      }
      case 's': case 'find': case 'search': {
        const hits = await W.npm.search(rest.join(' '));
        if (!hits.length) return 'No matches. Somehow. On npm.';
        return hits.map((h) => `${pad(h.name, 28)} ${pad(h.version, 10)} ${h.description.slice(0, 70)}${h.keywords.includes('wors-app') ? '  [WOrS app]' : ''}`).join('\n');
      }
      case 'apps': {
        // Packages that ship a web page WOrS can run, whatever they were made for.
        const hits = await W.npm.discover(rest.join(' '));
        if (!hits.length) return 'No package in the results ships a web page. Try other words.';
        const label = { wors: 'made for WOrS', checked: 'checked', page: 'has a page' };
        return [...hits.map((h) => `${pad(h.name, 30)} ${pad(label[h.why], 14)} ${h.entry || ''}  ${(h.description || '').slice(0, 60)}`), '', 'Install one with npm install <name>, or run it with npx <name>.'].join('\n');
      }
      case 'root': return W.npm.ROOT;
      case 'prefix': return '/';
      case 'publish': throw Object.assign(new Error('publishing needs an npm token, and WOrS keeps no secrets. Publish from a computer with Node, then npm install it here. (docs/npm.md)'), { status: 501, statusText: 'Not Implemented' });
      case 'run': case 'run-script': case 'start': case 'test': case 't': {
        const dir = await projectDir();
        if (!dir) throw Object.assign(new Error(`npm ${sub}: no package.json here or above`), { status: 404, statusText: 'Not Found' });
        const pkg = JSON.parse(await fs.read(`${dir}/package.json`));
        const name = sub === 'run' || sub === 'run-script' ? rest[0] : sub === 't' ? 'test' : sub;
        if (!name) return Object.entries(pkg.scripts || {}).map(([k, v]) => `  ${k}\n    ${v}`).join('\n') || `${dir}/package.json has no scripts`;
        const script = pkg.scripts?.[name];
        if (!script) throw Object.assign(new Error(`Missing script: "${name}". npm run lists them.`), { status: 404, statusText: 'Not Found' });
        const extra = sub === 'run' || sub === 'run-script' ? rest.slice(1).filter((a, i, all) => a !== '--' || i !== all.indexOf('--')) : rest;
        print(`> ${pkg.name || 'package'}@${pkg.version || '0.0.0'} ${name}`, 'term-dim');
        print(`> ${script}`, 'term-dim');
        return runScript(script, extra, dir);
      }
      case 'exec': throw Object.assign(new Error('npm exec runs package binaries, and WOrS has no Node to run them. Try npx for WOrS apps, or node <script>.'), { status: 501, statusText: 'Not Implemented' });
      case '-v': case '--version': case 'version': return `${VERSION}-wors (npm, but the registry is spoken to over fetch())`;
      default: return usage;
    }
  },
  async npx([spec]) {
    if (!spec) throw new Error('usage: npx <pkg>[@range]');
    const { name } = W.npm.parseSpec(spec);
    let app = (await W.npm.ls()).find((p) => p.name === name)?.app;
    if (!app || spec.includes('@', 1)) {
      const log = (line) => print(line, line.startsWith('GET ') ? 'term-http' : '');
      app = (await W.npm.install([spec], { log })).packages[0].app;
    }
    if (!app) throw Object.assign(new Error(`${name} is a library, not a WOrS app, and WOrS has no Node to run its bin. Import it from '/node_modules/${name}'.`), { status: 501, statusText: 'Not Implemented' });
    await W.launch(app);
    return `Launched ${app}`;
  },

  async uname(args) {
    const t = await (await req('GET', 'sys/uname')).text();
    return args.includes('-a') ? t.trim() : 'WOrS';
  },
  async date() { const j = await (await req('GET', 'sys/time')).json(); return new Date(j.now).toString(); },
  async uptime() {
    const list = await proc.list();
    const init = list.find((p) => p.pid === 1);
    const s = Math.floor((Date.now() - (init ? init.started : Date.now())) / 1000);
    return `up ${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s, ${list.length} processes, load average: it's a browser tab`;
  },
  async free() {
    const j = await (await req('GET', 'sys/meminfo')).json();
    return [
      `${pad('', 8)}${lpad('total', 22)}${lpad('used', 12)}`,
      `${pad('Mem:', 8)}${lpad('whatever the tab gets', 22)}${lpad('unknown', 12)}`,
      `${pad('Swap:', 8)}${lpad('4 KB (cookies)', 22)}${lpad('0 B', 12)}`,
      `${pad('Disk:', 8)}${lpad(W.fmtBytes(j.storage.quotaBytes), 22)}${lpad(W.fmtBytes(j.storage.usedBytes), 12)}`,
      `Kernels running: ${j.kernels.running} (${j.kernels.bundled} of them bundled inside apps)`,
    ].join('\n');
  },
  async df() {
    const j = await (await req('GET', 'sys/meminfo')).json();
    return `Filesystem      Size      Used  Mounted on\nIndexedDB  ${lpad(W.fmtBytes(j.storage.quotaBytes), 9)} ${lpad(W.fmtBytes(j.storage.usedBytes), 9)}  /`;
  },
  dmesg: async () => (await req('GET', 'sys/dmesg')).text(),
  whoami: () => 'user (authenticated via OAuth 2.0, to your own computer)',
  hostname: () => host,
  async neofetch() {
    const [meminfo, list, apps] = await Promise.all([
      req('GET', 'sys/meminfo').then((r) => r.json()), proc.list(), fs.list('/apps'),
    ]);
    const init = list.find((p) => p.pid === 1);
    const up = Math.floor((Date.now() - (init ? init.started : Date.now())) / 60000);
    const logo = [
      '██╗    ██╗', '██║    ██║', '██║ █╗ ██║', '██║███╗██║', '╚███╔███╔╝', ' ╚══╝╚══╝ ', '  O r S   ', '', '', '', '', '',
    ];
    const info = [
      `user@${host}`, '-'.repeat(`user@${host}`.length),
      `OS: WOrS ${VERSION} (Web OpeRating System)`,
      'Kernel: sw.js (a service worker)',
      `Uptime: ${up} min`,
      `Packages: ${apps.filter((a) => a.name.endsWith('.wapp')).length} (.wapp)`,
      'Shell: wsh (web shell)',
      `Resolution: ${screen.width}x${screen.height}`,
      'Theme: /etc/user.css',
      `CPU: ${navigator.hardwareConcurrency || '?'} cores (borrowed from the browser)`,
      `Memory: whatever the tab gets`,
      `Disk: ${W.fmtBytes(meminfo.storage.usedBytes)} / ${W.fmtBytes(meminfo.storage.quotaBytes)} (IndexedDB)`,
    ];
    return info.map((l, i) => `${pad(logo[i] || '', 13)}${l}`).join('\n');
  },

  async sudo(args, stdin, ctx) {
    if (!args.length) throw new Error('usage: sudo <command>');
    print('[sudo] password for user: (skipped: you already signed in with OAuth)', 'term-dim');
    W.sudo(true);
    try {
      const [cmd, ...rest] = args;
      const fn = COMMANDS[cmd];
      if (!fn) throw Object.assign(new Error(`${cmd}: command not found`), { status: 404, statusText: 'Not Found' });
      return await fn(rest, stdin, ctx);
    } finally { W.sudo(false); }
  },
  http([mode]) {
    if (mode === 'on' || mode === 'off') { showHttp = mode === 'on'; localStorage.setItem('wors-term-http', mode); }
    return `HTTP tracing is ${showHttp ? 'on: every syscall this shell makes is printed' : 'off'}.`;
  },
  async panic() { await req('POST', 'sys/panic', { body: { reason: 'User typed `panic` into a terminal. They knew what they were doing.' } }); },
  // The parent is this machine's window manager (window.top might be a WOrS running a dev machine).
  reboot() { window.parent.location.reload(); },
  shutdown() { if (window.parent && window.parent.wors && window.parent.wors.shutdown) window.parent.wors.shutdown(); else return 'Use the start menu to shut down.'; },
  history: () => hist.map((h, i) => `${lpad(i + 1, 4)}  ${h}`).join('\n'),
  clear() { clear(); },
  async exit() { await W.exit(); },
  async update([sub]) {
    if (sub && sub !== 'check' && sub !== 'install') throw new Error('usage: update [check|install]');
    const u = await W.update.check();
    const lines = [`WOrS ${u.current} (${u.host}). Latest release: ${u.latest.tag}, ${u.latest.published ? u.latest.published.slice(0, 10) : 'unknown date'}.`];
    if (!u.available) return lines.concat('You are up to date.').join('\n');
    if (sub !== 'install') return lines.concat(`426 Upgrade Required. Run \`update install\` to install ${u.latest.tag}.`).join('\n');
    const r = await W.update.install(u.latest.tag);
    return lines.concat(r.note || 'Installed.', r.reboot ? 'Run `reboot` to start using it.' : '').filter(Boolean).join('\n');
  },
  // Everything here is a file in ~/Chat: sending writes one to ~/Chat/.outbox and the desktop does the rest.
  async chat(args) {
    const store = chatStore(fs);
    const on = (await store.status())?.on;
    if (!args.length) {
      const people = await store.people();
      const known = people.filter((p) => p.state === 'accepted'), waiting = people.filter((p) => p.state === 'request').length;
      const lines = known.map((p) => `${`${p.backend}/${p.id}`.padEnd(24)} ${p.name}${p.unread ? `  (${p.unread} unread)` : ''}`);
      if (waiting) lines.push(`${waiting} ${waiting === 1 ? 'stranger wants' : 'strangers want'} to chat. Open Chat to see.`);
      if (!lines.length) lines.push('Nobody yet. Open Chat to add someone.');
      if (!on) lines.push('Chat is off. Open Chat to turn it on.');
      return lines.join('\n');
    }
    const [name, ...rest] = args;
    const person = await store.find(name);
    if (!rest.length || rest[0] === '-n') {
      const n = Math.max(1, parseInt(rest[1] || '20', 10) || 20);
      const messages = await store.messages(person, n);
      return messages.map((m) => `${formatDate(new Date(m.at))} ${formatTime(new Date(m.at))}  ${m.from === 'me' ? 'You' : person.name}: ${cleanText(m.text).replace(/\n/g, '\n    ')}`).join('\n') || `Nothing said yet to ${person.name}.`;
    }
    if (!on) throw problem(503, 'Chat is off. Open Chat to turn it on.');
    const { id } = await store.queue(person, rest.join(' '));
    return `202 Accepted: ${OUTBOX}/${id}.json, to ${person.name}.`;
  },
  async notify(args) {
    if (!args.length) throw new Error('usage: notify <title> [body]');
    await W.notify(args[0], args.slice(1).join(' '));
  },
  async trash(args) {
    if (!args.length) throw new Error('usage: trash <path..>');
    for (const a of args) await W.trash(P(a));
  },
  async zip(args) {
    const [, [out, ...paths]] = flags(args);
    if (!out || !paths.length) throw new Error('usage: zip <out.zip> <path..>');
    if ((await fs.stat(P(out)))?.type === 'file' && !/^PK(\x03\x04|\x05\x06)/.test(await (await fs.readBlob(P(out))).slice(0, 4).text())) {
      throw Object.assign(new Error(`${P(out)} is already there, and is not a zip`), { status: 409, statusText: 'Conflict' });
    }
    const files = new Map(); // the name in the zip, and the path
    for (const p of paths) {
      const abs = P(p);
      const st = await fs.stat(abs);
      if (!st) throw Object.assign(new Error(`${p}: No such file or directory`), { status: 404, statusText: 'Not Found' });
      const root = abs.slice(0, abs.lastIndexOf('/'));
      const list = st.type === 'dir' ? [{ path: abs, type: 'dir' }, ...await W.walk(abs, { includeDirs: true })] : [{ path: abs }];
      const parents = new Set(list.map((f) => f.path.slice(0, f.path.lastIndexOf('/'))));
      for (const f of list) {
        if (f.type === 'dir' && parents.has(f.path)) continue; // only an empty folder needs an entry of its own
        const name = f.path.slice(root.length + 1) + (f.type === 'dir' ? '/' : '');
        const other = files.get(name) ?? f.path;
        if (other !== f.path) throw Object.assign(new Error(`${other} and ${f.path} would both be ${name} in the zip`), { status: 409, statusText: 'Conflict' });
        files.set(name, f.path);
      }
    }
    const entries = [];
    for (const [name, path] of files) entries.push({ name, blob: name.endsWith('/') ? new Blob([]) : await fs.readBlob(path) });
    const blob = await W.zip(entries);
    await fs.write(P(out), blob);
    const empty = entries.filter((e) => e.name.endsWith('/')).length;
    return `${P(out)}: ${entries.length - empty} files${empty ? ` and ${empty} empty folder${empty > 1 ? 's' : ''}` : ''}, ${W.fmtBytes(blob.size)}`;
  },
  async unzip(args) {
    const [f, [file, dest]] = flags(args);
    if (!file) throw new Error('usage: unzip [-o] <file.zip> [dest]');
    const target = P(dest || '.');
    const n = await W.unzipTo(await fs.readBlob(P(file)), target, (names) => {
      if (f.has('o')) return true;
      throw Object.assign(new Error(`already there: ${W.someOf(names)}. unzip -o replaces what is there.`), { status: 409, statusText: 'Conflict' });
    });
    return `Extracted ${n} files to ${target}`;
  },
  async find([dir = '.', ...rest]) {
    const nameIdx = rest.indexOf('-name');
    const pat = nameIdx >= 0 ? rest[nameIdx + 1] : null;
    const re = pat ? new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i') : null;
    const list = await W.walk(P(dir), { includeDirs: true });
    return list.filter((f) => !re || re.test(f.path.split('/').pop())).map((f) => f.path).join('\n');
  },
  async store([sub, ...rest]) {
    if (!sub) { await W.run('store'); return 'Opened App Store.'; }
    const installed = new Set();
    for (const e of await fs.list('/apps').catch(() => [])) if (e.name.endsWith('.wapp')) installed.add(e.name.slice(0, -5));
    if (sub === 'ls' || sub === 'list') {
      return INSTALLABLE.map((a) => `${installed.has(slugOf(a)) ? '✓' : ' '} ${pad(slugOf(a), 14)} ${pad(a.size || '', 9)} ${pad(a.license, 11)} ${a.name}: ${a.desc.split('. ')[0].replace(/\.$/, '')}`).join('\n')
        + '\n\nstore install <app> downloads one into /apps/<app>/. The App Store also has websites; type `store` to browse.';
    }
    if (sub === 'install') {
      const want = rest.join(' ').toLowerCase();
      if (!want) throw new Error('usage: store install <app>   (store ls lists them)');
      const app = INSTALLABLE.find((a) => slugOf(a) === want || a.name.toLowerCase() === want);
      if (!app) throw Object.assign(new Error(`${want}: no such app in the store (store ls lists them)`), { status: 404, statusText: 'Not Found' });
      const bundled = !/--wapp-mode:\s*shared/.test(await fs.read('/etc/kernel.css').catch(() => ''));
      const line = print(`${app.name}: asking for the file list of ${sourceId(app.install)}…`, 'term-dim');
      const p = await installApp(app, { bundled, onProgress: (x) => { line.textContent = `${app.name}: ${x.done}/${x.total} files, ${W.fmtBytes(x.bytes)} of ${W.fmtBytes(x.totalBytes)} (via ${x.via})`; } });
      return `Installed ${app.name} (${app.license}) -> ${p}. Run it with: open ${slugOf(app)}`;
    }
    throw new Error('usage: store [ls | install <app>]');
  },

  /* ---- developing WOrS in WOrS (docs/self-hosting.md) ---- */

  async gh(args) {
    const [cmd, sub, ...rest] = args;
    const opt = (names, list = rest) => {
      const i = list.findIndex((a) => names.includes(a));
      if (i < 0) return undefined;
      const v = list[i + 1];
      list.splice(i, 2);
      return v;
    };
    const bool = (name, list = rest) => { const i = list.indexOf(name); if (i >= 0) list.splice(i, 1); return i >= 0; };
    const progress = (m) => print(m, 'term-dim');

    if (cmd === 'auth') {
      if (sub === 'login') {
        print('Paste a GitHub token. A classic token with the public_repo scope works; so does a fine-grained one with', 'term-dim');
        print('Contents and Pull requests (read and write). Make one at https://github.com/settings/tokens', 'term-dim');
        const t = await ask('? Token: ', { secret: true });
        if (!t || !t.trim()) throw Object.assign(new Error('no token given'), { status: 400, statusText: 'Bad Request' });
        const { data, headers } = await gh.api('GET', '/user', undefined, { tok: t.trim() });
        await gh.setToken(t);
        const scopes = headers.get('x-oauth-scopes');
        return `Logged in to github.com as ${data.login}${scopes ? ` (scopes: ${scopes})` : ''}.\nThe token is in ${gh.TOKEN_FILE}. It leaves WOrS only as an Authorization header to api.github.com.`;
      }
      if (sub === 'logout') { await gh.clearToken(); return `Logged out. Deleted ${gh.TOKEN_FILE}.`; }
      if (sub === 'status' || !sub) {
        if (!(await gh.token())) return 'Not logged in. Run `gh auth login`. (Cloning public repositories works without it.)';
        const { data, headers } = await gh.api('GET', '/user');
        return `Logged in to github.com as ${data.login}. Token: ${gh.TOKEN_FILE}${headers.get('x-oauth-scopes') ? ` (scopes: ${headers.get('x-oauth-scopes')})` : ''}`;
      }
    }
    if (cmd === 'repo' && sub === 'clone') {
      const ref = opt(['-b', '--branch']);
      const [repo, dir] = rest;
      const target = dir ? P(dir) : repo ? P(`/home/user/src/${gh.parseRepo(repo).split('/')[1]}`) : gh.DEFAULT_DIR;
      const r = await gh.clone(repo || gh.DEFAULT_REPO, target, { ref, onProgress: progress });
      return `Cloned ${r.repo}@${r.base} (${r.commit.slice(0, 7)}) into ${r.dir}.\nNext: cd ${tilde(r.dir)}, \`code .\` to edit, \`hack\` to boot it, \`gh pr create\` to send it back.`;
    }
    if (cmd === 'status') {
      const { root, meta, changes } = await gh.status(cwd);
      const head = `On ${meta.branch ? `branch ${meta.branch} (${meta.pushRepo})` : `${meta.repo}@${meta.base}`}, at ${meta.commit.slice(0, 7)}${meta.pr ? `, PR #${meta.pr.number}` : ''}. Clone: ${tilde(root)}`;
      if (!changes.length) return head + '\nNothing changed. 304 Not Modified.';
      return [head, ...changes.map((c) => `  ${c.status}  ${c.path}`)].join('\n');
    }
    if (cmd === 'diff') {
      const d = await gh.diff(cwd, [sub, ...rest].filter(Boolean));
      return d || 'No changes.';
    }
    if (cmd === 'pr' && sub === 'create') {
      const title = opt(['-t', '--title']);
      const body = opt(['-b', '--body']) || '';
      const branch = opt(['--branch', '-H', '--head']);
      const draft = bool('--draft') || bool('-d');
      const r = await gh.pullRequest(cwd, { title, body, branch, draft, onProgress: progress });
      if (!r.pushed) return `Nothing new to push. Pull request: ${r.pr.url}`;
      return r.created ? `Opened pull request #${r.pr.number}: ${r.pr.url}` : `Pushed ${r.commit.slice(0, 7)} to ${r.branch}, which updates #${r.pr.number}: ${r.pr.url}`;
    }
    if (cmd === 'pr' && (sub === 'view' || sub === 'status')) {
      const root = await gh.findRoot(cwd);
      const meta = root && await gh.readMeta(root);
      if (!meta || !meta.pr) return 'No pull request yet for this clone. Make one: gh pr create -t "what it does"';
      if (bool('--web') || bool('-w')) { await W.run('browser', { url: meta.pr.url }); return `Opened ${meta.pr.url}`; }
      return `#${meta.pr.number} ${meta.pr.url}  (branch ${meta.branch} on ${meta.pushRepo})`;
    }
    return 'usage: gh auth login|status|logout\n       gh repo clone [owner/repo] [dir] [-b ref]\n       gh status | gh diff [path..]\n       gh pr create -t <title> [-b <body>] [--branch name] [--draft] | gh pr view [--web]';
  },
  git() {
    throw Object.assign(new Error("Git's wire protocol has no CORS headers, so browsers can't speak it to GitHub. Use `gh`, which speaks HTTP: gh repo clone, gh status, gh diff, gh pr create."), { status: 501, statusText: 'Not Implemented' });
  },
  async code([target]) {
    const p = P(target || '.');
    await W.run('code', { path: p });
    return `Opened ${p} in Code.`;
  },
  async hack(args) {
    const [sub, ...rest] = args;
    const must = async (r) => {
      if (r.ok) return r;
      let msg = r.statusText;
      try { msg = (await r.json()).error || msg; } catch { /* not json */ }
      throw Object.assign(new Error(msg), { status: r.status, statusText: r.statusText });
    };
    if (sub === 'ls') {
      const list = await (await must(await req('GET', 'sys/hack'))).json();
      if (!list.length) return 'No dev machines. `hack` boots one from ~/src/wors.';
      return list.map((d) => `${pad(d.name, 16)} ${pad(tilde(d.src), 28)} ${d.url}`).join('\n');
    }
    if (sub === 'rm') {
      if (!rest[0]) throw new Error('usage: hack rm <name>');
      await must(await req('DELETE', `sys/hack/${encodeURIComponent(rest[0])}`));
      return `Deleted dev machine ${rest[0]} (and its disk). The source folder is untouched.`;
    }
    const bundles = args.includes('--bundles');
    const target = args.find((a) => !a.startsWith('--'));
    const dir = target ? P(target) : (await gh.findRoot(cwd)) || gh.DEFAULT_DIR;
    const name = dir.split('/').pop().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'dev';
    const info = await (await must(await req('POST', `sys/hack/${name}`, { body: { src: dir, mode: bundles ? 'bundles' : 'source' } }))).json();
    for (const p of await proc.list()) if (p.entry === info.url) await proc.kill(p.pid).catch(() => {});
    const p = await proc.spawn({ name: `WOrS (${name})`, title: `WOrS, booted from ${tilde(dir)}`, icon: '🧪', entry: info.url });
    return `Booted ${tilde(dir)} as dev machine '${name}' (pid ${p.pid}).\nIts kernel runs inside this one, and its apps run ${bundles ? 'their built bundles, in QuickJS' : 'straight from source (no build step)'}. Its disk is separate from yours.\nEdit, then reload it (or run \`hack\` again).`;
  },
};

/* ------------------------------------------------------------------ start */

(async () => {
  renderPrompt();
  try { host = (await fs.read('/etc/hostname')).trim() || 'wors'; } catch { /* default */ }
  try {
    const motd = await fs.read('/etc/motd');
    for (const l of motd.replace(/\n$/, '').split('\n')) print(l, 'term-dim');
  } catch { /* no motd */ }
  print('');
  renderPrompt();
  input.focus();
  if (W.args.run && W.args.report) {
    // Run for the Assistant: same command, same window, then PUT the output
    // where it asked for it.
    const echo = print('', '');
    echo.append(promptEl.cloneNode(true), W.args.run);
    const started = performance.now();
    capture = { lines: [], errors: 0 };
    inputLine.style.visibility = 'hidden';
    busy = true;
    try { await execLine(W.args.run); } catch (e) { print(String((e && e.message) || e), 'term-err'); } finally {
      busy = false;
      inputLine.style.visibility = '';
      renderPrompt();
    }
    const { lines, errors } = capture;
    capture = null;
    const report = { command: W.args.run, cwd, output: lines.join('\n'), failed: errors > 0, ms: Math.round(performance.now() - started) };
    await fs.write(norm(W.args.report), JSON.stringify(report), { parents: true })
      .catch((e) => print(`wsh: could not report back to ${W.args.report}: ${e.status || ''} ${e.message}`, 'term-err'));
    input.focus();
  } else if (W.args.run) {
    await runTyped(W.args.run);
  }
})();
