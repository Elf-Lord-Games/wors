import { test, expect } from '@playwright/test';

// The Browser app as an everyday browser, in WOrS Lite (a normal browser tab,
// no WOrS Unchained). Every page is a local test page from tests/browser/pages,
// served by the test server: same origin as WOrS, so the Browser can reach
// inside them the way Unchained lets it reach inside every site. One page from
// the second test server (another origin) checks that Lite says why a
// feature can't work there instead of failing quietly.

test.beforeEach(() => test.setTimeout(180000));
test.use({ actionTimeout: 30000 });
test.beforeEach(async ({ page }) => {
  if (process.env.WORS_CPU_THROTTLE) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: +process.env.WORS_CPU_THROTTLE });
});

const PORT = Number(process.env.WORS_TEST_PORT || 8000);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PAGES = `${ORIGIN}/tests/browser/pages`;
const OTHER = `http://127.0.0.1:${PORT + 1}/wors/tests/browser/pages`; // another origin
const CONF = '/fs/home/user/.config/browser';

const appErrors = (page) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /WOrS application failed|QuickJS job:|WOrS runtime failed/.test(m.text())) errors.push(m.text()); });
  return errors;
};

async function signIn(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  // First boot opens the README a moment later; let it, so it doesn't land on top of the Browser.
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
}

/** Opens a Browser window (maximized) and returns its frame. */
async function openBrowser(page, args = {}) {
  const before = page.frames().filter((f) => f.url().includes('apps/browser/')).length;
  await page.evaluate(async (a) => { const m = await import('./os/sdk.js'); await m.run('browser', a); }, args);
  await expect.poll(() => page.frames().filter((f) => f.url().includes('apps/browser/')).length, { timeout: 30000 }).toBeGreaterThan(before);
  const frame = page.frames().filter((f) => f.url().includes('apps/browser/')).pop();
  await expect(frame.locator('.wors-browser-tab').first()).toBeVisible({ timeout: 30000 });
  const win = page.locator('.wors-window[data-app="browser"]').last();
  await win.locator('.wors-title').click();
  await win.locator('.wors-win-max').click();
  return frame;
}

const tabs = (b) => b.locator('.wors-browser-tab');
const activeTab = (b) => b.locator('.wors-browser-tab.active');
const tabTitles = (b) => b.locator('.wors-browser-tab-title').allTextContents();
/** The page frame for a test page, by file name. */
const pageFrame = (page, name) => page.frames().filter((f) => f.url().includes(`/pages/${name}`)).pop();
const readFile = (page, path) => page.evaluate(async (p) => { const r = await fetch(p, { cache: 'no-store' }); return r.ok ? r.text() : `HTTP ${r.status}`; }, path);
const readJson = async (page, path) => { const t = await readFile(page, path); try { return JSON.parse(t); } catch { return t; } };

/** Types an address into the address bar, the way a person does. */
async function visit(page, b, url) {
  await b.locator('#url').click();
  await b.locator('#url').fill(url);
  await b.locator('#url').press('Enter');
}

