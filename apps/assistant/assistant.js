/*
 * Assistant: the AI agent built into WOrS.
 *
 * It talks to a model over HTTPS and to WOrS over HTTP, which is the same
 * thing with fewer letters. Every tool it has is one or more WOrS syscalls,
 * and every tool result starts with the HTTP status line the kernel sent back.
 *
 * Which model is up to you (providers.js): ELIZA, which runs right here and
 * needs nothing; free hosted models, with or without an account; or Claude.
 * They are all called with fetch() straight from the browser. There is no
 * server to hide behind.
 */

import W, { fs, proc, req, norm, esc, TEXT_EXT, SysError } from '../../os/sdk.js';
import { PROVIDERS, provider, needsKey, call, listModels, HttpError, STATUS_TEXT } from './providers.js';
import { eliza } from './eliza.js';
import { GUIDES, USER_GUIDES, REQUIRES, writtenPaths, guidesRead, guideIndex, askFor } from './guides.js';
import { readAsk } from '../../os/prefs.js';

W.applyTheme('assistant');

const CONFIG_DIR = '/home/user/.config/assistant';
const SETTINGS_FILE = `${CONFIG_DIR}/settings.json`;
const RUN_DIR = '/home/user/.cache/assistant';
const MAX_STEPS = 40; // tool round trips per message, before 508 Loop Detected
const MAX_RESULT = 100000; // characters of a file or response handed back to the model
const COMMAND_TIMEOUT = 90000;

