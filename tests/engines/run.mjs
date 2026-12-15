// Run the engine probe and the boot test under each candidate engine, headless.
//
//   node tests/engines/run.mjs [engine ...] [--out FILE] [--timeout SECONDS]
//
// Engines: chromium, cog (WPE WebKit), servo, servo-experimental, ladybird.
// The default is all of them; an engine that isn't installed is reported as
// such (tests/engines/install.sh installs them on Debian). Each engine gets a
// fresh profile and its own port, opens /tests/engines/probe.html, and reports
// to the probe server. The boot test ends with a restart: the runner stops the
// engine and starts it again on the same profile.
//
// Results: a JSON file (default .cache/engines/results.json) and a summary on
// stdout. The exit code is 0 whenever the runs themselves happened: an engine
// failing WOrS is a result, not an error.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startProbeServer } from './serve.mjs';

const DIR = process.env.WORS_ENGINES_DIR || '/opt/wors-engines';
const argv = process.argv.slice(2);
const flag = (name, fallback) => { const i = argv.indexOf(name); if (i < 0) return fallback; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const OUT = flag('--out', '.cache/engines/results.json');
const TIMEOUT = Number(flag('--timeout', 300)) * 1000; // per launch
const IDLE = 75000; // no report for this long: the page has stopped
// WORS_ENGINES_SETTLE: ms to wait between the reload read-back and the stop (default 3000).
// How long an engine gets to quit on SIGTERM before everything left is killed.
const STOP_MS = 15000;
const BASE_PORT = Number(process.env.WORS_ENGINES_PORT || 47700); // never 8765 or 18080

function which(names) {
  for (const n of names) {
    if (n.includes('/')) { if (existsSync(n)) return n; continue; }
    try { return execFileSync('sh', ['-c', `command -v ${n}`], { encoding: 'utf8' }).trim(); } catch { /* next */ }
  }
  return null;
}
function findFile(dir, name, depth = 6) {
  if (!existsSync(dir) || depth < 0) return null;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name === name && statSync(p).mode & 0o111) return p;
    if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'vcpkg' && e.name !== 'node_modules') {
      const f = findFile(p, name, depth - 1); if (f) return f;
    }
  }
  return null;
}
function versionOf(bin, args) {
  try { return execFileSync(bin, args, { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] }).split('\n').find((l) => l.trim()).trim(); } catch (e) { return null; }
}
const profileEnv = (p) => ({ HOME: p, XDG_DATA_HOME: `${p}/data`, XDG_CACHE_HOME: `${p}/cache`, XDG_CONFIG_HOME: `${p}/config` });

