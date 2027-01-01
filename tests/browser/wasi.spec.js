import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { openTerminal } from './terminal.js';
import { elf, words } from '../fixtures/elf.js';

async function boot(page, url = '/') {
  await page.goto(url);
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible();
  const terminal = await openTerminal(page);
  const input = terminal.getByRole('textbox', { name: 'Command', exact: true });
  const term = terminal.locator('#term');
  const run = async (line) => {
    const before = await term.locator('.term-line').count();
    await input.fill(line); await input.press('Enter');
    await expect(input).toBeVisible({ timeout: 30000 }); // the prompt is back: the command finished
    return () => term.locator('.term-line').evaluateAll((els, n) => els.slice(n + 1).map((e) => e.textContent).join('\n'), before);
  };
  await run('http off');
  return { terminal, input, term, run };
}
const cat = (page, path) => page.evaluate(async (p) => (await fetch('/fs' + p)).text(), path);
const procs = (page) => page.evaluate(async () => (await (await fetch('/sys/proc')).json()).filter((p) => p.architecture === 'wasm32-wasi').length);

test('wasm: hello, pipes, redirects and files through preopens', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { run } = await boot(page);

  let out = await run('wasi-hello one "two words"');
  expect(await out()).toMatch(/^Hello from WASI on WOrS!\nargv\[1\] = one\nargv\[2\] = two words\nHOME=\/home\/user PWD=\/home\/user\ntoday \(UTC\) is \d{4}-\d\d-\d\d\na die says [1-6]$/);

  // The same program as a .wasm file, run three ways.
  await run('cp /bin/wasi-hello hello.wasm');
  for (const line of ['wasm hello.wasm x', './hello.wasm x', 'wasm ./hello.wasm x']) {
    out = await run(line);
    expect(await out()).toContain('argv[1] = x');
  }

  // Pipes into and out of WebAssembly, and redirects.
  out = await run('echo piped in | wasi-hello --stdin | grep stdin:');
  expect(await out()).toBe('stdin: piped in');
  out = await run('wasi-hello a b c | wasi-wc');
  expect(await out()).toMatch(/^\s+7\s+\d+\s+\d+$/);
  await run('wasi-hello redirected > hello.txt');
  expect(await cat(page, '/home/user/hello.txt')).toMatch(/^Hello from WASI on WOrS!\nargv\[1\] = redirected\n/);

  // Files: read through the cwd preopen and home, write a new one.
  await run('mkdir -p src/deep');
  await run('echo some words here > src/deep/in.txt');
  await run('cd src');
  out = await run('wasi-wc deep/in.txt /home/user/hello.txt');
  expect(await out()).toMatch(/^\s+1\s+3\s+16 deep\/in\.txt\n\s+5\s+\d+\s+\d+ \/home\/user\/hello\.txt\n\s+6\s+\d+\s+\d+ total$/);
  out = await run('wasi-cp -u deep/in.txt deep/out.txt');
  expect(await out()).toBe('copied 16 bytes from deep/in.txt to deep/out.txt');
  expect(await cat(page, '/home/user/src/deep/out.txt')).toBe('SOME WORDS HERE\n');
  // Out of the sandbox, a failure, and its exit status.
  await run('echo secret > /tmp/x.txt');
  out = await run('wasi-wc ../../../tmp/x.txt');
  expect(await out()).toBe('wc: ../../../tmp/x.txt: Capabilities insufficient\nwasi-wc: exited with status 1');

  // A real third-party WASI program: QuickJS-ng, writing a file and calling something WOrS doesn't have.
  out = await run('qjs -e "console.log([1, 2, 3].map(x => x * 7))"');
  expect(await out()).toBe('7,14,21');
  await run('echo "import * as std from \'qjs:std\'; import * as os from \'qjs:os\'; std.writeFile(\'q.txt\', \'from qjs\'); os.utimes(\'q.txt\', 0, 0); std.exit(3)" > t.js');
  out = await run('qjs --module t.js');
  expect(await out()).toBe('qjs: exited with status 3\nWASI: unsupported calls: path_filestat_set_times (returned ENOSYS)');
  expect(await cat(page, '/home/user/src/q.txt')).toBe('from qjs');

  // Things that aren't WASI programs say so.
  out = await run('wasm deep/in.txt');
  expect(await out()).toContain('415 Unsupported Media Type');
  expect(await procs(page)).toBe(0);
  expect(errors).toEqual([]);
});

