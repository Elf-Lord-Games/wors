/*
 * Assistant: the AI agent built into WOrS.
 *
 * It talks to Claude over HTTPS and to WOrS over HTTP, which is the same
 * thing with fewer letters. Every tool it has is one or more WOrS syscalls,
 * and every tool result starts with the HTTP status line the kernel sent back.
 *
 * The Claude API is called with fetch() straight from the browser (there is
 * no server to hide behind). This app runs inside QuickJS, so it uses the
 * browser's fetch and streams through the bridge rather than an SDK.
 */

import W, { fs, proc, req, norm, esc, TEXT_EXT, SysError } from '../../os/sdk.js';

W.applyTheme('assistant');

const CONFIG_DIR = '/home/user/.config/assistant';
const KEY_FILE = `${CONFIG_DIR}/api-key`;
const SETTINGS_FILE = `${CONFIG_DIR}/settings.json`;
const RUN_DIR = '/home/user/.cache/assistant';
const API_URL = 'https://api.anthropic.com/v1/messages';
const MODELS = [
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (smarter, pricier)' },
];
const MAX_STEPS = 40; // tool round trips per message, before 508 Loop Detected
const MAX_RESULT = 100000; // characters of a file or response handed back to Claude
const COMMAND_TIMEOUT = 90000;

const $ = (id) => document.getElementById(id);
const log = $('log');
/** norm() only expands ~ at the very start of an absolute path, and Claude says "~/Desktop". */
const wpath = (p) => norm(String(p).trim().replace(/^~(?=\/|$)/, '/home/user'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let apiKey = '';
let settings = { model: MODELS[0].id };
let history = []; // the conversation, in Messages API shape
let busy = false;
let controller = null;
let pendingConfirm = null;

/* --------------------------------------------------------------- errors */

const STATUS_TEXT = {
  200: 'OK', 201: 'Created', 204: 'No Content', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden',
  404: 'Not Found', 408: 'Request Timeout', 409: 'Conflict', 413: 'Content Too Large', 422: 'Unprocessable Content',
  429: 'Too Many Requests', 451: 'Unavailable For Legal Reasons', 499: 'Client Closed Request', 500: 'Internal Server Error',
  501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout', 508: 'Loop Detected',
  529: 'Overloaded',
};
const API_ERROR_STATUS = {
  invalid_request_error: 400, authentication_error: 401, permission_error: 403, not_found_error: 404,
  request_too_large: 413, rate_limit_error: 429, api_error: 500, overloaded_error: 529,
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.statusText = STATUS_TEXT[status] || '';
  }
}
const statusLine = (status, statusText) => `${status} ${statusText || STATUS_TEXT[status] || ''}`.trim();
const statusClass = (status) => (status === 418 ? 'status-418' : `status-${Math.floor(status / 100)}xx`);

function toHttpError(e) {
  if (e instanceof HttpError) return e;
  if (e && typeof e.status === 'number') { const h = new HttpError(e.status, e.message); h.statusText = e.statusText || h.statusText; return h; }
  const message = String((e && e.message) || e);
  const m = message.match(/^(\d{3})\b:?\s*(.*)$/s); // the SDK's open() throws "404: /path: no such file"
  if (m) return new HttpError(+m[1], m[2]);
  if (e && e.name === 'AbortError') return new HttpError(499, 'stopped by the user');
  return new HttpError(500, message);
}

/* ----------------------------------------------------------------- tools */

const str = (description) => ({ type: 'string', description });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const PATH = str('Absolute WOrS path. ~ means /home/user.');
const APPS = ['terminal', 'files', 'notepad', 'code', 'browser', 'taskmgr', 'settings', 'photos', 'media', 'store', 'assistant'];

const TOOLS = [
  { name: 'list_directory', description: 'List a directory (GET fs/<path>). Returns one line per entry: type, size, name.', input_schema: object({ path: PATH }) },
  { name: 'read_file', description: 'Read a text file (GET fs/<path>). Large files are cut off at 100,000 characters.', input_schema: object({ path: PATH }) },
  { name: 'write_file', description: 'Create or replace a text file (PUT fs/<path>), creating parent directories. Replacing an existing file asks the user first.', input_schema: object({ path: PATH, content: str('The complete new contents of the file.') }) },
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
];
for (const tool of TOOLS) tool.eager_input_streaming = true;

/** Streamed tool inputs aren't validated by the API, so we do it. Returns an error message or null. */
function validate(tool, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'input must be a JSON object';
  const schema = tool.input_schema;
  for (const key of schema.required) if (input[key] === undefined) return `missing required field "${key}"`;
  for (const [key, value] of Object.entries(input)) {
    const spec = schema.properties[key];
    if (!spec) return `unknown field "${key}"`;
    if (spec.type === 'integer' ? !Number.isInteger(value) : spec.type === 'object' ? (typeof value !== 'object' || value === null || Array.isArray(value)) : typeof value !== spec.type) return `"${key}" must be ${spec.type === 'integer' ? 'an integer' : `a ${spec.type}`}`;
    if (spec.enum && !spec.enum.includes(value)) return `"${key}" must be one of ${spec.enum.join(', ')}`;
  }
  return null;
}

const clip = (text) => (text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}\n[... cut off: ${text.length - MAX_RESULT} more characters]` : text);
const ok = (r, body = '') => ({ status: r.status, statusText: r.statusText, text: body });

// wsh commands that only look at things, so the Assistant may run them without asking.
const SAFE_COMMANDS = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'wc', 'sort', 'find', 'echo', 'ps', 'apps', 'uname', 'date', 'uptime', 'free', 'df', 'dmesg', 'whoami', 'hostname', 'neofetch', 'pwd', 'help', 'history', 'ping']);
function commandIsSafe(command) {
  if (/[>;&`$]/.test(command)) return false;
  return command.split('|').every((stage) => SAFE_COMMANDS.has(stage.trim().split(/\s+/)[0]));
}

