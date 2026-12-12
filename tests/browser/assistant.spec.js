import { test, expect } from '@playwright/test';

// The Claude API is faked here, the same way update.spec.js fakes GitHub:
// routes on the context also see requests that pass through the kernel's
// service worker. Nothing leaves the machine and no key is real.
const KEY = 'sk-ant-test-not-a-real-key';
const API = 'https://api.anthropic.com/v1/messages';
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
};

function sse(events) {
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

/** A streamed reply: optional thinking, optional text, optional tool call. */
function reply({ text, tool, thinking = false }) {
  const events = [{ type: 'message_start', message: { id: 'msg_fake', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } }];
  let index = 0;
  if (thinking) {
    events.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
    events.push({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: '' } });
    events.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig-fake' } });
    events.push({ type: 'content_block_stop', index: index++ });
  }
  if (text) {
    events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
    // Split the text so the UI has to stitch deltas together.
    for (const piece of text.match(/.{1,7}/gs)) events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: piece } });
    events.push({ type: 'content_block_stop', index: index++ });
  }
  if (tool) {
    events.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: tool.id, name: tool.name, input: {} } });
    const json = JSON.stringify(tool.input);
    for (const piece of json.match(/.{1,11}/gs)) events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: piece } });
    events.push({ type: 'content_block_stop', index: index++ });
  }
  events.push({ type: 'ping' });
  events.push({ type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 42 } });
  events.push({ type: 'message_stop' });
  return sse(events);
}

/** Fakes the Messages API. `script(body)` decides each reply. Returns the request bodies it saw. */
async function fakeClaude(context, script) {
  const requests = [];
  await context.route(API, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const headers = request.headers();
    const body = request.postDataJSON();
    requests.push({ headers, body });
    if (headers['x-api-key'] !== KEY) {
      return route.fulfill({ status: 401, headers: CORS, contentType: 'application/json', body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) });
    }
    return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: script(body) });
  });
  return requests;
}

const lastUser = (body) => body.messages[body.messages.length - 1];
const toolResults = (body) => (Array.isArray(lastUser(body).content) ? lastUser(body).content.filter((b) => b.type === 'tool_result') : []);
const userText = (body) => (typeof lastUser(body).content === 'string' ? lastUser(body).content : '');

async function bootToDesktop(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
}

const readFile = (page, path) => page.evaluate(async (path) => {
  const r = await fetch('fs' + path, { cache: 'no-store' });
  return r.ok ? r.text() : `${r.status}`;
}, path);

test('the Assistant sets up, chats, writes files, and asks before deleting', async ({ page, context }) => {
  test.setTimeout(120000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /WOrS application failed|QuickJS job:|WOrS runtime failed/.test(message.text())) errors.push(message.text());
  });
  const requests = await fakeClaude(context, (body) => {
    const results = toolResults(body);
    if (results.length) return reply({ text: `Done. The kernel said ${results[0].content.split('\n')[0]}.` });
    const text = userText(body);
    if (/delete/.test(text)) return reply({ tool: { id: `toolu_delete_${requests.length}`, name: 'delete', input: { path: '/home/user/Desktop/haiku.txt' } } });
    if (/haiku/.test(text)) {
      return reply({ thinking: true, text: 'Writing it now.', tool: { id: 'toolu_write', name: 'write_file', input: { path: '~/Desktop/haiku.txt', content: 'Status two-oh-one\nthe file now exists, created\nby a PUT request\n' } } });
    }
    return reply({ text: 'Hello! I am a **fake** Claude, served by `context.route`.' });
  });

  await bootToDesktop(page);
  // First boot opens the README in Notepad. Let it, so it can't land on top of the Assistant later.
  await expect(page.locator('iframe[src*="apps/notepad/index.html"]')).toHaveCount(1);

  // Alt+A summons it. With no key, it's a setup screen, not an error.
  await page.keyboard.press('Alt+a');
  const assistant = page.frameLocator('iframe[src*="apps/assistant/index.html"]');
  await expect(assistant.locator('body')).toHaveAttribute('data-app', 'assistant');
  await expect(assistant.getByRole('heading', { name: "Hello. I'm the Assistant." })).toBeVisible();
  await expect(assistant.locator('.assistant-error')).toHaveCount(0);
  await expect(assistant.getByRole('textbox', { name: 'Message' })).toBeHidden();
  // It's in the start menu too.
  expect(await page.evaluate(() => window.wors.apps().some((a) => a.name === 'Assistant' && a.entry === 'apps/assistant/index.html'))).toBe(true);

  // Pressing Alt+A again focuses the same window instead of starting another.
  await page.keyboard.press('Alt+a');
  await expect(page.locator('iframe[src*="apps/assistant/index.html"]')).toHaveCount(1);
  await page.keyboard.press('Alt+ArrowUp');

  const keyInput = assistant.getByRole('textbox', { name: 'API key' });
  await keyInput.fill(KEY);
  await keyInput.press('Enter');
  const prompt = assistant.getByRole('textbox', { name: 'Message' });
  await expect(prompt).toBeVisible();
  expect(await readFile(page, '/home/user/.config/assistant/api-key')).toBe(KEY);

  // A chat turn, streamed.
  await prompt.fill('hi');
  await prompt.press('Enter');
  await expect(assistant.locator('.assistant-claude').last()).toContainText('Hello! I am a fake Claude, served by context.route.');
  await expect(assistant.locator('.assistant-claude strong')).toHaveText('fake');
  const first = requests[0];
  expect(first.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
  expect(first.headers['anthropic-version']).toBe('2026-10-21');
  expect(first.body).toMatchObject({ model: 'claude-sonnet-5-5', stream: true, messages: [{ role: 'user', content: 'hi' }] });
  expect(first.body.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['read_file', 'write_file', 'list_processes', 'launch_app', 'run_command', 'syscall', 'delete']));
  // The key goes in a header, never in the URL.
  expect(requests.every((r) => !JSON.stringify(r.body).includes(KEY))).toBe(true);

  // A tool call that writes a file. New files don't need permission.
  await prompt.fill('write a haiku to my desktop');
  await prompt.press('Enter');
  await expect(assistant.locator('.assistant-tool').last()).toContainText('write_file /home/user/Desktop/haiku.txt');
  await expect(assistant.locator('.assistant-claude').last()).toContainText('Done. The kernel said 201 Created.');
  expect(await readFile(page, '/home/user/Desktop/haiku.txt')).toBe('Status two-oh-one\nthe file now exists, created\nby a PUT request\n');
  const afterWrite = requests[requests.length - 1].body;
  // The assistant turn goes back exactly as it came, thinking signature included, followed by the result.
  expect(afterWrite.messages.at(-2)).toEqual({ role: 'assistant', content: [
    { type: 'thinking', thinking: '', signature: 'sig-fake' },
    { type: 'text', text: 'Writing it now.' },
    { type: 'tool_use', id: 'toolu_write', name: 'write_file', input: { path: '~/Desktop/haiku.txt', content: 'Status two-oh-one\nthe file now exists, created\nby a PUT request\n' } },
  ] });
  expect(toolResults(afterWrite)).toEqual([expect.objectContaining({ tool_use_id: 'toolu_write', content: expect.stringMatching(/^201 Created\n/) })]);

  // Deleting asks first. Deny, and nothing happens.
  await prompt.fill('delete the haiku');
  await prompt.press('Enter');
  const card = assistant.getByRole('group', { name: 'Confirmation' }).last();
  await expect(card).toContainText('Move /home/user/Desktop/haiku.txt to the Trash?');
  await expect(card).toContainText('MOVE fs/home/user/Desktop/haiku.txt');
  await card.getByRole('button', { name: 'Deny' }).press('Enter');
  await expect(assistant.locator('.assistant-claude').last()).toContainText('Done. The kernel said 403 Forbidden.');
  const denied = toolResults(requests[requests.length - 1].body)[0];
  expect(denied).toMatchObject({ is_error: true, content: expect.stringMatching(/^403 Forbidden\nThe user declined/) });
  expect(await readFile(page, '/home/user/Desktop/haiku.txt')).toContain('Status two-oh-one');

  // Ask again and allow it: the file goes to the Trash.
  await prompt.fill('delete the haiku, really');
  await prompt.press('Enter');
  const cards = assistant.getByRole('group', { name: 'Confirmation' });
  await expect(cards).toHaveCount(2);
  await cards.nth(1).getByRole('button', { name: 'Allow' }).press('Enter');
  await expect(assistant.locator('.assistant-claude').last()).toContainText('Done. The kernel said 200 OK.');
  expect(await readFile(page, '/home/user/Desktop/haiku.txt')).toBe('404');
  expect(await readFile(page, '/home/user/.Trash/haiku.txt')).toContain('Status two-oh-one');

  expect(errors).toEqual([]);
  await page.screenshot({ path: '.cache/assistant.png' });
});

