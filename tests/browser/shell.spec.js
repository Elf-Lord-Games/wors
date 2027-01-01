import { test, expect } from '@playwright/test';
import { openTerminal } from './terminal.js';

// wsh, the Terminal's shell: command lists (`;`, `&&`, `||`) and typing ahead
// while a command runs, the way anyone who has used sh types.

const read = (page, path) => page.evaluate(async (p) => { const r = await fetch(p); return r.ok ? r.text() : `HTTP ${r.status}`; }, path);

async function terminal(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  const term = await openTerminal(page);
  const input = term.getByRole('textbox', { name: 'Command', exact: true });
  await expect(input).toBeVisible();
  await input.fill('http off'); await input.press('Enter');
  await expect(term.locator('#term')).toContainText('HTTP tracing is off');
  return { term, input };
}

test.beforeEach(() => test.setTimeout(120000));

test('wsh runs lists: ; runs the next command, && only after success, || only after failure', async ({ page }) => {
  const { term, input } = await terminal(page);
  const out = term.locator('#term');
  // A line of output, not the echoed command line that contains the same words.
  const line = (text) => term.locator('.term-line').filter({ hasText: new RegExp(`^${text}$`) });
  await input.fill('echo one > list.txt; echo two >> list.txt; cat list.txt'); await input.press('Enter');
  await expect(line('two')).toHaveCount(1);
  expect(await read(page, 'fs/home/user/list.txt')).toBe('one\ntwo\n');
  // Not a file called "list.txt;".
  expect(await read(page, 'fs/home/user/list.txt%3B')).toBe('HTTP 404');

  await input.fill('cat no-such-file && echo AND-RAN || echo OR-RAN'); await input.press('Enter');
  await expect(line('OR-RAN')).toHaveCount(1);
  await expect(line('AND-RAN')).toHaveCount(0);
  await input.fill('cat list.txt && echo AND-AFTER-OK || echo OR-AFTER-OK'); await input.press('Enter');
  await expect(line('AND-AFTER-OK')).toHaveCount(1);
  await expect(line('OR-AFTER-OK')).toHaveCount(0);

  // && is an operator, not two file names for mv.
  await input.fill('mv list.txt Documents/ && ls Documents'); await input.press('Enter');
  await expect.poll(() => read(page, 'fs/home/user/Documents/list.txt')).toBe('one\ntwo\n');
  await expect(out).not.toContainText('&&: ');

  await input.fill('; ls'); await input.press('Enter');
  await expect(out).toContainText('wsh: syntax error near ;');
});

test('a command typed while another runs waits its turn', async ({ page }) => {
  const { term, input } = await terminal(page);
  await input.fill('find / | wc -l'); await input.press('Enter');
  // Straight away, while find is still walking the filesystem.
  await page.keyboard.type('echo second');
  await page.keyboard.press('Enter');
  const lines = term.locator('.term-line');
  await expect(lines.filter({ hasText: /^second$/ })).toHaveCount(1);
  const texts = await lines.allTextContents();
  const count = texts.findIndex((t) => /^\d+$/.test(t.trim()));
  const echo = texts.findIndex((t) => t.endsWith('echo second'));
  expect(count).toBeGreaterThan(-1);
  // The second command line shows (and runs) after the first one's output, not in the middle of it.
  expect(echo).toBeGreaterThan(count);
});

test('ps, free and neofetch show no invented memory figures', async ({ page }) => {
  const { term, input } = await terminal(page);
  const out = term.locator('#term');
  await input.fill('ps; free; neofetch'); await input.press('Enter');
  await expect(out).toContainText('Memory: whatever the tab gets');
  await expect(out).toContainText('Swap:');
  await expect(out).toContainText(/PID +PPID STAT +PRI +NAME/);
  await expect(out).toContainText(/Mem: +whatever the tab gets +unknown/);
  await expect(out).not.toContainText(/\d MB +init|MB \(reported\)/);
  expect(await page.evaluate(() => fetch('/sys/meminfo').then((r) => r.json()).then((j) => j.ram))).not.toHaveProperty('reportedMB');
});

const put = (page, path, body) => page.evaluate(async ([p, b]) => { await fetch(p, { method: 'PUT', body: b, headers: { 'X-WOrS-Parents': '1' } }); }, [path, body]);