test('wasm: Ctrl+C and Task Manager stop a program in an endless loop', async ({ page }) => {
  const { input, term, run } = await boot(page);
  await input.fill('wasi-spin'); await input.press('Enter');
  await expect(term).toContainText('spinning; press Ctrl+C to stop');
  await expect.poll(() => procs(page)).toBe(1);
  await page.keyboard.press('Control+c');
  await expect(term).toContainText('wasi-spin: ^C (WebAssembly program interrupted)');
  await expect.poll(() => procs(page)).toBe(0);
  // The shell still works, and a killed process (Task Manager's End task) stops too.
  await input.fill('wasi-spin'); await input.press('Enter');
  await expect.poll(() => procs(page)).toBe(1);
  await page.evaluate(async () => {
    const p = (await (await fetch('/sys/proc')).json()).find((x) => x.architecture === 'wasm32-wasi');
    await fetch(`/sys/proc/${p.pid}?signal=KILL`, { method: 'DELETE' });
  });
  await expect(input).toBeVisible();
  await expect.poll(() => procs(page)).toBe(0);
  const out = await run('wasi-hello still here');
  expect(await out()).toContain('argv[2] = here');
});

test('wasm: opening a .wasm file runs it in Terminal', async ({ page }) => {
  const { run } = await boot(page);
  await page.evaluate(async (bytes) => {
    await fetch('/fs/home/user/hello.wasm', { method: 'PUT', body: new Uint8Array(bytes) });
    await fetch('/fs/home/user/noext', { method: 'PUT', body: new Uint8Array(bytes) });
  }, [...await readFile(new URL('../../examples/wasi/hello.wasm', import.meta.url))]);
  for (const file of ['hello.wasm', 'noext']) {
    const terminals = page.locator('iframe[src*="apps/terminal/index.html"]');
    const count = await terminals.count();
    await run(`open ${file}`);
    await expect(terminals).toHaveCount(count + 1);
    await expect(page.frameLocator('iframe[src*="apps/terminal/index.html"]').last().locator('#term')).toContainText('Hello from WASI on WOrS!');
  }
});

test('wasm: works with WOrS hosted at a subpath', async ({ page }) => {
  const { run } = await boot(page, `http://127.0.0.1:${Number(process.env.WORS_TEST_PORT || 8000) + 1}/wors/`);
  await run('echo one two three > words.txt');
  const out = await run('wasi-cp words.txt copy.txt');
  expect(await out()).toBe('copied 14 bytes from words.txt to copy.txt');
  expect(await page.evaluate(async () => (await fetch('/wors/fs/home/user/copy.txt')).text())).toBe('one two three\n');
});

test('bytes go through pipes and programs unchanged', async ({ page }) => {
  const { run } = await boot(page);
  const raw = [137, 80, 255, 0, 254, 195, 10];
  const put = (path, bytes) => page.evaluate(([p, b]) => fetch('/fs' + p, { method: 'PUT', body: new Uint8Array(b) }).then((r) => r.status), [path, bytes]);
  const bytes = (path) => page.evaluate(async (p) => [...new Uint8Array(await (await fetch('/fs' + p)).arrayBuffer())], path);
  await put('/home/user/raw.png', raw);
  // A WASI and an ARM program that copy stdin to stdout.
  await put('/home/user/copy.js', [...Buffer.from("import * as std from 'qjs:std'; let c; while ((c = std.in.getByte()) >= 0) std.out.putByte(c);")]);
  await put('/home/user/armcat', [...elf(words([
    0xe3a00000, 0xe24d1c01, 0xe3a02040, 0xe3a07003, 0xef000000, // read(0, sp - 256, 64)
    0xe1a02000, 0xe3a00001, 0xe3a07004, 0xef000000, // write(1, the same, what it read)
    0xe3a00000, 0xe3a07001, 0xef000000]))]); // exit(0)

  for (const [line, file] of [
    ['cat raw.png | cat > a.png', 'a.png'], ['cat raw.png | sudo cat | cat > b.png', 'b.png'],
    ['cat raw.png | qjs --module copy.js > c.png', 'c.png'], ['cat raw.png | ./armcat > d.png', 'd.png'],
    ['cat raw.png | ./armcat | qjs --module copy.js | cat > e.png', 'e.png'],
  ]) {
    await run(line);
    expect(await bytes(`/home/user/${file}`), line).toEqual(raw);
  }
  // Text still is text, for the commands that want it and on the screen.
  let out = await run('echo héllo | ./armcat | qjs --module copy.js | cat | grep llo');
  expect(await out()).toBe('héllo');
  out = await run('echo héllo | ./armcat');
  expect(await out()).toBe('héllo');
  await run('echo héllo | ./armcat > words');
  expect(await page.evaluate(async () => { const r = await fetch('/fs/home/user/words'); return [r.headers.get('Content-Type'), await r.text()]; })).toEqual([expect.stringMatching(/^text\/plain/), expect.stringMatching(/^héllo\n?$/)]);
});