const $ = (id) => document.getElementById(id);
const log = $('log');
/** norm() only expands ~ at the very start of an absolute path, and models say "~/Desktop". */
const wpath = (p) => norm(String(p).trim().replace(/^~(?=\/|$)/, '/home/user'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Claude's key keeps the file name it had before there was a choice. */
const keyFile = (p) => `${CONFIG_DIR}/${p.id === 'anthropic' ? 'api-key' : `${p.id}-key`}`;

let settings = { provider: 'eliza', models: {}, optIn: {} };
const keys = {}; // provider id -> key, read from ~/.config/assistant
const modelLists = {}; // provider id -> [{id, label}]
let history = []; // the conversation, in Messages API shape, whoever is answering
let busy = false;
let controller = null;
let pendingConfirm = null;

const current = () => provider(settings.provider);
const modelFor = (p) => settings.models[p.id] || (modelLists[p.id] || p.models)[0].id;
const shortName = (p) => p.label.replace(/\s*\(.*$/, '');
const ready = (p) => (needsKey(p) ? !!keys[p.id] : p.group !== 'free' || !!settings.optIn[p.id]);

/* --------------------------------------------------------------- errors */

const statusLine = (status, statusText) => `${status} ${statusText || STATUS_TEXT[status] || ''}`.trim();
const statusClass = (status) => (status === 418 ? 'status-418' : `status-${Math.floor(status / 100)}xx`);

function toHttpError(e) {
  if (e instanceof HttpError) return e;
  if (e && typeof e.status === 'number') return new HttpError(e.status, e.message, { statusText: e.statusText });
  const message = String((e && e.message) || e);
  const m = message.match(/^(\d{3})\b:?\s*(.*)$/s); // the SDK's open() throws "404: /path: no such file"
  if (m) return new HttpError(+m[1], m[2]);
  if (e && e.name === 'AbortError') return new HttpError(499, 'stopped by the user');
  if (e && e.name === 'TypeError') return new HttpError(502, `couldn't reach ${current().host || 'the model'} (${message})`);
  return new HttpError(500, message);
}

/* ----------------------------------------------------------------- tools */

const str = (description) => ({ type: 'string', description });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const PATH = str('Absolute WOrS path. ~ means /home/user.');
const APPS = ['terminal', 'files', 'notepad', 'code', 'browser', 'taskmgr', 'settings', 'photos', 'media', 'store', 'assistant', 'calendar', 'clock', 'weather', 'contacts', 'chat', 'writer', 'sheets', 'slides'];

const TOOLS = [
  { name: 'list_directory', description: 'List a directory (GET fs/<path>). Returns one line per entry: type, size, name.', input_schema: object({ path: PATH }) },
  { name: 'read_file', description: 'Read a text file (GET fs/<path>). Large files are cut off at 100,000 characters.', input_schema: object({ path: PATH }) },
  { name: 'write_file', description: 'Create or replace a text file (PUT fs/<path>), creating parent directories. The user can undo it.', input_schema: object({ path: PATH, content: str('The complete new contents of the file.') }) },
  { name: 'make_directory', description: 'Create a directory and its parents (MKCOL fs/<path>).', input_schema: object({ path: PATH }) },
  { name: 'move', description: 'Move or rename a file or directory (MOVE fs/<from>). Asks first if the destination exists.', input_schema: object({ from: PATH, to: PATH }) },
  { name: 'delete', description: 'Delete a file or directory. By default it goes to the Trash (MOVE to ~/.Trash); permanent: true sends a real DELETE. Always asks the user first.', input_schema: object({ path: PATH, permanent: { type: 'boolean', description: 'Skip the Trash. Default false.' } }, ['path']) },
  { name: 'list_processes', description: 'List running processes (GET sys/proc): pid, name, title, entry.', input_schema: object({}) },
  { name: 'kill_process', description: 'Kill a process and its children (DELETE sys/proc/<pid>). Killing pid 1 panics the kernel. Always asks the user first.', input_schema: object({ pid: { type: 'integer', description: 'Process id from list_processes.' } }) },
  { name: 'open', description: 'Open a file, folder or http(s) URL with the app that handles it, in a new window.', input_schema: object({ target: str('A WOrS path or an http(s) URL.') }) },
  { name: 'launch_app', description: `Start an app in a new window. System apps: ${APPS.join(', ')}. Installed apps by name (e.g. "Calculator") or by .wapp path.`, input_schema: object({ app: str('App name or /apps/<name>.wapp path.'), args: { type: 'object', description: 'Optional app arguments, e.g. {"path": "/home/user/notes.txt"} for notepad or code, {"url": "..."} for browser.' } }, ['app']) },
  { name: 'run_command', description: 'Run a wsh command line in a new Terminal window and return what it printed. Pipes, > and >> work. Commands that only look at things run at once; anything else asks the user first. Interactive commands time out after 90 s.', input_schema: object({ command: str('One wsh command line, e.g. "ls -l ~ | grep txt".'), cwd: str('Working directory. Default /home/user.') }, ['command']) },
  { name: 'syscall', description: 'Make any WOrS syscall: an HTTP request to a path relative to the OS, like "sys/uname" or "fs/etc/motd". GET and HEAD run at once; other methods and sudo ask the user first. Returns the status line and body.', input_schema: object({ method: { type: 'string', enum: ['GET', 'HEAD', 'PUT', 'POST', 'PATCH', 'DELETE', 'MKCOL', 'MOVE', 'COPY'] }, path: str('Syscall path, e.g. "sys/proc" or "fs/home/user/notes.txt".'), body: str('Optional request body. JSON is sent as application/json.'), headers: { type: 'object', description: 'Optional extra request headers, e.g. {"Destination": "..."}.' }, sudo: { type: 'boolean', description: 'Add X-WOrS-Sudo: please. Needed for /etc, /boot, sys/update and sys/reset.' } }, ['method', 'path']) },
  { name: 'power', description: 'Shut down or reboot WOrS. Always asks the user first.', input_schema: object({ action: { type: 'string', enum: ['shutdown', 'reboot'] } }) },
  { name: 'switch_theme', description: 'Switch WOrS to a saved theme (/etc/themes/<theme>.css) by rewriting the @import at the top of /etc/user.css. "" switches the theme off. Can be undone.', input_schema: object({ theme: str('The theme\'s file name without .css, e.g. "cyberpunk", or "" for none.') }) },
  { name: 'read_guide', description: 'Load one of the guides listed in the system prompt: reference text for a kind of task, kept out of the prompt until needed. Read it before the task it names; once per chat is enough.', input_schema: object({ topic: str('A guide name from the list, e.g. "theming".') }) },
];
for (const tool of TOOLS) tool.eager_input_streaming = true;

/** Streamed tool inputs aren't validated by the API, so we do it. Returns an error message or null. */
function validate(tool, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'input must be a JSON object';
  const schema = tool.input_schema;
  // Small models add fields, send null for "not given", and quote numbers. Forgive what can't hurt.
  for (const [key, value] of Object.entries(input)) {
    const spec = schema.properties[key];
    if (!spec || value === null) { delete input[key]; continue; }
    if (spec.type === 'integer' && typeof value === 'string' && /^-?\d+$/.test(value.trim())) input[key] = +value;
    if (spec.type === 'boolean' && (value === 'true' || value === 'false')) input[key] = value === 'true';
    if (spec.type === 'string' && typeof value === 'number') input[key] = String(value);
    if (spec.type === 'object' && typeof value === 'string') { try { input[key] = JSON.parse(value); } catch { /* checked below */ } }
  }
  for (const key of schema.required) if (input[key] === undefined) return `missing required field "${key}"`;
  for (const [key, value] of Object.entries(input)) {
    const spec = schema.properties[key];
    if (spec.type === 'integer' ? !Number.isInteger(value) : spec.type === 'object' ? (typeof value !== 'object' || value === null || Array.isArray(value)) : typeof value !== spec.type) return `"${key}" must be ${spec.type === 'integer' ? 'an integer' : `a ${spec.type}`}`;
    if (spec.enum && !spec.enum.includes(value)) return `"${key}" must be one of ${spec.enum.join(', ')}`;
  }
  return null;
}

const clip = (text, max = current().maxResult || MAX_RESULT) => (text.length > max ? `${text.slice(0, max)}\n[... cut off: ${text.length - max} more characters]` : text);
const ok = (r, body = '') => ({ status: r.status, statusText: r.statusText, text: body });

// wsh commands that only look at things, so the Assistant may run them without asking.
const SAFE_COMMANDS = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'wc', 'sort', 'find', 'echo', 'ps', 'apps', 'uname', 'date', 'uptime', 'free', 'df', 'dmesg', 'whoami', 'hostname', 'neofetch', 'pwd', 'help', 'history', 'ping']);
function commandIsSafe(command) {
  if (/[>;&`$]/.test(command)) return false;
  return command.split('|').every((stage) => SAFE_COMMANDS.has(stage.trim().split(/\s+/)[0]));
}

const trashName = (p) => p.split('/').pop();

/**
 * What the user is asked before a tool runs, or null if it can just run.
 * Settings > Assistant > Ask before (--assistant-ask in /etc/kernel.css)
 * decides: changes that can be undone just happen, with an Undo button,
 * unless it is "everything"; destructive ones ask unless it is "nothing";
 * turning on code (a JS snippet) always asks, and so does anything that could
 * send a chat message. guides.js askFor() sorts them.
 */
async function confirmation(name, input) {
  const level = readAsk(await fs.read('/etc/kernel.css').catch(() => ''));
  const kind = askFor(name, input, wpath, { safeCommand: commandIsSafe, exists: await existing(name, input) });
  if (kind === 'none') return null;
  if (kind === 'code') return codeConfirmation(name, input);
  if (kind === 'chat') return chatConfirmation(name, input);
  if (kind === 'reversible' && level !== 'everything') return null;
  if (kind === 'destructive' && level === 'nothing') return null;
  return describeConfirmation(name, input);
}
/** Which of the paths a tool would overwrite already exist: move over a file vs over nothing. */
async function existing(name, input) {
  if (name === 'move') return fs.exists(wpath(input.to));
  return false;
}
function codeConfirmation(name, input) {
  return { title: 'Turn on JavaScript? It is code, and it will run in the WOrS shell with full access.', requests: [`${name} ${describe(name, input)}`, input.content ? input.content.slice(0, 400) : ''].filter(Boolean) };
}
/** Shows all of it: what would be sent is what you're agreeing to. */
function chatConfirmation(name, input) {
  const to = [input.path, input.from, input.to].filter(Boolean).join(' -> ');
  return { title: 'Let the Assistant use Chat? This could send a message to someone, or use your chat keys. A message can\'t be unsent.', requests: [name === 'run_command' ? `$ ${input.command}` : `${input.method || name} ${to}`, input.content || (typeof input.body === 'string' ? input.body : input.body ? JSON.stringify(input.body) : '')].filter(Boolean) };
}
async function describeConfirmation(name, input) {
  switch (name) {
    case 'switch_theme': return { title: input.theme ? `Switch to the ${input.theme} theme?` : 'Switch the theme off?', requests: ['PUT fs/etc/user.css', `@import url("themes/${input.theme}.css")`] };
    case 'make_directory': return { title: `Create ${wpath(input.path)}?`, requests: [`MKCOL fs${wpath(input.path)}`] };
    case 'write_file': {
      const p = wpath(input.path);
      const there = await fs.exists(p);
      return { title: there ? `Replace ${p}?` : `Create ${p}?`, requests: [`PUT fs${p}`, `(${input.content.length} characters${there ? ", replacing what's there now" : ''})`] };
    }
    case 'move': {
      const to = wpath(input.to);
      const over = await fs.exists(to);
      return { title: over ? `Move ${wpath(input.from)} over ${to}, which already exists?` : `Move ${wpath(input.from)} to ${to}?`, requests: [`MOVE fs${wpath(input.from)}`, `Destination: fs${to}`] };
    }
    case 'delete': {
      const p = wpath(input.path);
      return input.permanent
        ? { title: `Permanently delete ${p}?`, requests: [`DELETE fs${p}`, 'Depth: infinity', '(No Trash. It is gone.)'] }
        : { title: `Move ${p} to the Trash?`, requests: [`MOVE fs${p}`, `Destination: fs${W.TRASH}/${trashName(p)}`] };
    }
    case 'kill_process': return { title: `Kill process ${input.pid}?`, requests: [`DELETE sys/proc/${input.pid}?signal=TERM`, ...(input.pid === 1 ? ['(pid 1 is init. The kernel will panic.)'] : [])] };
    case 'run_command': return { title: 'Run this in Terminal?', requests: [`$ ${input.command}`] };
    case 'syscall': {
      const path = String(input.path).replace(/^\/+/, '');
      const lines = [`${input.method} ${path}`];
      for (const [k, v] of Object.entries(input.headers || {})) lines.push(`${k}: ${v}`);
      if (input.sudo) lines.push('X-WOrS-Sudo: please');
      if (input.body) lines.push('', input.body.length > 400 ? input.body.slice(0, 400) + '...' : input.body);
      return { title: input.sudo ? 'Make this syscall as root?' : 'Make this syscall?', requests: lines };
    }
    case 'power': return { title: input.action === 'reboot' ? 'Reboot WOrS?' : 'Shut down WOrS?', requests: [input.action === 'reboot' ? 'Reboot. Your windows come back afterwards.' : 'Shut down. Unsaved work in other apps is lost.'] };
    default: return null;
  }
}

async function findApp(app) {
  if (/\.wapp$/i.test(app)) return () => W.launch(wpath(app));
  const key = app.toLowerCase().replace(/\s+/g, '');
  const alias = { taskmanager: 'taskmgr', appstore: 'store', mediaplayer: 'media', ai: 'assistant' }[key] || key;
  if (APPS.includes(alias)) return (args) => W.run(alias, args);
  const slug = app.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (await fs.exists(`/apps/${slug}.wapp`)) return (args) => W.launch(`/apps/${slug}.wapp`, args ? { args } : {});
  throw new HttpError(404, `no app called "${app}". Try list_directory /apps.`);
}

const IMPLEMENTATIONS = {
  async list_directory({ path }) {
    const p = wpath(path);
    const r = await req('GET', 'fs' + W.enc(p), { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new SysError(r, `${p}: ${(await r.json().catch(() => ({}))).error || 'cannot list'}`);
    const entries = await r.json();
    return ok(r, entries.map((e) => `${e.type === 'dir' ? 'dir ' : 'file'} ${String(e.type === 'dir' ? '' : e.size).padStart(9)}  ${e.name}${e.type === 'dir' ? '/' : ''}`).join('\n') || '(empty)');
  },
  async read_file({ path }) {
    const p = wpath(path);
    const st = await fs.stat(p);
    if (!st) throw new HttpError(404, `${p}: no such file or directory`);
    if (st.type === 'dir') return { status: 200, statusText: 'OK', text: `${p} is a directory. Use list_directory.` };
    const r = await req('GET', 'fs' + W.enc(p));
    if (!r.ok) throw new SysError(r, `${p}: ${(await r.json().catch(() => ({}))).error || 'cannot read'}`);
    const text = await r.text();
    if (!TEXT_EXT.test(p) && text.includes('\u0000')) return ok(r, `${p} is a binary file (${r.blob.size} bytes). Not printing it.`);
    return ok(r, clip(text));
  },
  async write_file({ path, content }) {
    const p = wpath(path);
    const r = await fs.write(p, content, { parents: true });
    return ok(r, `Wrote ${content.length} characters to ${p}.`);
  },
  async make_directory({ path }) {
    const p = wpath(path);
    const r = await fs.mkdir(p, { parents: true });
    return ok(r, `Created ${p}.`);
  },
  async move({ from, to }) {
    const a = wpath(from), b = wpath(to);
    if (await fs.exists(b)) await fs.rm(b, { recursive: true }); // the user said yes
    const r = await fs.move(a, b);
    return ok(r, `Moved ${a} to ${b}.`);
  },
  async delete({ path, permanent }) {
    const p = wpath(path);
    if (permanent) { const r = await fs.rm(p, { recursive: true }); return ok(r, `Deleted ${p}. It is not in the Trash.`); }
    const name = await W.trash(p);
    return { status: 200, statusText: 'OK', text: `Moved ${p} to the Trash as ${W.TRASH}/${name}. The user can restore it from Files.` };
  },
  async list_processes() {
    const r = await req('GET', 'sys/proc');
    const list = await r.json();
    return ok(r, list.map((p) => `${String(p.pid).padStart(4)}  ${p.name}${p.title && p.title !== p.name ? ` (${p.title})` : ''}  ${p.entry || ''}`).join('\n'));
  },
  async kill_process({ pid }) {
    const r = await req('DELETE', `sys/proc/${pid}?signal=TERM`);
    const body = await r.text();
    if (!r.ok) throw new SysError(r, body);
    return ok(r, body);
  },
  async open({ target }) {
    const p = await W.open(target);
    return { status: 201, statusText: 'Created', text: `Opened ${target}${p && p.pid ? ` (pid ${p.pid}, ${p.name})` : ''}.` };
  },
  async launch_app({ app, args }) {
    const start = await findApp(app);
    const p = await start(args || {});
    return { status: 201, statusText: 'Created', text: `Started ${p.name} (pid ${p.pid}).` };
  },
  async run_command({ command, cwd }, signal) {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const report = `${RUN_DIR}/run-${id}.json`;
    const p = await W.run('terminal', { run: command, report, cwd: cwd ? wpath(cwd) : '/home/user' });
    const deadline = Date.now() + COMMAND_TIMEOUT;
    while (Date.now() < deadline) {
      if (signal.aborted) throw new HttpError(499, `stopped waiting. The command may still be running in Terminal (pid ${p.pid}).`);
      await sleep(400);
      if (await fs.exists(report)) {
        const result = JSON.parse(await fs.read(report));
        await fs.rm(report).catch(() => {});
        const text = `$ ${command}  (Terminal pid ${p.pid}, ${result.ms} ms${result.failed ? ', printed errors' : ''})\n${clip(result.output || '(no output)')}`;
        return { status: result.failed ? 500 : 200, statusText: result.failed ? 'Internal Server Error' : 'OK', text };
      }
    }
    throw new HttpError(504, `the command didn't finish within ${COMMAND_TIMEOUT / 1000} s. It's still in its Terminal window (pid ${p.pid}), maybe waiting for input.`);
  },
  async syscall({ method, path, body, headers, sudo }) {
    path = String(path).replace(/^\/+/, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(path)) throw new HttpError(400, 'syscall paths are relative to WOrS, like "sys/uname". For the web, use open.');
    const h = { ...(headers || {}) };
    let b = body;
    if (typeof b === 'string' && /^\s*[[{]/.test(b)) { try { JSON.parse(b); h['Content-Type'] = h['Content-Type'] || 'application/json'; } catch { /* plain text */ } }
    W.sudo(!!sudo);
    let r;
    try { r = await req(method, path, { body: b, headers: h }); } finally { W.sudo(false); }
    const type = r.headers.get('Content-Type') || '';
    const lines = [];
    if (method === 'HEAD') r.headers.forEach((v, k) => lines.push(`${k}: ${v}`));
    const text = method === 'HEAD' ? lines.join('\n')
      : /^(text\/|application\/(json|javascript|xml))/.test(type) || !type ? await r.text() : `(${type}, ${r.blob.size} bytes)`;
    return { status: r.status, statusText: r.statusText, text: clip(text), error: !r.ok };
  },
  async switch_theme({ theme }) {
    const slug = String(theme || '').trim().replace(/\.css$/, '').replace(/^.*\//, '');
    if (slug && !(await fs.exists(W.themes.path(slug)))) {
      const have = (await W.themes.list()).map((t) => t.slug).join(', ');
      throw new HttpError(404, `there is no ${W.themes.path(slug)}. Themes: ${have || 'none yet'}. Write the file first.`);
    }
    await W.themes.switch(slug);
    return { status: 200, statusText: 'OK', text: slug ? `Switched to ${W.themes.path(slug)}. /etc/user.css now imports it; every window restyles live.` : 'Switched the theme off. /etc/user.css no longer imports one.' };
  },
  async read_guide({ topic }) {
    const t = String(topic).trim().toLowerCase();
    if (GUIDES[t]) return { status: 200, statusText: 'OK', text: GUIDES[t].text };
    const own = `${USER_GUIDES}/${t.replace(/[^\w.-]/g, '')}.md`;
    if (await fs.exists(own)) return { status: 200, statusText: 'OK', text: clip(await fs.read(own)) };
    const names = [...Object.keys(GUIDES), ...(await ownGuides()).map((g) => g.topic)];
    throw new HttpError(404, `there is no guide called "${topic}". Guides: ${names.join(', ')}.`);
  },
  async power({ action }) {
    const wm = window.parent.wors;
    if (!wm || typeof wm[action] !== 'function') throw new HttpError(501, 'this Assistant is not running inside the WOrS desktop.');
    setTimeout(() => wm[action](), 600);
    return { status: 202, statusText: 'Accepted', text: action === 'reboot' ? 'Rebooting.' : 'Shutting down. Goodbye.' };
  },
};

function describe(name, input) {
  switch (name) {
    case 'list_directory': case 'read_file': case 'make_directory': return wpath(input.path);
    case 'write_file': return `${wpath(input.path)} (${input.content.length} chars)`;
    case 'move': return `${wpath(input.from)} → ${wpath(input.to)}`;
    case 'delete': return wpath(input.path) + (input.permanent ? ' (permanently)' : '');
    case 'kill_process': return String(input.pid);
    case 'open': return input.target;
    case 'launch_app': return input.app;
    case 'run_command': return `$ ${input.command}`;
    case 'syscall': return `${input.method} ${String(input.path).replace(/^\/+/, '')}${input.sudo ? ' (sudo)' : ''}`;
    case 'power': return input.action;
    case 'read_guide': return input.topic;
    case 'switch_theme': return input.theme || '(none)';
    default: return '';
  }
}

/* ------------------------------------------------------------------ undo */

/*
 * Changes that can be undone just happen. Before one runs, this keeps what it
 * changes (the file as it was, or where a thing was moved from), and the
 * reply ends with an Undo button for all of that turn's changes.
 */
let turnUndo = [];
let undoneNotes = []; // told to the model with the next message

async function snapshot(p) {
  const st = await fs.stat(p).catch(() => null);
  if (!st) return { label: p, run: () => fs.rm(p, { recursive: true }).catch(() => {}) };
  if (st.type === 'dir') return null; // replacing a directory is not something Undo can promise
  const blob = await fs.readBlob(p);
  return { label: p, run: () => fs.write(p, blob, { parents: true }) };
}
async function undoFor(name, input) {
  switch (name) {
    case 'write_file': return snapshot(wpath(input.path));
    case 'switch_theme': return snapshot('/etc/user.css');
    case 'make_directory': {
      const p = wpath(input.path);
      if (await fs.exists(p)) return null;
      return { label: p, run: async () => { if (!(await fs.list(p).catch(() => [1])).length) await fs.rm(p).catch(() => {}); } };
    }
    case 'move': {
      const a = wpath(input.from), b = wpath(input.to);
      if (await fs.exists(b)) return null; // moving over something is destructive, and asked about
      return { label: `${b} → ${a}`, run: () => fs.move(b, a) };
    }
    case 'syscall': {
      const m = String(input.path).replace(/^\/+/, '').match(/^fs(\/.*)$/);
      if (m && input.method === 'PUT') return snapshot(wpath(decodeURIComponent(m[1])));
      return null;
    }
    default: return null;
  }
}
function offerUndo() {
  const steps = turnUndo.reverse();
  turnUndo = [];
  if (!steps.length) return;
  const bar = document.createElement('div');
  bar.className = 'assistant-undo';
  const text = document.createElement('span');
  const files = [...new Set(steps.map((x) => x.label))];
  text.textContent = `Changed ${files.length === 1 ? files[0] : `${files.length} things`}.`;
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = 'Undo';
  b.onclick = async () => {
    b.disabled = true;
    for (const st of steps) await st.run().catch(() => {});
    text.textContent = `Undone: ${files.join(', ')}.`;
    b.remove();
    undoneNotes.push(`(The user pressed Undo on your changes to ${files.join(', ')}. They are back as they were.)`);
  };
  bar.append(text, b);
  add(bar);
}

/** Runs one tool_use block and returns its tool_result. Never throws. */
async function runTool(block, { truncated = false } = {}) {
  const line = addTool(`🔧 ${block.name} ${block.invalid === undefined ? describe(block.name, block.input || {}) : ''}`);
  const result = (status, text, isError, statusText) => {
    setToolStatus(line, status, statusText);
    return { type: 'tool_result', tool_use_id: block.id, content: `${statusLine(status, statusText)}\n${text}`.trim(), ...(isError ? { is_error: true } : {}) };
  };
  if (truncated) return result(413, 'Your output hit max_tokens while writing this tool call, so its input was cut off. Nothing ran. Try a smaller step.', true);
  if (block.invalid !== undefined) return { ...result(400, ''), is_error: true, content: JSON.stringify({ INVALID_JSON: block.invalid }) };
  const tool = TOOLS.find((t) => t.name === block.name);
  if (!tool) return result(404, `There is no tool called ${block.name}.`, true);
  const problem = validate(tool, block.input);
  if (problem) return result(422, `Invalid input: ${problem}.`, true);
  const needed = missingGuide(block.name, block.input);
  if (needed) return result(428, `Nothing ran. Call read_guide with topic "${needed}" first, then try again: ${GUIDES[needed].when}.`, true);
  try {
    const ask = await confirmation(block.name, block.input);
    if (ask && !(await confirm(ask))) {
      if (controller.signal.aborted) return result(499, 'The user stopped the Assistant before answering.', true);
      return result(403, 'The user declined. Nothing ran. Ask them what they want instead of trying again.', true);
    }
    if (controller.signal.aborted) return result(499, 'The user stopped the Assistant. Nothing ran.', true);
    const undo = await undoFor(block.name, block.input);
    const out = await IMPLEMENTATIONS[block.name](block.input, controller.signal);
    if (undo && out.status < 400) turnUndo.push(undo);
    return result(out.status, out.text, out.error || out.status >= 400, out.statusText);
  } catch (e) {
    const h = toHttpError(e);
    return result(h.status, h.message, true, h.statusText);
  }
}

/* ------------------------------------------------------------ the prompt */

const PROMPT = `You are the Assistant, the AI agent built into WOrS, the Web Operating System (the r is in OpeRating). In WOrS everything is a web app, including the OS: the kernel is a service worker, syscalls are HTTP requests, errors are real HTTP status codes, processes are iframes, the scheduler is CSS, and the filesystem is IndexedDB spoken to over WebDAV. You run in a window like any other app, and you operate the computer through tools. Each tool is one or more HTTP syscalls, and each tool result starts with the HTTP status line the kernel answered with (404 Not Found, 403 Forbidden, 409 Conflict, 418 I'm a teapot, ...).

The filesystem:
- /home/user (also ~) is the user's home: Desktop, Documents, Downloads, Pictures, Music, Videos, .Trash. Files on ~/Desktop show up on the desktop.
- How WOrS looks is files: saved themes in /etc/themes/<name>.css, the active one @imported at the top of /etc/user.css (the user's own rules), CSS snippets in /etc/user.d. The shell's layout, icons and sounds are CSS custom properties too. Shortcuts, startup apps and default apps are JSON files in /etc. /etc/kernel.css holds kernel settings as CSS custom properties, each explained by a comment in the file. /etc/motd, /etc/hostname.
- /apps/*.wapp are installed apps (JSON: name, icon, entry). /boot/kernel.js is the kernel's source. Never delete it.
- Writing under /boot needs sudo: use the syscall tool with sudo: true, or "sudo" in run_command. /etc does not.

System apps for launch_app: terminal, files, notepad, code, browser, taskmgr, settings, photos, media, store, calendar, clock, weather, contacts, chat, writer, sheets, slides. Notepad, code, writer (.docx), sheets (.xlsx, .csv) and slides (.pptx) take {"path"}, files takes {"path"}, browser takes {"url"}. The Terminal shell is wsh: Unix-like, with pipes, > and >>.

Guides: reference text you load with read_guide when a task needs it, instead of guessing. Load the one that fits before you start; you don't need to say so. Some writes answer 428 Precondition Required until you have read their guide.
{{guides}}

Changes that can be undone (writing files, switching themes, moving to a free name) just happen, and the user gets an Undo button for each reply's changes, so don't ask in chat before making them: do what was asked. Destructive things (deleting, killing processes, moving over files, sudo, other syscalls, Terminal commands that change things, power) may show the user a confirmation card first, depending on their Settings; turning on a JS snippet always does. You don't need to ask in chat first; the card does that. If a result is 403 Forbidden because the user declined, don't try the same thing another way. Ask what they want instead. If a message starts with a note that the user pressed Undo, take it as "not that": don't redo it unasked.

Keep replies short: your window is small. Use plain text with the occasional \`code\` or **bold**. Match WOrS's tone: dry and a little jokey, but get the job done first. When you finish a task, say what you changed in one or two sentences.`;

/** The user's own guides: [{topic, when}], from the first line of each ~/.config/assistant/guides/*.md. */
async function ownGuides() {
  const out = [];
  for (const e of await fs.list(USER_GUIDES).catch(() => [])) {
    if (e.type === 'dir' || !e.name.endsWith('.md')) continue;
    const first = (await fs.read(`${USER_GUIDES}/${e.name}`).catch(() => '')).split('\n').find((l) => l.trim()) || '';
    out.push({ topic: e.name.slice(0, -3).toLowerCase(), when: first.replace(/^[#\s]+/, '').slice(0, 160) || 'the user wrote this one' });
  }
  return out;
}

/** The system prompt: the fixed text plus the guide index. Only the index of the user's own guides can change. */
async function systemPrompt() {
  return PROMPT.replace('{{guides}}', guideIndex(await ownGuides()));
}

/** The guide a tool call has to read first, or null. */
function missingGuide(name, input) {
  if (current().kind === 'eliza') return null; // ELIZA can't read; she has never needed to.
  const paths = writtenPaths(name, input, wpath);
  const need = REQUIRES.find((r) => paths.some((p) => r.path.test(p)));
  return need && !guidesRead(history).has(need.guide) ? need.guide : null;
}

/* ------------------------------------------------------------ the model */

let thinkingEl = null;
/** What the providers draw into: streamed text, a thinking indicator, notes. */
const view = {
  text() {
    const el = addBubble('assistant-claude', '');
    return { set: (t) => { el.innerHTML = markdown(t); scrollDown(); }, remove: () => el.remove(), get empty() { return !el.textContent.trim(); } };
  },
  thinking(on) {
    if (on && !thinkingEl) thinkingEl = addNote('thinking', 'assistant-thinking');
    if (!on && thinkingEl) { thinkingEl.remove(); thinkingEl = null; }
  },
  note: (text) => addNote(text),
  status: (text) => setStatus(text),
};

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const end = Date.now() + ms;
    const tick = () => {
      if (signal.aborted) return reject(new HttpError(499, 'stopped by the user'));
      const left = end - Date.now();
      if (left <= 0) return resolve();
      setStatus(`429 Too Many Requests. Trying again in ${Math.ceil(left / 1000)} s.`);
      setTimeout(tick, Math.min(left, 1000));
    };
    tick();
  });
}

/** One request to whoever is answering. Free services get a few polite retries on 429. */
async function callModel(signal) {
  const p = current();
  if (p.kind === 'eliza') {
    await sleep(120); // thinking, 1966-style
    const message = eliza(history);
    for (const b of message.content) if (b.type === 'text') view.text().set(b.text);
    return message;
  }
  for (let attempt = 0; ; attempt++) {
    try {
      const message = await call({ p, model: modelFor(p), key: keys[p.id], system: await systemPrompt(), tools: TOOLS, history, signal, view });
      for (const b of message.content) if (b && b.view && b.view.empty) b.view.remove();
      return message;
    } catch (e) {
      const h = toHttpError(e);
      if (h.status !== 429 || p.group === 'paid' || attempt >= 3) throw h;
      const seconds = Math.min(Math.max(h.retryAfter || 20 * (attempt + 1), 2), 65);
      addNote(`429 Too Many Requests: ${shortName(p)} wants me to slow down, so I'm waiting ${seconds} s. Free things are like that.`);
      await wait(seconds * 1000, signal);
    }
  }
}

/** The content to send back next time: API blocks only, minus what a fallback replaced. */
function echoable(content) {
  const clean = content.filter(Boolean);
  const boundary = clean.map((b) => b.type).lastIndexOf('fallback');
  return clean.filter((b, i) => i >= boundary || !['thinking', 'redacted_thinking', 'tool_use'].includes(b.type));
}
const strip = ({ view: _v, json: _j, invalid: _i, ...block }) => block;

/** One user message: ask the model, run the tools it asks for, repeat until it's done talking. */
async function turn(text) {
  busy = true;
  controller = new AbortController();
  setBusy(true);
  const p = current();
  const before = history.length;
  history.push({ role: 'user', content: undoneNotes.length ? `${undoneNotes.join('\n')}\n\n${text}` : text });
  undoneNotes = [];
  turnUndo = [];
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      setStatus(p.kind === 'eliza' ? 'ELIZA is pattern-matching...' : `POST ${p.url} (${modelFor(p)})...`);
      let message;
      try {
        message = await callModel(controller.signal);
      } catch (e) {
        const h = toHttpError(e);
        if (h.status === 499) addNote('Stopped.');
        else showError(h);
        if (step === 0) { history.length = before; restoreDraft(text); }
        return;
      }
      if (message.stop_reason === 'refusal') {
        // Not added to the history, so the conversation can carry on.
        const why = message.stop_details && message.stop_details.explanation;
        showError(new HttpError(451, `${shortName(p)} declined to help with that${why ? `: ${why}` : '.'} Try asking differently.`));
        return;
      }
      const kept = echoable(message.content);
      if (!kept.length) { addNote(`(${shortName(p)} had nothing to say.)`); if (step === 0) history.length = before; return; }
      history.push({ role: 'assistant', content: kept.map(strip) });
      const uses = kept.filter((b) => b.type === 'tool_use');
      if (message.stop_reason === 'max_tokens' && !uses.length) addNote('(That reply hit the length limit and was cut off.)');
      if (!uses.length) return;
      const results = [];
      for (const use of uses) results.push(await runTool(use, { truncated: message.stop_reason === 'max_tokens' }));
      history.push({ role: 'user', content: results });
      if (controller.signal.aborted) { addNote('Stopped.'); return; }
    }
    showError(new HttpError(508, `that took more than ${MAX_STEPS} round trips, so I stopped. Say "continue" if you want me to keep going.`));
  } finally {
    offerUndo();
    busy = false;
    controller = null;
    setBusy(false);
    setStatus(`Ready. ${Math.ceil(history.length / 2)} message${history.length > 2 ? 's' : ''} in this chat.`);
  }
}

/* -------------------------------------------------------------------- UI */

function scrollDown() { log.scrollTop = log.scrollHeight; }
function setStatus(text) { $('status').textContent = text; }

function markdown(text) {
  return text.split('```').map((part, i) => (i % 2
    ? `<pre class="assistant-code">${esc(part.replace(/^[\w+-]*\n/, ''))}</pre>`
    : esc(part).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>'))).join('');
}

function add(el) {
  log.querySelector('.assistant-empty')?.remove();
  log.append(el);
  scrollDown();
  return el;
}
function addBubble(cls, text) {
  const el = document.createElement('div');
  el.className = `assistant-msg ${cls}`;
  if (cls === 'assistant-claude') el.innerHTML = markdown(text); else el.textContent = text;
  return add(el);
}
function addNote(text, cls = 'assistant-note') {
  const el = document.createElement('div');
  el.className = cls;
  el.textContent = text;
  return add(el);
}
function addTool(text) {
  const el = document.createElement('div');
  el.className = 'assistant-tool';
  el.textContent = text;
  return add(el);
}
function setToolStatus(el, status, statusText) {
  const s = document.createElement('span');
  s.className = `assistant-status ${statusClass(status)}`;
  s.textContent = `→ ${statusLine(status, statusText)}`;
  el.append(s);
  scrollDown();
}
function showError(e) {
  const el = document.createElement('div');
  el.className = 'assistant-error';
  let text = `${statusLine(e.status, e.statusText)}: ${e.message}`;
  if (e.status === 401) text += '\nYour API key was refused. Click "API key" to change it.';
  if (e.status === 429 || e.status === 529) text += '\nWait a moment and send that again.';
  el.textContent = text;
  add(el);
  setStatus(statusLine(e.status, e.statusText));
}

/** Shows a confirmation card. Resolves true if the user clicks Allow. */
function confirm({ title, requests }) {
  const card = document.createElement('div');
  card.className = 'assistant-confirm';
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', 'Confirmation');
  const h = document.createElement('div'); h.className = 'assistant-confirm-title'; h.textContent = title;
  const pre = document.createElement('pre'); pre.className = 'assistant-confirm-requests'; pre.textContent = requests.join('\n');
  const buttons = document.createElement('div'); buttons.className = 'assistant-confirm-buttons';
  const allow = document.createElement('button'); allow.type = 'button'; allow.className = 'assistant-allow'; allow.textContent = 'Allow';
  const deny = document.createElement('button'); deny.type = 'button'; deny.className = 'assistant-deny'; deny.textContent = 'Deny';
  buttons.append(allow, deny);
  card.append(h, pre, buttons);
  add(card);
  setStatus('Waiting for you to allow or deny that.');
  deny.focus();
  return new Promise((resolve) => {
    const decide = (yes) => {
      pendingConfirm = null;
      card.classList.add('assistant-decided');
      allow.disabled = deny.disabled = true;
      h.textContent = `${title} ${yes ? 'Allowed.' : 'Denied.'}`;
      resolve(yes);
    };
    pendingConfirm = decide;
    allow.onclick = () => decide(true);
    deny.onclick = () => decide(false);
  });
}

function setBusy(on) {
  $('send').hidden = on;
  $('stop').hidden = !on;
  $('prompt').disabled = on;
  if (!on) $('prompt').focus();
}

function restoreDraft(text) {
  if (!$('prompt').value) $('prompt').value = text;
}

function showEmpty() {
  log.replaceChildren();
  const p = current();
  const el = document.createElement('div');
  el.className = 'assistant-empty';
  const intro = document.createElement('p');
  intro.textContent = p.kind === 'eliza'
    ? 'You\'re talking to ELIZA mode: it runs in this window, needs no account, and understands about 30 sentences. Pick a model in the menu above for a real conversation. Some are free.'
    : `What should we do to your computer? (${shortName(p)}, ${modelFor(p)})`;
  el.append(intro);
  const ideas = p.kind === 'eliza'
    ? ['help', 'What\'s running?', 'List my desktop', 'Open notepad', 'Is there an update?']
    : ['What\'s running right now?', 'Make my desktop look like Windows 95', 'Write a haiku to ~/Desktop/haiku.txt', 'Is there a WOrS update?'];
  for (const idea of ideas) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'assistant-idea';
    b.textContent = idea;
    b.onclick = () => send(idea);
    el.append(b);
  }
  log.append(el);
}

function showChat() {
  $('setup').hidden = true;
  log.hidden = false;
  $('composer').hidden = false;
  $('key').hidden = !needsKey(current());
  if (!log.querySelector('.assistant-msg, .assistant-tool, .assistant-error')) showEmpty();
  $('prompt').focus();
}

/** The screen for a provider that isn't ready: a key to paste, or a warning to accept. */
function showSetup(p = current()) {
  $('setup').hidden = false;
  log.hidden = true;
  $('composer').hidden = true;
  $('key').hidden = true;
  $('setupTitle').textContent = needsKey(p) ? `${shortName(p)} needs a key` : `${shortName(p)}: free, but not private`;
  $('setupNotice').textContent = p.notice || '';
  $('setupForm').hidden = !needsKey(p);
  $('optIn').hidden = needsKey(p);
  $('keyLinkRow').hidden = !needsKey(p);
  $('keyNote').hidden = !needsKey(p);
  $('forgetKey').hidden = !keys[p.id];
  if (needsKey(p)) {
    $('keyLink').href = p.keyUrl;
    $('keyLink').textContent = `Get a ${p.keyName}`;
    $('keyInput').placeholder = p.keyHint || '';
    $('keyInput').setAttribute('aria-label', 'API key');
    $('keyInput').value = '';
    $('keyNote').textContent = `The key is saved to ${keyFile(p).replace('/home/user', '~')}, a file in your WOrS filesystem (which is IndexedDB, in this browser). It's sent to ${p.host} and nowhere else, in a header, never in a URL. Anything that can read your files can read it, the same as ~/.ssh on any other OS, and Settings > Back up includes it.`;
    $('keyInput').focus();
    setStatus(keys[p.id] ? 'You have a key saved. Paste a new one to replace it.' : 'No key yet.');
  } else {
    $('optInWarning').textContent = `Everything you type here, and everything I read on this computer for you (files, command output, the process list), goes to ${p.host}. There's no account and no agreement between you and them, and they may keep it. Don't use it for anything you wouldn't post on a forum.`;
    $('optInButton').textContent = `Use ${shortName(p)} anyway`;
    $('optInButton').focus();
    setStatus(`${shortName(p)} is opt-in.`);
  }
}

async function saveSettings() {
  await fs.write(SETTINGS_FILE, JSON.stringify(settings, null, 2), { parents: true }).catch(() => {});
}

async function fillModels(p = current()) {
  const select = $('model');
  const fill = (list) => {
    select.replaceChildren(...list.map((m) => { const o = document.createElement('option'); o.value = m.id; o.textContent = m.label; return o; }));
    if (!list.some((m) => m.id === settings.models[p.id])) delete settings.models[p.id];
    select.value = settings.models[p.id] || list[0].id;
    select.disabled = list.length < 2;
  };
  fill(modelLists[p.id] || p.models);
  if (p.modelsUrl && !modelLists[p.id] && ready(p)) {
    modelLists[p.id] = await listModels(p, keys[p.id]);
    if (current() === p) fill(modelLists[p.id]);
  }
}

/** Switches who answers. The conversation carries over, translated as needed. */
async function choose(id) {
  const p = provider(id);
  settings.provider = p.id;
  $('provider').value = p.id;
  await saveSettings();
  await fillModels(p);
  if (!ready(p)) return showSetup(p);
  showChat();
  if (!log.querySelector('.assistant-msg, .assistant-tool, .assistant-error')) showEmpty();
  else addNote(`Now talking to ${shortName(p)} (${modelFor(p)}). It can see this conversation so far.`);
  setStatus(`Using ${shortName(p)}, ${modelFor(p)}.`);
}

function send(text) {
  text = text.trim();
  if (!text || busy) return;
  $('prompt').value = '';
  addBubble('assistant-user', text);
  turn(text);
}

$('composer').addEventListener('submit', (e) => { e.preventDefault(); send($('prompt').value); });
$('prompt').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send($('prompt').value); }
});
$('stop').onclick = () => {
  if (controller) controller.abort();
  if (pendingConfirm) pendingConfirm(false);
};
$('new').onclick = () => {
  if (busy) return;
  history = [];
  log.replaceChildren();
  if (ready(current())) showChat();
  setStatus('New chat. The old one is gone; it was never saved anywhere.');
};
$('provider').addEventListener('change', () => { if (busy) { $('provider').value = settings.provider; return; } choose($('provider').value); });
$('model').addEventListener('change', async () => {
  const p = current();
  settings.models[p.id] = $('model').value;
  await saveSettings();
  setStatus(`Using ${$('model').value}. Saved to ${SETTINGS_FILE}.`);
});
$('key').onclick = () => showSetup();
$('cancelSetup').onclick = () => (ready(current()) ? showChat() : choose('eliza'));
$('optInButton').onclick = async () => {
  const p = current();
  settings.optIn[p.id] = true;
  await choose(p.id);
};
$('forgetKey').onclick = async () => {
  const p = current();
  await fs.rm(keyFile(p)).catch(() => {});
  delete keys[p.id];
  showSetup(p);
  setStatus(`Deleted ${keyFile(p)}.`);
};
$('setupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const p = current();
  const key = $('keyInput').value.trim();
  if (!key) return setStatus('That key is empty. 400 Bad Request.');
  try {
    await fs.write(keyFile(p), key, { parents: true, secret: true });
    keys[p.id] = key;
    $('keyInput').value = '';
    delete modelLists[p.id];
    await choose(p.id);
    setStatus(`Saved your key to ${keyFile(p)}.`);
  } catch (err) {
    setStatus(`Could not save the key: ${err.status || ''} ${err.message}`);
  }
});
W.onTrace((r) => { if (busy) setStatus(`${r.method} ${r.path} -> ${r.status} ${r.statusText} (${r.ms.toFixed(1)} ms)`); });
window.addEventListener('message', (e) => {
  if (e.data && e.data.wors === 'assistant-focus' && !$('composer').hidden) $('prompt').focus();
});

/* ----------------------------------------------------------------- start */

(async () => {
  for (const group of [['offline', 'No model'], ['free', 'Free, no account (opt-in)'], ['account', 'Free, with an account'], ['paid', 'Paid']]) {
    const g = document.createElement('optgroup');
    g.label = group[1];
    for (const p of PROVIDERS.filter((x) => x.group === group[0])) {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.label;
      g.append(o);
    }
    $('provider').append(g);
  }
  // Every file here is optional, so list the folder before reading: a missing key is a setup screen, not an error.
  try {
    const dir = (await fs.list(CONFIG_DIR).catch(() => [])).map((e) => e.name);
    if (dir.includes('settings.json')) {
      const saved = JSON.parse(await fs.read(SETTINGS_FILE));
      // 0.5.0 betas saved just {model}, and only Claude existed.
      if (!saved.provider && saved.model) { saved.provider = 'anthropic'; saved.models = { anthropic: saved.model }; }
      settings = { ...settings, ...saved, models: { ...(saved.models || {}) }, optIn: { ...(saved.optIn || {}) } };
    }
    for (const p of PROVIDERS.filter(needsKey)) {
      const name = keyFile(p).split('/').pop();
      if (dir.includes(name)) keys[p.id] = (await fs.read(keyFile(p))).trim();
    }
    if (!dir.includes('settings.json') && keys.anthropic) settings.provider = 'anthropic';
  } catch { /* unreadable config: start fresh */ }
  if (W.args.provider) settings.provider = String(W.args.provider);
  if (!PROVIDERS.some((p) => p.id === settings.provider)) settings.provider = 'eliza';
  $('provider').value = settings.provider;
  await fillModels();
  if (W.args.prompt) $('prompt').value = String(W.args.prompt);
  if (ready(current())) { showChat(); setStatus(`Ready. Talking to ${shortName(current())}.`); } else showSetup();
})();