test('tabs: open, switch, close, reopen, reorder, and links that want new windows', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  const b = await openBrowser(page);
  // A Browser with nothing to open starts on the new-tab page.
  await expect(activeTab(b)).toContainText('New tab');
  await expect(b.locator('.wors-browser-newtab-page')).toBeVisible();

  await visit(page, b, `${PAGES}/a.html`);
  await expect(activeTab(b)).toContainText('Page A', { timeout: 15000 });
  await expect(b.locator('#url')).toHaveValue(`${PAGES}/a.html`);

  // Ctrl+click and middle-click open in background tabs, right after this one.
  await expect.poll(() => !!pageFrame(page, 'a.html')).toBe(true);
  await pageFrame(page, 'a.html').locator('#to-c').click({ modifiers: ['Control'] });
  await expect(tabs(b)).toHaveCount(2);
  await expect(activeTab(b)).toContainText('Page A');
  await pageFrame(page, 'a.html').locator('#to-b').click({ button: 'middle' });
  await expect(tabs(b)).toHaveCount(3);
  await expect.poll(() => tabTitles(b)).toEqual(['Page A', 'Page C', 'Page B']);

  // target=_blank becomes a tab in the Browser, in front, not a real window.
  await pageFrame(page, 'a.html').locator('#blank').click();
  await expect(tabs(b)).toHaveCount(4);
  await expect(activeTab(b)).toContainText('Page B', { timeout: 15000 });

  // Ctrl+Tab and Ctrl+1 switch; Ctrl+W closes; Ctrl+Shift+T brings it back with its history.
  await b.locator('#menu').focus();
  await page.keyboard.press('Control+1');
  await expect(activeTab(b)).toContainText('Page A');
  await page.keyboard.press('Control+Tab');
  await expect(activeTab(b)).toContainText('Page C');
  await page.keyboard.press('Control+w');
  await expect(tabs(b)).toHaveCount(3);
  await expect.poll(() => tabTitles(b)).toEqual(['Page A', 'Page B', 'Page B']);
  await page.keyboard.press('Control+Shift+T');
  await expect(tabs(b)).toHaveCount(4);
  await expect.poll(() => tabTitles(b)).toEqual(['Page A', 'Page C', 'Page B', 'Page B']);
  await expect(activeTab(b)).toContainText('Page C');

  // Ctrl+T opens a new tab with the address bar ready.
  await page.keyboard.press('Control+t');
  await expect(tabs(b)).toHaveCount(5);
  await expect(b.locator('#url')).toBeFocused();
  await page.keyboard.type(`${PAGES}/b.html`);
  await page.keyboard.press('Enter');
  await expect(activeTab(b)).toContainText('Page B', { timeout: 15000 });

  // Drag a tab to a new place.
  await tabs(b).nth(1).dragTo(tabs(b).nth(0), { targetPosition: { x: 5, y: 10 } });
  await expect.poll(() => tabTitles(b)).toEqual(['Page C', 'Page A', 'Page B', 'Page B', 'Page B']);
  // Ctrl+Shift+PageDown moves the active tab right.
  await page.keyboard.press('Control+1');
  await page.keyboard.press('Control+Shift+PageDown');
  await expect.poll(() => tabTitles(b)).toEqual(['Page A', 'Page C', 'Page B', 'Page B', 'Page B']);

  // Back and forward are per tab: follow a link, then go back.
  await page.keyboard.press('Control+1');
  await pageFrame(page, 'a.html').locator('#to-b').click();
  await expect(activeTab(b)).toContainText('Page B', { timeout: 15000 });
  await expect(b.locator('#back')).toBeEnabled();
  await b.locator('#back').click();
  await expect(activeTab(b)).toContainText('Page A', { timeout: 15000 });
  await expect(b.locator('#fwd')).toBeEnabled();

  // The tabs are in session.json, for Ctrl+Shift+T and "reopen the tabs from last time".
  await expect.poll(async () => ((await readJson(page, `${CONF}/session.json`)).tabs || []).length, { timeout: 10000 }).toBe(5);
  expect(errors).toEqual([]);
});