test('mv and cp take several files, and never put one over another', async ({ page }) => {
  const { term, input } = await terminal(page);
  const out = term.locator('#term');
  const W = 'fs/home/user/w';
  for (const n of ['a', 'b', 'c', 'x/same', 'y/same']) await put(page, `${W}/${n}`, n);
  await put(page, `${W}/d/keep`, 'keep');

  // mv a b d used to MOVE a over b, and b was gone.
  await input.fill('cd w; mv a b d; cp d/a d/b .; echo MOVED'); await input.press('Enter');
  await expect(term.locator('.term-line').filter({ hasText: /^MOVED$/ })).toHaveCount(1);
  for (const n of ['a', 'b']) {
    expect(await read(page, `${W}/d/${n}`)).toBe(n);
    expect(await read(page, `${W}/${n}`)).toBe(n);
  }

  await input.fill('mv a b c'); await input.press('Enter');
  await expect(out).toContainText('mv: 409 Conflict: c: not a folder');
  // A folder that isn't there: both files used to become one file called "new".
  await input.fill('mv a new/; mv b new/'); await input.press('Enter');
  await expect(out.getByText('mv: 409 Conflict: new/: not a folder')).toHaveCount(2);
  await input.fill('mv x/same y/same d'); await input.press('Enter');
  await expect(out).toContainText('mv: 409 Conflict: y/same: /home/user/w/d/same was just made from another file');
  for (const n of ['a', 'b', 'c', 'y/same']) expect(await read(page, `${W}/${n}`)).toBe(n);
  expect(await read(page, `${W}/d/same`)).toBe('x/same');
});

test('mv and cp keep what is in a folder of the same name', async ({ page }) => {
  const { term, input } = await terminal(page);
  const out = term.locator('#term');
  const W = 'fs/home/user/w';
  await put(page, `${W}/p/one`, 'new one');
  await put(page, `${W}/p/sub/three`, 'three');
  await put(page, `${W}/bk/p/one`, 'old one');
  await put(page, `${W}/bk/p/two`, 'two');
  await put(page, `${W}/in/in/deep`, 'deep');
  await put(page, `${W}/in/beside`, 'beside');
  await put(page, `${W}/file`, 'file');
  await put(page, `${W}/bk/file/inside`, 'inside');

  // These used to delete everything in bk/p, in and bk/file first.
  await input.fill('cd w; mv p bk; mv in/in .; mv file bk; mv p file'); await input.press('Enter');
  await expect(out).toContainText('mv: 409 Conflict: /home/user/w/bk/p is already there, and is not empty');
  await expect(out).toContainText('mv: 409 Conflict: /home/user/w/in is already there, and is not empty');
  await expect(out).toContainText('mv: 409 Conflict: /home/user/w/bk/file is already there, and is a folder');
  await expect(out).toContainText('mv: 409 Conflict: /home/user/w/file is already there, and is a file');
  for (const [p, text] of [['p/one', 'new one'], ['bk/p/two', 'two'], ['in/in/deep', 'deep'], ['in/beside', 'beside'], ['file', 'file'], ['bk/file/inside', 'inside']]) expect(await read(page, `${W}/${p}`)).toBe(text);

  // cp merges, as in sh.
  await input.fill('cp -r p bk; echo COPIED'); await input.press('Enter');
  await expect(term.locator('.term-line').filter({ hasText: /^COPIED$/ })).toHaveCount(1);
  expect(await read(page, `${W}/bk/p/one`)).toBe('new one');
  expect(await read(page, `${W}/bk/p/two`)).toBe('two');
  expect(await read(page, `${W}/bk/p/sub/three`)).toBe('three');
});

test('opening a program never runs part of its name as a command', async ({ page }) => {
  await terminal(page);
  // pwd prints /home/user, if it gets to run. A line break used to end the escaping too.
  for (const name of ['x;pwd;y.wasm', 'x&&pwd;y.wasm', 'x\n;pwd;y.wasm']) {
    await put(page, `fs/home/user/${encodeURIComponent(name)}`, 'not a program');
    const before = await page.locator('iframe[src*="apps/terminal/index.html"]').count();
    await page.evaluate(async (p) => { await (await import('./os/sdk.js')).open(p); }, `/home/user/${name}`);
    await expect(page.locator('iframe[src*="apps/terminal/index.html"]')).toHaveCount(before + 1);
    const lines = page.frameLocator('iframe[src*="apps/terminal/index.html"]').last().locator('.term-line');
    await expect(lines.filter({ hasText: 'not a WebAssembly module' })).toHaveCount(1);
    await expect(lines.filter({ hasText: 'not a WebAssembly module' })).toContainText(`/home/user/${name}: not`);
    await expect(lines.filter({ hasText: /^\/home\/user$/ })).toHaveCount(0);
  }
});