const SERVO_FLAGS = ['--enable-experimental-web-platform-features', '--pref', 'dom_serviceworker_enabled', '--pref', 'dom_indexeddb_enabled'];
const ENGINES = {
  chromium: {
    find: () => which(['chromium', 'chromium-browser', 'google-chrome']),
    version: (bin) => versionOf(bin, ['--version']),
    args: (url, profile) => ['--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      `--user-data-dir=${profile}/chromium`, '--window-size=1280,800', url],
  },
  cog: {
    find: () => which(['cog']),
    version: (bin) => versionOf(bin, ['--version']),
    args: (url) => ['-P', 'headless', '--webprocess-failure=exit', url],
    // WebKit sandboxes its processes with bubblewrap, which can't create
    // namespaces in an unprivileged container (CI sets this).
    env: () => (process.env.WORS_ENGINES_NO_SANDBOX ? { WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS: '1' } : {}),
  },
  servo: {
    find: () => which([`${DIR}/servo/servo/servoshell`, 'servoshell', 'servo']),
    version: (bin) => versionOf(bin, ['--version']),
    args: (url, profile) => ['-z', `--config-dir=${profile}/servo`, '--window-size=1280x800', url],
  },
  'servo-experimental': {
    find: () => which([`${DIR}/servo/servo/servoshell`, 'servoshell', 'servo']),
    version: (bin) => versionOf(bin, ['--version']) + ' ' + SERVO_FLAGS.join(' '),
    args: (url, profile) => ['-z', `--config-dir=${profile}/servo`, '--window-size=1280x800', ...SERVO_FLAGS, url],
  },
  ladybird: {
    find: () => process.env.LADYBIRD_BIN || findFile(`${DIR}/ladybird/Build/release/bin`, 'ladybird', 1),
    version: () => { try { return 'Ladybird ' + execFileSync('git', ['-c', 'safe.directory=*', '-C', `${DIR}/ladybird`, 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return null; } },
    // Manual headless mode: no window, and the page runs until the runner
    // stops it. A self-contained profile, kept across the restart.
    args: (url, profile) => ['--headless=manual', '--window-width=1280', '--window-height=800',
      `--profile-path=${profile}/ladybird`, ...(process.env.WORS_ENGINES_NO_SANDBOX ? ['--disable-sandbox'] : []), url],
  },
};

const MILESTONES = ['probe-start', 'features', 'boot-start', 'page', 'login', 'oauth', 'desktop', 'terminal', 'wrote', 'reloaded', 'readback', 'await-restart', 'restarted', 'restart-readback', 'done'];
const BOOT_STAGES = [
  ['desktop', 'desktop visible'], ['terminal', 'Terminal open'], ['wrote', 'file written'],
  ['readback', 'read back after reload'], ['restart-readback', 'read back after restart'],
];

/**
 * Processes, threads and resident memory of an engine (Linux /proc). Engines
 * start in a session of their own (spawn's detached), and some (Ladybird)
 * give each helper its own process group, so count the session.
 */
function sample(sid) {
  let processes = 0, threads = 0, rss = 0;
  const names = new Set();
  for (const pid of readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(fields[3]) !== sid) continue; // field 6, session
      processes++;
      threads += Number(fields[17]); // field 20, num_threads
      rss += Number(fields[21]) * 4096; // field 24, rss in pages
      names.add(stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')));
    } catch { /* gone */ }
  }
  return { processes, threads, rssMB: Math.round(rss / 1048576), names: [...names].sort() };
}

let listener = null;
function onReport(r) {
  if (r.step === 'heartbeat' || r.step === 'page-error' || r.step === 'console-error') {
    if (process.env.WORS_ENGINES_VERBOSE) console.log('   ', r.step, JSON.stringify(r.data).slice(0, 300));
  } else console.log(`    ${r.step}${r.phase ? ` (${r.phase})` : ''}${r.step === 'fail' ? ': ' + r.data.error : ''}`);
  if (listener) listener(r);
}

function launch(bin, args, env) {
  const child = spawn(bin, args, { env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const log = [];
  const keep = (d) => { for (const l of d.toString().split('\n')) if (l.trim()) { log.push(l.slice(0, 400)); if (log.length > 60) log.shift(); } };
  child.stdout.on('data', keep); child.stderr.on('data', keep);
  child.exited = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal })));
  child.on('error', (e) => log.push('spawn error: ' + e.message));
  return { child, log };
}
function sessionPids(sid) {
  const pids = [];
  for (const pid of readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      if (Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[3]) === sid) pids.push(Number(pid));
    } catch { /* gone */ }
  }
  return pids;
}
/**
 * Stop an engine the way quitting it would: SIGTERM to the browser process
 * alone, which then shuts its helpers down and saves what it hasn't yet.
 * Signalling every process at once kills Chromium's storage before it
 * flushes, losing localStorage written in the last few seconds (the sign-in,
 * once, in CI). Whatever is still running after that is killed.
 */
async function stop(child) {
  const kill = (sig) => { for (const pid of sessionPids(child.pid)) try { process.kill(pid, sig); } catch { /* gone */ } };
  try { process.kill(child.pid, 'SIGTERM'); } catch { /* gone */ }
  const done = await Promise.race([child.exited, new Promise((r) => setTimeout(() => r(null), STOP_MS))]);
  if (!done) { kill('SIGKILL'); await child.exited; }
  await new Promise((r) => setTimeout(r, 500));
  kill('SIGKILL'); // helpers that outlived the browser process
}

/** Run one launch until one of `until` steps arrives, the page goes quiet, or time runs out. */
function waitForSteps(run, launched, until) {
  return new Promise((resolve) => {
    let idle, finished = false;
    // Once only, and only its own listener: a launch that exits after its
    // run is over must not end the next one.
    const finish = (why) => {
      if (finished) return;
      finished = true;
      clearTimeout(idle); clearTimeout(all);
      if (listener === mine) listener = null;
      resolve(why);
    };
    const poke = () => { clearTimeout(idle); idle = setTimeout(() => finish('idle'), IDLE); };
    const all = setTimeout(() => finish('timeout'), TIMEOUT);
    poke();
    const mine = (r) => {
      run.events.push({ ...r, at: Date.now() - run.started });
      // What the engine takes with the probe page loaded, and with WOrS's
      // desktop and a Terminal up.
      if (r.step === 'features' && !run.resources.probe) run.resources.probe = sample(launched.child.pid);
      if (r.step === 'terminal' && !run.resources.desktop) run.resources.desktop = sample(launched.child.pid);
      poke();
      if (until.includes(r.step)) finish(r.step);
    };
    listener = mine;
    launched.child.exited.then((x) => setTimeout(() => finish(`exited (${x.signal || 'code ' + x.code})`), 1500));
  });
}