const trashName = (p) => p.split('/').pop();

/** What the user is asked before a tool runs, or null if it can just run. */
async function confirmation(name, input) {
  switch (name) {
    case 'write_file': {
      const p = wpath(input.path);
      if (!(await fs.exists(p))) return null;
      return { title: `Replace ${p}?`, requests: [`PUT fs${p}`, `(${input.content.length} characters, replacing what's there now)`] };
    }
    case 'move': {
      const to = wpath(input.to);
      if (!(await fs.exists(to))) return null;
      return { title: `Move ${wpath(input.from)} over ${to}, which already exists?`, requests: [`MOVE fs${wpath(input.from)}`, `Destination: fs${to}`] };
    }
    case 'delete': {
      const p = wpath(input.path);
      return input.permanent
        ? { title: `Permanently delete ${p}?`, requests: [`DELETE fs${p}`, 'Depth: infinity', '(No Trash. It is gone.)'] }
        : { title: `Move ${p} to the Trash?`, requests: [`MOVE fs${p}`, `Destination: fs${W.TRASH}/${trashName(p)}`] };
    }
    case 'kill_process': return { title: `Kill process ${input.pid}?`, requests: [`DELETE sys/proc/${input.pid}?signal=TERM`, ...(input.pid === 1 ? ['(pid 1 is init. The kernel will panic.)'] : [])] };
    case 'run_command': return commandIsSafe(input.command) ? null : { title: 'Run this in Terminal?', requests: [`$ ${input.command}`] };
    case 'syscall': {
      const path = String(input.path).replace(/^\/+/, '');
      const reads = ['GET', 'HEAD'].includes(input.method) || (input.method === 'POST' && path === 'sys/notify');
      if (reads && !input.sudo) return null;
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
    default: return '';
  }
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
  try {
    const ask = await confirmation(block.name, block.input);
    if (ask && !(await confirm(ask))) {
      if (controller.signal.aborted) return result(499, 'The user stopped the Assistant before answering.', true);
      return result(403, 'The user declined. Nothing ran. Ask them what they want instead of trying again.', true);
    }
    if (controller.signal.aborted) return result(499, 'The user stopped the Assistant. Nothing ran.', true);
    const out = await IMPLEMENTATIONS[block.name](block.input, controller.signal);
    return result(out.status, out.text, out.error || out.status >= 400, out.statusText);
  } catch (e) {
    const h = toHttpError(e);
    return result(h.status, h.message, true, h.statusText);
  }
}

/* ------------------------------------------------------------ the prompt */

const SYSTEM_PROMPT = `You are the Assistant, the AI agent built into WOrS, the Web Operating System (the r is in OpeRating). In WOrS everything is a web app, including the OS: the kernel is a service worker, syscalls are HTTP requests, errors are real HTTP status codes, processes are iframes, the scheduler is CSS, and the filesystem is IndexedDB spoken to over WebDAV. You run in a window like any other app, and you operate the computer through tools. Each tool is one or more HTTP syscalls, and each tool result starts with the HTTP status line the kernel answered with (404 Not Found, 403 Forbidden, 409 Conflict, 418 I'm a teapot, ...).

The filesystem:
- /home/user (also ~) is the user's home: Desktop, Documents, Downloads, Pictures, Music, Videos, .Trash. Files on ~/Desktop show up on the desktop.
- /etc/user.css restyles everything (boot screen, windows, taskbar, every app) live when saved. /etc/kernel.css holds kernel settings as CSS custom properties (--wapp-mode, --scheduler-quantum, --auto-update, --browser-search). /etc/motd, /etc/hostname.
- /apps/*.wapp are installed apps (JSON: name, icon, entry). /boot/kernel.js is the kernel's source. Never delete it.
- Writing under /etc or /boot needs sudo: use the syscall tool with sudo: true, or "sudo" in run_command.

Syscalls (paths are relative to WOrS):
GET/HEAD/PUT/DELETE/MKCOL/MOVE/COPY fs/<path>; GET sys/proc, POST sys/proc {name, entry, args}, DELETE sys/proc/<pid>; GET sys/time, sys/uname, sys/meminfo, sys/dmesg, sys/machines; POST sys/notify {title, body} shows a notification; GET sys/update answers 426 Upgrade Required if a newer WOrS exists, POST sys/update (sudo) installs it; POST sys/panic panics the kernel; POST sys/reset (sudo) is a factory reset; GET dev/null, dev/zero, dev/random.

System apps for launch_app: terminal, files, notepad, code, browser, taskmgr, settings, photos, media, store. Notepad and code take {"path"}, files takes {"path"}, browser takes {"url"}. The Terminal shell is wsh: ls cd cat head tail grep wc sort find echo touch mkdir rm mv cp trash zip unzip ps kill open curl wget ping install uninstall store notify sudo uname date uptime free df dmesg neofetch update gh code hack, with pipes, > and >>.

Some tools ask the user before they run: deleting, killing processes, replacing files, moving over files, sudo, syscalls other than GET and HEAD, Terminal commands that change things, and power. You don't need to ask in chat first; the confirmation card does that. If a result is 403 Forbidden because the user declined, don't try the same thing another way. Ask what they want instead.

Keep replies short: your window is small. Use plain text with the occasional \`code\` or **bold**. Match WOrS's tone: dry and a little jokey, but get the job done first. When you finish a task, say what you changed in one or two sentences.`;

/* -------------------------------------------------------------- the API */

/** One streamed Messages API request. Returns the assistant message, rendered as it arrives. */
async function callClaude(signal) {
  const res = await fetch(API_URL, {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: settings.model,
      max_tokens: 32000,
      stream: true,
      cache_control: { type: 'ephemeral' },
      output_config: { effort: 'medium' },
      // If a safety classifier declines, the API retries on another model in the same request.
      fallbacks: 'default',
      system: SYSTEM_PROMPT,
      tools: TOOLS,
      messages: history,
    }),
  });
  if (!res.ok) {
    let message = '';
    try { const j = await res.json(); message = (j && j.error && j.error.message) || ''; } catch { /* not JSON */ }
    const e = new HttpError(res.status, message || 'the Claude API said no');
    if (res.statusText) e.statusText = res.statusText;
    throw e;
  }

  const blocks = [];
  const message = { content: blocks, stop_reason: null };
  let thinking = null;
  const handle = (data) => {
    switch (data.type) {
      case 'message_start':
        message.id = data.message.id; message.model = data.message.model; break;
      case 'content_block_start': {
        const block = { ...data.content_block };
        blocks[data.index] = block;
        if (block.type === 'text') { block.text = block.text || ''; block.el = addBubble('assistant-claude', ''); }
        else if (block.type === 'thinking' || block.type === 'redacted_thinking') { if (!thinking) thinking = addNote('thinking', 'assistant-thinking'); }
        else if (block.type === 'tool_use') { block.json = ''; setStatus(`Claude is writing a ${block.name} call...`); }
        else if (block.type === 'fallback') addNote(`↪ ${block.from && block.from.model} declined, so ${block.to && block.to.model} took over.`);
        break;
      }
      case 'content_block_delta': {
        const block = blocks[data.index], d = data.delta;
        if (!block) break;
        if (d.type === 'text_delta') { block.text += d.text; block.el.innerHTML = markdown(block.text); scrollDown(); }
        else if (d.type === 'thinking_delta') block.thinking = (block.thinking || '') + d.thinking;
        else if (d.type === 'signature_delta') block.signature = (block.signature || '') + d.signature;
        else if (d.type === 'input_json_delta') block.json += d.partial_json;
        break;
      }
      case 'content_block_stop': {
        const block = blocks[data.index];
        if (block && block.type === 'tool_use') {
          try { block.input = block.json.trim() ? JSON.parse(block.json) : {}; } catch { block.invalid = block.json; block.input = {}; }
        }
        break;
      }
      case 'message_delta':
        if (data.delta) { message.stop_reason = data.delta.stop_reason; message.stop_details = data.delta.stop_details || null; }
        break;
      case 'error': {
        const e = (data.error && data.error.type) || 'api_error';
        throw new HttpError(API_ERROR_STATUS[e] || 500, (data.error && data.error.message) || e);
      }
      default: break; // ping, message_stop, and whatever gets invented next
    }
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const event = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const data = event.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
        if (data) handle(JSON.parse(data));
      }
    }
  } finally {
    if (thinking) thinking.remove();
  }
  for (const block of blocks) if (block && block.el && !block.text.trim()) block.el.remove();
  return message;
}