test('the kernel refuses to move or copy / or a folder into itself, or over one it is in', async ({ page }) => {
  const { term, input } = await terminal(page);
  const W = 'fs/home/user/w';
  await put(page, `${W}/in/in/deep`, 'deep');
  await put(page, `${W}/in/beside`, 'beside');
  const call = (method, from, to) => page.evaluate(async ([m, f, t]) => (await fetch(f, { method: m, headers: { Destination: new URL(t, location.href).href } })).status, [method, from, to]);
  for (const method of ['MOVE', 'COPY']) {
    expect(await call(method, `${W}/in`, `${W}/in/new`)).toBe(409);
    // This one deleted w/in, and everything beside w/in/in, to make room.
    expect(await call(method, `${W}/in/in`, `${W}/in`)).toBe(409);
    expect(await call(method, 'fs/', `${W}/root`)).toBe(method === 'MOVE' ? 403 : 409);
  }
  // This used to take the whole filesystem with it.
  await input.fill('mv / everything'); await input.press('Enter');
  await expect(term.locator('#term')).toContainText('mv: 403 Forbidden');
  expect(await read(page, `${W}/in/in/deep`)).toBe('deep');
  expect(await read(page, `${W}/in/beside`)).toBe('beside');
  expect(await read(page, 'fs/etc/hostname')).not.toContain('HTTP');
});

test('rm refuses "", . and .., and zip never replaces a file that is not a zip', async ({ page }) => {
  const { term, input } = await terminal(page);
  const out = term.locator('#term');
  const W = 'fs/home/user/w';
  await put(page, `${W}/d/a`, 'A');
  await put(page, `${W}/b`, 'B');

  // All of these used to delete the folder they were typed in, or the one above.
  await input.fill('cd w/d; rm -r ""; rm -r .; rm -rf ./; rm -rf ..; rm -r ../d/.; mv "" ../gone'); await input.press('Enter');
  await expect(out).toContainText("rm: 404 Not Found: '': No such file or directory");
  await expect(out.getByText("rm: 403 Forbidden: refusing to delete '")).toHaveCount(4);
  await expect(out).toContainText("mv: 404 Not Found: '': No such file or directory");
  expect(await read(page, `${W}/d/a`)).toBe('A');
  expect(await read(page, `${W}/b`)).toBe('B');

  // The archive's name left out: b used to become a zip of a.
  await input.fill('cd ..; zip b d/a'); await input.press('Enter');
  await expect(out).toContainText('zip: 409 Conflict: /home/user/w/b is already there, and is not a zip');
  expect(await read(page, `${W}/b`)).toBe('B');
  // A zip can still be made again, and -r is a flag, not the archive's name.
  await input.fill('zip -r o.zip d; zip o.zip d b'); await input.press('Enter');
  await expect(out).toContainText('/home/user/w/o.zip: 2 files');
});

/** Put a zip of `files` (name: text) at `path`; `damage` changes one byte of the first file's data. */
const putZip = (page, path, files, damage = false) => page.evaluate(async ([p, list, hurt]) => {
  const W = await import('./os/sdk.js');
  const bytes = new Uint8Array(await (await W.zip(Object.entries(list).map(([name, text]) => ({ name, blob: new Blob([text]) })))).arrayBuffer());
  if (hurt) bytes[30 + Object.keys(list)[0].length + 1] ^= 1;
  await W.fs.write(p, new Blob([bytes]), { parents: true });
}, [path, files, damage]);