test('address bar: history, suggestions, search engine setting', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  const b = await openBrowser(page, { url: `${PAGES}/a.html` });
  await expect(activeTab(b)).toContainText('Page A', { timeout: 15000 });
  await expect.poll(() => !!pageFrame(page, 'a.html')).toBe(true);
  await pageFrame(page, 'a.html').locator('#to-c').click();
  await expect(activeTab(b)).toContainText('Page C', { timeout: 15000 });

  // History is a file, with every visit.
  await expect.poll(async () => {
    const h = await readJson(page, `${CONF}/history.json`);
    return Array.isArray(h) ? h.map((x) => x.title) : [];
  }, { timeout: 10000 }).toEqual(expect.arrayContaining(['Page A', 'Page C']));
  expect(await readFile(page, `${CONF}/README.md`)).toContain('history.json');

  // The history page lists them and searches them.
  await b.locator('#menu').focus();
  await page.keyboard.press('Control+h');
  await expect(activeTab(b)).toContainText('History');
  const list = b.locator('#hlist');
  await expect(list).toContainText('Page A');
  await expect(list).toContainText('Page C');
  await b.locator('#hq').fill('page c');
  await expect(list).not.toContainText('Page A');
  await expect(list).toContainText('Page C');

  // Suggestions come from history; arrow down and Enter opens one.
  await b.locator('#url').click();
  await b.locator('#url').fill('Page A');
  const suggest = b.locator('#suggest');
  await expect(suggest).toBeVisible();
  await expect(suggest.locator('[data-kind="history"]')).toContainText(['Page A']);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(activeTab(b)).toContainText('Page A', { timeout: 15000 });

  // The search engine is a setting. Point it at a local page and search.
  await page.keyboard.press('Control+t');
  await visit(page, b, 'wors:settings');
  await expect(b.locator('#ssearch')).toBeVisible();
  await b.locator('#ssearch').selectOption('custom');
  await b.locator('#scustom').fill(`${PAGES}/search.html?q=%s`);
  await b.locator('#scustom').press('Tab');
  await expect.poll(async () => (await readJson(page, `${CONF}/settings.json`)).search).toBe('custom');
  await visit(page, b, 'two words');
  await expect(activeTab(b)).toContainText('Local search', { timeout: 15000 });
  await expect.poll(() => pageFrame(page, 'search.html')?.locator('#q').textContent()).toBe('You searched for: two words');
  // The settings page says what this edition can and can't do.
  await visit(page, b, 'wors:settings');
  await expect(b.locator('#scaps')).toContainText('Every site loads');
  await expect(b.locator('#scaps')).toContainText('X-Frame-Options');
  expect(errors).toEqual([]);
});

test('bookmarks: Ctrl+D, the bar, the manager, the file', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  const b = await openBrowser(page, { url: `${PAGES}/a.html` });
  await expect(activeTab(b)).toContainText('Page A', { timeout: 15000 });
  await expect(b.locator('#star')).toHaveText('☆');
  await b.locator('#menu').focus();
  await page.keyboard.press('Control+d');
  await expect(b.locator('#star')).toHaveText('★');
  await expect(b.locator('#bookmarks')).toContainText('Page A');
  await expect.poll(async () => {
    const list = await readJson(page, `${CONF}/bookmarks.json`);
    return Array.isArray(list) && list.some((x) => x.url === `${PAGES}/a.html` && x.title === 'Page A');
  }).toBe(true);

  // The bar opens it; Ctrl+click opens it in a background tab.
  await visit(page, b, `${PAGES}/c.html`);
  await expect(activeTab(b)).toContainText('Page C', { timeout: 15000 });
  await b.locator('#bookmarks button', { hasText: 'Page A' }).click({ modifiers: ['Control'] });
  await expect(tabs(b)).toHaveCount(2);
  await expect(activeTab(b)).toContainText('Page C');
  await b.locator('#bookmarks button', { hasText: 'Page A' }).click();
  await expect(activeTab(b)).toContainText('Page A', { timeout: 15000 });

  // The manager lists it, and removes it.
  await page.keyboard.press('Control+Shift+O');
  await expect(activeTab(b)).toContainText('Bookmarks');
  const row = b.locator('#blist .wors-browser-row', { hasText: 'Page A' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Remove' }).click();
  await expect(b.locator('#bookmarks')).not.toContainText('Page A');
  await expect.poll(async () => (await readJson(page, `${CONF}/bookmarks.json`)).some((x) => x.url === `${PAGES}/a.html`)).toBe(false);

  // Ctrl+Shift+B hides the bar, and remembers it.
  await page.keyboard.press('Control+Shift+B');
  await expect(b.locator('#bookmarks')).toBeHidden();
  await expect.poll(async () => (await readJson(page, `${CONF}/settings.json`)).bookmarksBar).toBe(false);
  expect(errors).toEqual([]);
});

test('downloads land in ~/Downloads, with the downloads page and Files', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  const b = await openBrowser(page, { url: `${PAGES}/a.html` });
  await expect(activeTab(b)).toContainText('Page A', { timeout: 15000 });
  await expect.poll(() => !!pageFrame(page, 'a.html')).toBe(true);
  // A download link in the page saves into the WOrS filesystem, not the real computer's.
  let real = false;
  page.on('download', () => { real = true; });
  await pageFrame(page, 'a.html').locator('#dl').click();
  await expect(b.locator('#status')).toContainText('/home/user/Downloads/notes.txt', { timeout: 15000 });
  expect(await readFile(page, '/fs/home/user/Downloads/notes.txt')).toBe('Notes from the test page.\n');
  expect(real).toBe(false);

  // The same name again gets a number, like every browser.
  await pageFrame(page, 'a.html').locator('#dl').click();
  await expect(b.locator('#status')).toContainText('notes (2).txt', { timeout: 15000 });

  // Ctrl+J shows them.
  await b.locator('#menu').focus();
  await page.keyboard.press('Control+j');
  await expect(activeTab(b)).toContainText('Downloads');
  await expect(b.locator('#dlist .wors-browser-row[data-state="done"]')).toHaveCount(2);
  await expect(b.locator('#dlist')).toContainText('notes (2).txt');
  // Save page (Ctrl+S) works on pages too.
  await page.keyboard.press('Control+1');
  await page.keyboard.press('Control+s');
  await expect(b.locator('#status')).toContainText('/home/user/Downloads/a.html', { timeout: 15000 });
  expect(await readFile(page, '/fs/home/user/Downloads/a.html')).toContain('<title>Page A</title>');
  expect(errors).toEqual([]);
});

