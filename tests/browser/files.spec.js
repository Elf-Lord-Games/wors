import { test, expect } from '@playwright/test';

// Files: moving things between folders from the keyboard (cut, copy and paste),
// and never losing a file to a name that is already taken.

const read = (page, path) => page.evaluate(async (p) => { const r = await fetch(p); return r.ok ? r.text() : `HTTP ${r.status}`; }, path);
const put = (page, path, body) => page.evaluate(async ([p, b]) => { await fetch(p, { method: 'PUT', body: b, headers: { 'X-WOrS-Parents': '1' } }); }, [path, body]);

test.beforeEach(() => test.setTimeout(120000));

test('Files cuts, copies and pastes, and never renames or creates over another file', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
  await put(page, 'fs/home/user/Documents/a.txt', 'A');
  await put(page, 'fs/home/user/Documents/b.txt', 'B');
  await page.evaluate(async () => { await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: 'files', title: 'Files', entry: 'apps/files/index.html', args: { path: '/home/user/Documents' } }) }); });
  const files = page.frameLocator('.wors-window[data-app="files"] iframe');
  const item = (name) => files.locator('.item', { has: files.locator('.name', { hasText: new RegExp(`^${name.replace(/\./g, '\\.')}$`) }) });
  await expect(item('a.txt')).toBeVisible({ timeout: 30000 });

  // Renaming a.txt to b.txt used to MOVE it over b.txt, and b.txt was gone.
  await item('a.txt').click();
  await item('a.txt').press('F2');
  await files.locator('.wors-ask-input').fill('b.txt');
  await files.locator('.wors-ask-input').press('Enter');
  await expect(page.locator('.wors-toast', { hasText: 'b.txt already exists here' })).toBeVisible();
  expect(await read(page, 'fs/home/user/Documents/a.txt')).toBe('A');
  expect(await read(page, 'fs/home/user/Documents/b.txt')).toBe('B');

  // New file with a taken name used to PUT an empty file over it.
  await files.getByRole('button', { name: 'New file', exact: true }).click();
  await files.locator('.wors-ask-input').fill('b.txt');
  await files.locator('.wors-ask-input').press('Enter');
  await expect(page.locator('.wors-toast', { hasText: 'b.txt already exists here' }).last()).toBeVisible();
  expect(await read(page, 'fs/home/user/Documents/b.txt')).toBe('B');

  // Copy and paste in the same folder makes "b copy.txt", then "b copy 2.txt".
  await item('b.txt').click();
  await item('b.txt').press('Control+c');
  await page.keyboard.press('Control+v');
  await expect(item('b copy.txt')).toBeVisible();
  await page.keyboard.press('Control+v');
  await expect(item('b copy 2.txt')).toBeVisible();
  expect(await read(page, 'fs/home/user/Documents/b copy 2.txt')).toBe('B');

  // Cut in one folder, paste in another: a move, done from the keyboard.
  await item('a.txt').click();
  await item('a.txt').press('Control+x');
  await files.getByRole('button', { name: 'Up one level' }).click();
  await expect(item('Documents')).toBeVisible();
  await item('Documents').click();
  await page.keyboard.press('Control+v');
  await expect(item('a.txt')).toBeVisible();
  expect(await read(page, 'fs/home/user/a.txt')).toBe('A');
  expect(await read(page, 'fs/home/user/Documents/a.txt')).toBe('HTTP 404');

  // The background menu offers Paste too.
  await item('Documents').dblclick();
  await expect(item('b.txt')).toBeVisible();
  await item('b.txt').click({ button: 'right' });
  await files.getByRole('button', { name: /^📋\s*Copy/ }).click();
  await files.getByRole('button', { name: 'Up one level' }).click();
  await expect(item('Documents')).toBeVisible();
  await files.locator('#content').click({ button: 'right', position: { x: 5, y: 5 } });
  await files.getByRole('button', { name: /Paste b\.txt/ }).click();
  await expect(item('b.txt')).toBeVisible();
  expect(await read(page, 'fs/home/user/b.txt')).toBe('B');
  expect(await read(page, 'fs/home/user/Documents/b.txt')).toBe('B');
});

/** Sign in, and open Files on ~/Documents with these files in it. */
async function openFiles(page, contents) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
  for (const [name, body] of Object.entries(contents)) await put(page, `fs/home/user/Documents/${name}`, body);
  await page.evaluate(async () => { await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: 'files', title: 'Files', entry: 'apps/files/index.html', args: { path: '/home/user/Documents' } }) }); });
  const files = page.frameLocator('.wors-window[data-app="files"] iframe');
  const item = (name) => files.locator('.item', { has: files.getByText(name, { exact: true }) });
  await expect(item(Object.keys(contents)[0].split('/')[0])).toBeVisible({ timeout: 30000 });
  return { files, item };
}