test('unzip stays in its folder, notices damage, and keeps the files that are there', async ({ page }) => {
  const { term, input } = await terminal(page);
  const out = term.locator('#term');
  const W = 'fs/home/user/w';
  await putZip(page, '/home/user/w/up.zip', { 'fine.txt': 'fine', 'x/../../escaped.txt': 'out' });
  await putZip(page, '/home/user/w/root.zip', { '/home/user/escaped.txt': 'out' });
  await putZip(page, '/home/user/w/stored.zip', { 'bad.txt': 'hello' }, true);
  await putZip(page, '/home/user/w/big.zip', { 'stored.bin': Array.from({ length: 70000 }, (_, i) => String.fromCharCode(33 + (i * i * 7919 + (i >> 3)) % 90)).join(''), 'deflated.txt': 'hello '.repeat(50000), 'empty.txt': '' });
  await putZip(page, '/home/user/w/notes.zip', { 'n.txt': 'from the zip', 'new.txt': 'new' });
  await put(page, `${W}/n.txt`, 'mine');

  await input.fill('cd w; unzip up.zip; unzip root.zip; unzip stored.zip; unzip notes.zip'); await input.press('Enter');
  await expect(out).toContainText('unzip: this zip has a file that would land outside its folder: x/../../escaped.txt');
  await expect(out).toContainText('unzip: this zip has a file that would land outside its folder: /home/user/escaped.txt');
  await expect(out).toContainText('unzip: bad.txt is damaged in this zip');
  await expect(out).toContainText('unzip: 409 Conflict: already there: n.txt. unzip -o replaces what is there.');
  for (const p of ['fs/home/user/escaped.txt', `${W}/fine.txt`, `${W}/bad.txt`, `${W}/new.txt`]) expect(await read(page, p)).toBe('HTTP 404');
  expect(await read(page, `${W}/n.txt`)).toBe('mine');

  await input.fill('unzip -o notes.zip; unzip big.zip'); await input.press('Enter');
  await expect(out).toContainText('Extracted 3 files');
  expect(await read(page, `${W}/n.txt`)).toBe('from the zip');
  expect((await read(page, `${W}/stored.bin`)).length).toBe(70000);
  expect(await read(page, `${W}/deflated.txt`)).toBe('hello '.repeat(50000));
  expect(await read(page, `${W}/empty.txt`)).toBe('');
});

test('unzip keeps both of two files that have one name', async ({ page }) => {
  const { term, input } = await terminal(page);
  await page.evaluate(async () => {
    const W = await import('./os/sdk.js');
    const files = [['n.txt', 'one'], ['n.txt', 'two'], ['n (2).txt', 'mine'], ['./n.txt', 'three'], ['d/LICENSE', 'a'], ['d/LICENSE', 'b']];
    await W.fs.write('/home/user/w/twice.zip', await W.zip(files.map(([name, text]) => ({ name, blob: new Blob([text]) }))), { parents: true });
  });
  await input.fill('cd w; unzip twice.zip'); await input.press('Enter');
  await expect(term.locator('#term')).toContainText('Extracted 6 files');
  for (const [name, text] of [['n.txt', 'one'], ['n (2).txt', 'mine'], ['n (3).txt', 'two'], ['n (4).txt', 'three'], ['d/LICENSE', 'a'], ['d/LICENSE (2)', 'b']]) {
    expect(await read(page, `fs/home/user/w/${name}`), name).toBe(text);
  }
});

test('zip keeps empty folders, and refuses two files that would get one name', async ({ page }) => {
  const { term, input } = await terminal(page);
  const out = term.locator('#term');
  const W = 'fs/home/user/w';
  await put(page, `${W}/x/n.txt`, 'X');
  await put(page, `${W}/y/n.txt`, 'Y');
  await input.fill('cd w; zip o.zip x/n.txt y/n.txt'); await input.press('Enter');
  await expect(out).toContainText('zip: 409 Conflict: /home/user/w/x/n.txt and /home/user/w/y/n.txt would both be n.txt in the zip');
  expect(await read(page, `${W}/o.zip`)).toBe('HTTP 404');

  await input.fill('mkdir -p x/empty/er; mkdir bare; zip o.zip x bare x; rm -r x bare; unzip o.zip; find x; find . -name bare'); await input.press('Enter');
  await expect(out).toContainText('/home/user/w/o.zip: 1 files and 2 empty folders');
  await expect(out).toContainText('Extracted 1 files');
  for (const p of ['x/empty/er', 'bare']) await expect(term.locator('.term-line').filter({ hasText: new RegExp(`^/home/user/w/${p}$`) })).toHaveCount(1);
  expect(await read(page, `${W}/x/n.txt`)).toBe('X');

  // Again, over the folders that are there now.
  await input.fill('unzip -o o.zip && echo AGAIN'); await input.press('Enter');
  await expect(term.locator('.term-line').filter({ hasText: /^AGAIN$/ })).toHaveCount(1);
});