test('the Assistant runs read-only Terminal commands and reports API errors as status codes', async ({ page, context }) => {
  const requests = await fakeClaude(context, (body) => {
    const results = toolResults(body);
    if (results.length) return reply({ text: `Terminal said: ${results[0].content}` });
    return reply({ tool: { id: 'toolu_cmd', name: 'run_command', input: { command: 'echo hello from wsh | wc -l' } } });
  });
  await bootToDesktop(page);
  await page.evaluate(async (key) => {
    await fetch('fs/home/user/.config/assistant/api-key', { method: 'PUT', headers: { 'X-WOrS-Parents': '1' }, body: key });
    await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: 'Assistant', entry: 'apps/assistant/index.html' }) });
  }, KEY);
  const assistant = page.frameLocator('iframe[src*="apps/assistant/index.html"]');
  const prompt = assistant.getByRole('textbox', { name: 'Message' });
  await prompt.fill('count something');
  await prompt.press('Enter');
  // A read-only command runs without a confirmation card, in a real Terminal window.
  await expect(assistant.locator('.assistant-claude').last()).toContainText('Terminal said: 200 OK', { timeout: 20000 });
  await expect(assistant.locator('.assistant-claude').last()).toContainText('$ echo hello from wsh | wc -l');
  await expect(assistant.getByRole('group', { name: 'Confirmation' })).toHaveCount(0);
  const output = toolResults(requests[requests.length - 1].body)[0].content;
  expect(output.trim().split('\n').pop().trim()).toBe('1');
  await expect(page.frameLocator('iframe[src*="apps/terminal/index.html"]').locator('#term')).toContainText('echo hello from wsh | wc -l');

  // A bad key is a 401 from the API, shown as one.
  // The Terminal it opened is on top now. Alt+A brings the Assistant back.
  await page.keyboard.press('Alt+a');
  await assistant.getByRole('button', { name: 'API key' }).press('Enter');
  await assistant.getByRole('textbox', { name: 'API key' }).fill('sk-ant-wrong');
  await assistant.getByRole('textbox', { name: 'API key' }).press('Enter');
  await expect(prompt).toBeVisible();
  expect(await readFile(page, '/home/user/.config/assistant/api-key')).toBe('sk-ant-wrong');
  await prompt.fill('hello?');
  await prompt.press('Enter');
  await expect(assistant.locator('.assistant-error')).toContainText('401');
  await expect(assistant.locator('.assistant-error')).toContainText('invalid x-api-key');
  // The failed message goes back in the box so it can be sent again.
  await expect(prompt).toHaveValue('hello?');
});