test('restoring from the Trash never replaces a newer file of the same name', async ({ page }) => {
  const { files, item } = await openFiles(page, { 'r.txt': 'old' });
  const D = 'fs/home/user/Documents';
  const trashIt = async () => { await item('r.txt').click(); await item('r.txt').press('Delete'); await expect(item('r.txt')).toHaveCount(0); };

  // Undo, after a new r.txt was written: it used to MOVE the old one over it.
  await trashIt();
  await put(page, `${D}/r.txt`, 'newer');
  await page.locator('.wors-toast', { hasText: 'Moved "r.txt" to the Trash' }).getByRole('button', { name: 'Undo' }).click();
  await expect(item('r (2).txt')).toBeVisible();
  expect(await read(page, `${D}/r.txt`)).toBe('newer');
  expect(await read(page, `${D}/r (2).txt`)).toBe('old');

  // The Restore button, which says where the file went.
  await trashIt();
  await put(page, `${D}/r.txt`, 'newest');
  await files.locator('#places').getByRole('button', { name: /Trash/ }).click();
  await item('r.txt').click();
  await files.getByRole('button', { name: /Restore/ }).click();
  await expect(page.locator('.wors-toast', { hasText: 'Restored to /home/user/Documents/r (3).txt' })).toBeVisible();
  expect(await read(page, `${D}/r.txt`)).toBe('newest');
  expect(await read(page, `${D}/r (3).txt`)).toBe('newer');
});

test('deleting inside a folder in the Trash asks first, because it is for good', async ({ page }) => {
  const { files, item } = await openFiles(page, { 'dir/in.txt': 'in', 'dir/out.txt': 'out' });
  await item('dir').click();
  await item('dir').press('Delete');
  await expect(item('dir')).toHaveCount(0);
  await files.locator('#places').getByRole('button', { name: /Trash/ }).click();
  await item('dir').dblclick();

  // This used to delete it at once, and say it had moved to the Trash.
  await item('in.txt').click();
  await item('in.txt').press('Delete');
  const ask = files.locator('dialog');
  await expect(ask).toContainText('Permanently delete in.txt?');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  expect(await read(page, 'fs/home/user/.Trash/dir/in.txt')).toBe('in');

  await item('in.txt').click({ button: 'right' });
  await files.getByRole('button', { name: /Delete permanently/ }).click();
  await ask.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(item('in.txt')).toHaveCount(0);
  await expect(page.locator('.wors-toast', { hasText: 'Moved "in.txt"' })).toHaveCount(0);
  // The folder still knows where it came from.
  expect(await read(page, 'fs/home/user/.Trash/.trashinfo.json')).toContain('/home/user/Documents/dir');
});

test('uploading a file asks before it replaces one that is there', async ({ page }) => {
  const { files, item } = await openFiles(page, { 'up.txt': 'mine' });
  const D = 'fs/home/user/Documents';
  const upload = (...names) => files.locator('#uploadInput').setInputFiles(names.map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(`uploaded ${name}`) })));
  const ask = files.locator('dialog', { hasText: 'up.txt already exists here' });

  await upload('up.txt', 'new.txt');
  await ask.getByRole('button', { name: 'Skip' }).click();
  await expect(item('new.txt')).toBeVisible();
  expect(await read(page, `${D}/up.txt`)).toBe('mine');

  await upload('up.txt');
  await ask.getByRole('button', { name: 'Replace' }).click();
  await expect.poll(() => read(page, `${D}/up.txt`)).toBe('uploaded up.txt');
});

test('Extract here asks before it replaces files', async ({ page }) => {
  const { files, item } = await openFiles(page, { 'k/n.txt': 'mine' });
  const D = 'fs/home/user/Documents';
  await page.evaluate(async () => {
    const W = await import('./os/sdk.js');
    await W.fs.write('/home/user/Documents/k.zip', await W.zip(['n.txt', 'new.txt'].map((name) => ({ name, blob: new Blob([`zipped ${name}`]) }))));
  });
  const extract = async (choice) => {
    await item('k.zip').click({ button: 'right' });
    await files.getByRole('button', { name: /Extract here/ }).click();
    await files.locator('dialog').getByRole('button', { name: 'Extract' }).click();
    await files.locator('dialog', { hasText: 'already in /home/user/Documents/k: n.txt' }).getByRole('button', { name: choice }).click();
  };
  await extract('Keep mine');
  await expect.poll(() => read(page, `${D}/k/new.txt`)).toBe('zipped new.txt');
  expect(await read(page, `${D}/k/n.txt`)).toBe('mine');
  await page.evaluate(() => fetch('fs/home/user/Documents/k/new.txt', { method: 'DELETE' }));
  await extract('Replace');
  await expect.poll(() => read(page, `${D}/k/n.txt`)).toBe('zipped n.txt');
});

test('renaming by case only works, and never replaces a separate file', async ({ page }) => {
  const { files, item } = await openFiles(page, { 'notes.txt': 'lower', 'Notes.txt': 'upper' });
  const D = 'fs/home/user/Documents';
  const rename = async (from, to) => {
    await item(from).click();
    await item(from).press('F2');
    await files.locator('.wors-ask-input').fill(to);
    await files.locator('.wors-ask-input').press('Enter');
  };
  // Names are case-sensitive here: these are two files, and Notes.txt used to be lost.
  await rename('notes.txt', 'Notes.txt');
  await expect(page.locator('.wors-toast', { hasText: 'Notes.txt already exists here' })).toBeVisible();
  expect(await read(page, `${D}/notes.txt`)).toBe('lower');
  expect(await read(page, `${D}/Notes.txt`)).toBe('upper');
  await rename('notes.txt', 'NOTES.txt');
  await expect(item('NOTES.txt')).toBeVisible();
  expect(await read(page, `${D}/NOTES.txt`)).toBe('lower');
});