test('find in page, zoom per site, print, full screen', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  const b = await openBrowser(page, { url: `${PAGES}/a.html` });
  await expect(activeTab(b)).toContainText('Page A', { timeout: 15000 });
  await expect.poll(() => !!pageFrame(page, 'a.html')).toBe(true);
  const a = pageFrame(page, 'a.html');

  // Ctrl+F from inside the page itself.
  await a.locator('h1').click();
  await page.keyboard.press('Control+f');
  await expect(b.locator('#find')).toBeVisible();
  await expect(b.locator('#findq')).toBeFocused();
  await page.keyboard.type('needle');
  await expect(b.locator('#findcount')).toHaveText('1 of 3');
  await expect.poll(() => a.evaluate(() => getSelection().toString())).toBe('needle');
  await page.keyboard.press('Enter');
  await expect(b.locator('#findcount')).toHaveText('2 of 3');
  await page.keyboard.press('Shift+Enter');
  await expect(b.locator('#findcount')).toHaveText('1 of 3');
  await b.locator('#findq').fill('haystacks');
  await expect(b.locator('#findcount')).toHaveText('0 of 0');
  await page.keyboard.press('Escape');
  await expect(b.locator('#find')).toBeHidden();

  // Zoom sticks to the site.
  await b.locator('#menu').focus();
  await page.keyboard.press('Control+Equal');
  await expect(b.locator('#zoom')).toHaveText('110%');
  await expect.poll(() => a.evaluate(() => document.documentElement.style.zoom)).toBe('1.1');
  await expect.poll(async () => (await readJson(page, `${CONF}/settings.json`)).zoom).toEqual({ '127.0.0.1': 1.1 });
  await visit(page, b, `${PAGES}/b.html`);
  await expect(activeTab(b)).toContainText('Page B', { timeout: 15000 });
  await expect.poll(() => pageFrame(page, 'b.html')?.evaluate(() => document.documentElement.style.zoom)).toBe('1.1');
  await b.locator('#zoom').click();
  await expect(b.locator('#zoom')).toBeHidden();
  await expect.poll(() => pageFrame(page, 'b.html')?.evaluate(() => document.documentElement.style.zoom)).toBe('');

  // Ctrl+P asks the page to print.
  const pb = pageFrame(page, 'b.html');
  await pb.evaluate(() => { window.print = () => { window.printed = true; }; });
  await page.keyboard.press('Control+p');
  await expect.poll(() => pb.evaluate(() => !!window.printed)).toBe(true);

  // F11: the page gets the whole window; Esc gives the chrome back.
  await b.locator('#menu').focus();
  await page.keyboard.press('F11');
  await expect(b.locator('body')).toHaveClass(/wors-browser-full/);
  await expect(b.locator('#url')).toBeHidden();
  await b.locator('body').press('Escape');
  await expect(b.locator('#url')).toBeVisible();
  expect(errors).toEqual([]);
});