async function runEngine(name, index) {
  const spec = ENGINES[name];
  const result = { engine: name, installed: false };
  const bin = spec.find();
  if (!bin) return { ...result, failure: 'not installed (tests/engines/install.sh ' + name.replace('-experimental', '') + ')' };
  result.installed = true;
  result.binary = bin;
  result.version = spec.version(bin);
  const port = BASE_PORT + index;
  const profile = mkdtempSync(path.join(tmpdir(), `wors-${name}-`));
  const server = await startProbeServer({ port, onReport });
  const run = { events: [], started: Date.now(), resources: {} };
  const origin = `http://127.0.0.1:${port}`;
  console.log(`== ${name}: ${result.version || bin}`);
  try {
    let launched = launch(bin, spec.args(`${origin}/tests/engines/probe.html?run=${name}`, profile), { ...profileEnv(profile), ...(spec.env ? spec.env() : {}) });
    let why = await waitForSteps(run, launched, ['await-restart', 'done']);
    result.log = launched.log;
    await stop(launched.child);
    if (why === 'await-restart') {
      // Engines write storage to disk lazily: give them a few seconds, as
      // a person shutting down would, before the kill.
      await new Promise((r) => setTimeout(r, Number(process.env.WORS_ENGINES_SETTLE || 3000)));
      console.log('    (restarting the engine on the same profile)');
      launched = launch(bin, spec.args(`${origin}/`, profile), { ...profileEnv(profile), ...(spec.env ? spec.env() : {}) });
      why = await waitForSteps(run, launched, ['done']);
      result.log = launched.log;
      await stop(launched.child);
    }
    result.end = why;
  } finally {
    server.close();
    rmSync(profile, { recursive: true, force: true });
  }
  const steps = run.events.map((e) => e.step);
  const features = run.events.find((e) => e.step === 'features');
  result.ua = features?.data.ua;
  result.features = features?.data.results || null;
  result.reached = MILESTONES.filter((m) => steps.includes(m));
  result.boot = BOOT_STAGES.filter(([s]) => steps.includes(s)).map(([, label]) => label);
  result.ok = steps.includes('restart-readback');
  result.errors = run.events.filter((e) => e.step === 'page-error' || e.step === 'console-error').map((e) => e.data.message).slice(0, 10);
  const fail = run.events.find((e) => e.step === 'fail');
  const beat = [...run.events].reverse().find((e) => e.step === 'heartbeat');
  if (result.ok) result.failure = null;
  else if (fail) result.failure = fail.data.error.startsWith(fail.data.step) ? fail.data.error : `${fail.data.step}: ${fail.data.error}`;
  else if (!steps.length) result.failure = `no report from the page (${result.end}); probe.js never ran or could not POST`;
  else if (beat) result.failure = `${result.end} while waiting for ${beat.data.waiting}`;
  else result.failure = `${result.end} after "${steps[steps.length - 1]}"`;
  result.screen = fail?.data.screen || beat?.data.screen || null;
  result.resources = run.resources;
  result.events = run.events.filter((e) => e.step !== 'heartbeat')
    .map((e) => ({ at: e.at, step: e.step, phase: e.phase, data: JSON.stringify(e.data || {}).slice(0, 600) }));
  result.seconds = Math.round((Date.now() - run.started) / 100) / 10;
  return result;
}

const names = argv.length ? argv : Object.keys(ENGINES);
for (const n of names) if (!ENGINES[n]) { console.error(`unknown engine ${n}; one of ${Object.keys(ENGINES).join(', ')}`); process.exit(2); }
const results = [];
for (const [i, n] of names.entries()) results.push(await runEngine(n, i));
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), results }, null, 2) + '\n');

console.log('\n| Engine | Version | Required features | Boot test | Failure |\n|---|---|---|---|---|');
for (const r of results) {
  const need = (r.features || []).filter((f) => f.need === 'boot');
  const feat = r.features ? `${need.filter((f) => f.ok).length}/${need.length}` : '-';
  const bad = need.filter((f) => !f.ok).map((f) => f.id);
  console.log(`| ${r.engine} | ${r.version || '-'} | ${feat}${bad.length ? ' (no ' + bad.join(', ') + ')' : ''} | ${r.boot ? r.boot.length + '/' + BOOT_STAGES.length : '-'} | ${r.failure || 'none'} |`);
}
console.log(`\nWrote ${OUT}`);