test('Tab completes a name so that it stays one word', async ({ page }) => {
  const { term, input } = await terminal(page);
  const W = 'fs/home/user/w';
  for (const n of ['My File.txt', 'File.txt', "R&D; it's.txt", '-draft', 'two words/in side']) await put(page, `${W}/${n.split('/').map(encodeURIComponent).join('/')}`, n);
  await input.fill('cd w'); await input.press('Enter');
  await expect(term.locator('.term-prompt').last()).toContainText('~/w');
  const tab = async (typed, completed) => { await input.fill(typed); await input.press('Tab'); await expect(input).toHaveValue(completed); };
  await tab('cat My\\ F', 'cat My\\ File.txt ');
  await tab('cat "My F', 'cat My\\ File.txt ');
  await tab('cat R', "cat R\\&D\\;\\ it\\'s.txt ");
  await tab('cat tw', 'cat two\\ words/');
  await tab('cat two\\ words/i', 'cat two\\ words/in\\ side ');
  await tab('cat ~/w/Fi', 'cat ~/w/File.txt ');
  await tab('rm -d', 'rm ./-draft ');
  await tab('hostn', 'hostname ');
  // This used to become `rm My File.txt`, which deletes File.txt.
  await tab('rm M', 'rm My\\ File.txt ');
  await input.press('Enter');
  await expect.poll(() => read(page, `${W}/My%20File.txt`)).toBe('HTTP 404');
  expect(await read(page, `${W}/File.txt`)).toBe('File.txt');
});

test('redirects: bytes stay as they are, the last > gets the output, and 2> gets the errors', async ({ page }) => {
  const { term, input } = await terminal(page);
  const out = term.locator('#term');
  const W = 'fs/home/user/w';
  const bytes = (path) => page.evaluate(async (p) => [...new Uint8Array(await (await fetch(p)).arrayBuffer())], path);
  await page.evaluate(() => fetch('fs/home/user/w/raw.png', { method: 'PUT', headers: { 'X-WOrS-Parents': '1' }, body: new Uint8Array([137, 80, 255, 0, 254]) }));
  await put(page, `${W}/2`, 'a file called 2');
  const run = async (line, n) => { await input.fill(`${line}; echo DONE${n}`); await input.press('Enter'); await expect(term.locator('.term-line').filter({ hasText: new RegExp(`^DONE${n}$`) })).toHaveCount(1); };

  await run('cd w; cat raw.png > copy.png; cat raw.png raw.png > both.png; cat raw.png >> copy.png', 1);
  const raw = [137, 80, 255, 0, 254];
  expect(await bytes(`${W}/copy.png`)).toEqual([...raw, ...raw]);
  expect(await bytes(`${W}/both.png`)).toEqual([...raw, ...raw]);

  await run('echo hi > b > c; echo more >> c', 2);
  expect(await read(page, `${W}/b`)).toBe('');
  expect(await read(page, `${W}/c`)).toBe('hi\nmore\n');

  // `2` is not a file to delete here.
  await run('rm nope 2>/dev/null; rm nope 2> err.txt; rm nope2 2>> err.txt; echo quiet > /dev/null', 3);
  expect(await read(page, `${W}/2`)).toBe('a file called 2');
  expect((await read(page, `${W}/err.txt`)).split('\n')).toEqual([
    "rm: 404 Not Found: ENOENT: no such file or directory, '/home/user/w/nope'",
    "rm: 404 Not Found: ENOENT: no such file or directory, '/home/user/w/nope2'", '']);
  await expect(out).not.toContainText('ENOENT');
  await run('echo x 2>&1', 4);
  await expect(out).toContainText('wsh: 2>&1 is not supported');
  expect(await read(page, `${W}/%261`)).toBe('HTTP 404');
});

test('rm deletes what it can, says what it could not, and takes -- before a name with a dash', async ({ page }) => {
  const { term, input } = await terminal(page);
  const out = term.locator('#term');
  const W = 'fs/home/user/w';
  for (const n of ['a', 'b', '-draft', 'full/inside']) await put(page, `${W}/${n}`, n);
  await input.fill('cd w; rm a nope full b || echo FAILED; rm -- -draft; rm -f full'); await input.press('Enter');
  await expect(out).toContainText("rm: 404 Not Found: ENOENT: no such file or directory, '/home/user/w/nope'\nrm: 409 Conflict: ENOTEMPTY");
  await expect(term.locator('.term-line').filter({ hasText: /^FAILED$/ })).toHaveCount(1);
  // rm -f hid this one, and the folder stayed.
  await expect(term.locator('.term-line').filter({ hasText: /^rm: 409 Conflict: ENOTEMPTY/ })).toHaveCount(1);
  for (const n of ['a', 'b', '-draft']) expect(await read(page, `${W}/${n}`)).toBe('HTTP 404');
  expect(await read(page, `${W}/full/inside`)).toBe('full/inside');
});