test('WOrS Lite says why a feature cannot reach another site', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  const b = await openBrowser(page, { url: `${OTHER}/a.html` });
  await expect(tabs(b)).toHaveCount(1);
  await expect.poll(() => !!pageFrame(page, 'a.html')).toBe(true);
  await expect(activeTab(b)).not.toHaveClass(/loading/, { timeout: 15000 });
  await b.locator('#menu').focus();
  await page.keyboard.press('Control+f');
  await page.keyboard.type('needle');
  await expect(b.locator('#findcount')).toHaveText('n/a');
  await expect(b.locator('#status')).toContainText('WOrS Unchained');
  await page.keyboard.press('Escape');
  await b.locator('#menu').focus();
  await page.keyboard.press('Control+Equal');
  await expect(b.locator('#status')).toContainText('Zoom can\'t reach inside');
  await page.keyboard.press('Control+p');
  await expect(b.locator('#status')).toContainText('can\'t print');
  expect(errors).toEqual([]);
});

test("WOrS Lite says when another site's page has moved on", async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  const b = await openBrowser(page, { url: `${OTHER}/a.html` });
  await expect.poll(() => !!pageFrame(page, 'a.html')).toBe(true);
  await expect(activeTab(b)).not.toHaveClass(/loading/, { timeout: 15000 });
  await expect(b.locator('#status')).not.toContainText('went somewhere else');
  await pageFrame(page, 'a.html').evaluate(() => { location.href = 'b.html'; });
  await expect(b.locator('#status')).toContainText('went somewhere else');
  await expect(b.locator('#url')).toHaveAttribute('title', /last address it knows/);
  await visit(page, b, `${OTHER}/a.html`);
  await expect(b.locator('#url')).toHaveAttribute('title', '');
  await expect(activeTab(b)).not.toHaveClass(/loading/, { timeout: 15000 });
  await expect(b.locator('#status')).not.toContainText('went somewhere else');
  expect(errors).toEqual([]);
});

test('a private window keeps no history and says so', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  const b = await openBrowser(page, { private: true });
  await expect(b.locator('body')).toHaveClass(/wors-browser-private/);
  await expect(b.locator('.wors-browser-private-badge')).toBeVisible();
  await expect(b.locator('.wors-browser-newtab-page')).toContainText('private window');
  await visit(page, b, `${PAGES}/c.html`);
  await expect(activeTab(b)).toContainText('Page C', { timeout: 15000 });
  await page.waitForTimeout(2500); // history is written 1.5 s after a visit
  const h = await readJson(page, `${CONF}/history.json`);
  expect(Array.isArray(h) ? h.filter((x) => x.url.includes('/pages/c.html')) : []).toEqual([]);
  await expect(page.locator('.wors-window[data-app="browser"] .wors-title').last()).toContainText('private');
  expect(errors).toEqual([]);
});

test('opens an HTML file from the WOrS filesystem and shows its path', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  await page.evaluate(async () => {
    const m = await import('./os/sdk.js');
    await m.fs.write('/home/user/Documents/hello.html', '<title>Hello file</title><p>From the disk.</p>', { parents: true });
    await m.open('/home/user/Documents/hello.html');
  });
  await expect.poll(() => page.frames().some((f) => f.url().includes('apps/browser/'))).toBe(true);
  const b = page.frames().find((f) => f.url().includes('apps/browser/'));
  await expect(b.locator('.wors-browser-tab.active')).toContainText('Hello file', { timeout: 30000 });
  await expect(b.locator('#url')).toHaveValue('/home/user/Documents/hello.html');
  expect(errors).toEqual([]);
});