/** The content to send back next time: API blocks only, minus what a fallback replaced. */
function echoable(content) {
  const clean = content.filter(Boolean).map(({ el, json, invalid, ...block }) => block);
  const boundary = clean.map((b) => b.type).lastIndexOf('fallback');
  return clean.filter((b, i) => i >= boundary || !['thinking', 'redacted_thinking', 'tool_use'].includes(b.type));
}

/** One user message: call Claude, run the tools it asks for, repeat until it's done talking. */
async function turn(text) {
  busy = true;
  controller = new AbortController();
  setBusy(true);
  const before = history.length;
  history.push({ role: 'user', content: text });
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      setStatus(`POST ${API_URL} (${settings.model})...`);
      let message;
      try {
        message = await callClaude(controller.signal);
      } catch (e) {
        const h = toHttpError(e);
        if (h.status === 499) { addNote('Stopped.'); }
        else showError(h);
        if (step === 0) { history.length = before; restoreDraft(text); }
        return;
      }
      if (message.stop_reason === 'refusal') {
        // Not added to the history, so the conversation can carry on.
        const why = message.stop_details && message.stop_details.explanation;
        showError(new HttpError(451, `Claude declined to help with that${why ? `: ${why}` : '.'} Try asking differently.`));
        return;
      }
      const content = echoable(message.content);
      if (!content.length) { addNote('(Claude had nothing to say.)'); if (step === 0) history.length = before; return; }
      history.push({ role: 'assistant', content });
      const uses = content.filter((b) => b.type === 'tool_use');
      if (message.stop_reason === 'max_tokens' && !uses.length) addNote('(That reply hit the length limit and was cut off.)');
      if (!uses.length) return;
      const results = [];
      for (const use of uses) results.push(await runTool(use, { truncated: message.stop_reason === 'max_tokens' }));
      history.push({ role: 'user', content: results });
      if (controller.signal.aborted) { addNote('Stopped.'); return; }
    }
    showError(new HttpError(508, `that took more than ${MAX_STEPS} round trips, so I stopped. Say "continue" if you want me to keep going.`));
  } finally {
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
  const el = document.createElement('div');
  el.className = 'assistant-empty';
  el.innerHTML = '<p>What should we do to your computer?</p>';
  for (const idea of ['What\'s running right now?', 'Make my desktop look like Windows 95', 'Write a haiku to ~/Desktop/haiku.txt', 'Is there a WOrS update?']) {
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
  if (!log.children.length) showEmpty();
  $('prompt').focus();
}

function showSetup() {
  $('setup').hidden = false;
  log.hidden = true;
  $('composer').hidden = true;
  $('setupExtra').hidden = !apiKey;
  $('keyInput').value = '';
  $('keyInput').focus();
  setStatus(apiKey ? 'You have a key saved. Paste a new one to replace it.' : 'No API key yet.');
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
  showEmpty();
  setStatus('New chat. The old one is gone; it was never saved anywhere.');
};
$('key').onclick = () => showSetup();
$('cancelSetup').onclick = () => showChat();
$('forgetKey').onclick = async () => {
  await fs.rm(KEY_FILE).catch(() => {});
  apiKey = '';
  showSetup();
  setStatus(`Deleted ${KEY_FILE}.`);
};
$('setupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const key = $('keyInput').value.trim();
  if (!key) return setStatus('That key is empty. 400 Bad Request.');
  try {
    await fs.write(KEY_FILE, key, { parents: true });
    apiKey = key;
    $('keyInput').value = '';
    setStatus(`Saved your key to ${KEY_FILE}.${key.startsWith('sk-ant-') ? '' : ' (It doesn\'t start with sk-ant-, but you know best.)'}`);
    showChat();
  } catch (err) {
    setStatus(`Could not save the key: ${err.status || ''} ${err.message}`);
  }
});
$('model').addEventListener('change', async () => {
  settings.model = $('model').value;
  await fs.write(SETTINGS_FILE, JSON.stringify(settings, null, 2), { parents: true }).catch(() => {});
  setStatus(`Using ${settings.model}. Saved to ${SETTINGS_FILE}.`);
});
W.onTrace((r) => { if (busy) setStatus(`${r.method} ${r.path} -> ${r.status} ${r.statusText} (${r.ms.toFixed(1)} ms)`); });
window.addEventListener('message', (e) => {
  if (e.data && e.data.wors === 'assistant-focus' && !$('prompt').hidden) $('prompt').focus();
});

/* ----------------------------------------------------------------- start */

(async () => {
  for (const m of MODELS) {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.label;
    $('model').append(o);
  }
  // Both files are optional, so look before reading: a missing key is a setup screen, not an error.
  try {
    const dir = await fs.list(CONFIG_DIR).catch(() => []);
    if (dir.some((e) => e.name === 'settings.json')) settings = { ...settings, ...JSON.parse(await fs.read(SETTINGS_FILE)) };
    if (dir.some((e) => e.name === 'api-key')) apiKey = (await fs.read(KEY_FILE)).trim();
  } catch { /* unreadable config: start fresh */ }
  if (!MODELS.some((m) => m.id === settings.model)) settings.model = MODELS[0].id;
  $('model').value = settings.model;
  if (W.args.prompt) $('prompt').value = String(W.args.prompt);
  if (apiKey) { showChat(); setStatus(`Ready. Talking to ${settings.model}.`); } else showSetup();
})();
