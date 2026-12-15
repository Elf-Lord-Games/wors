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

  // Alt+A summons it. It starts in ELIZA mode: no key, no setup, no errors.
  await page.keyboard.press('Alt+a');
  const assistant = page.frameLocator('iframe[src*="apps/assistant/index.html"]');
  await expect(assistant.locator('body')).toHaveAttribute('data-app', 'assistant');
  await expect(assistant.getByRole('combobox', { name: 'Provider' })).toHaveValue('eliza');
  await expect(assistant.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await expect(assistant.locator('.assistant-error')).toHaveCount(0);
  // It's in the start menu too.
  expect(await page.evaluate(() => window.wors.apps().some((a) => a.name === 'Assistant' && a.entry === 'apps/assistant/index.html'))).toBe(true);

  // Pressing Alt+A again focuses the same window instead of starting another.
  await page.keyboard.press('Alt+a');
  await expect(page.locator('iframe[src*="apps/assistant/index.html"]')).toHaveCount(1);
  await page.keyboard.press('Alt+ArrowUp');

  // Choosing Claude without a key is a setup screen, not an error.
  await assistant.getByRole('combobox', { name: 'Provider' }).selectOption('anthropic');
  await expect(assistant.getByRole('heading', { name: 'Claude needs a key' })).toBeVisible();
  await expect(assistant.getByRole('link', { name: 'Get a Claude API key' })).toHaveAttribute('href', 'https://console.anthropic.com/settings/keys');
  await expect(assistant.getByRole('textbox', { name: 'Message' })).toBeHidden();
  await expect(assistant.locator('.assistant-error')).toHaveCount(0);

  const keyInput = assistant.getByRole('textbox', { name: 'API key' });
  await keyInput.fill(KEY);
  await keyInput.press('Enter');
  const prompt = assistant.getByRole('textbox', { name: 'Message' });
  await expect(prompt).toBeVisible();
  expect(await readFile(page, '/home/user/.config/assistant/api-key')).toBe(KEY);
  expect(JSON.parse(await readFile(page, '/home/user/.config/assistant/settings.json'))).toMatchObject({ provider: 'anthropic' });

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

test('the Assistant loads guides on demand, and has to read the theming guide before writing user.css', async ({ page, context }) => {
  const PUT_CSS = { method: 'PUT', path: 'fs/etc/user.css', body: ':root { --wors-accent: #22c55e; }\n', sudo: true };
  const requests = await fakeClaude(context, (body) => {
    const result = toolResults(body)[0];
    if (!result) return reply({ tool: { id: 'toolu_css_1', name: 'syscall', input: PUT_CSS } });
    if (result.content.startsWith('428')) return reply({ tool: { id: 'toolu_guide', name: 'read_guide', input: { topic: 'theming' } } });
    if (result.content.includes('# Theming WOrS')) return reply({ tool: { id: 'toolu_css_2', name: 'syscall', input: PUT_CSS } });
    if (result.content.startsWith('404')) return reply({ text: `No luck: ${result.content}` });
    return reply({ tool: { id: 'toolu_mine', name: 'read_guide', input: { topic: 'nope' } } });
  });
  await bootToDesktop(page);
  await page.evaluate(async (key) => {
    const put = (path, body) => fetch(`fs${path}`, { method: 'PUT', headers: { 'X-WOrS-Parents': '1' }, body });
    await put('/home/user/.config/assistant/api-key', key);
    await put('/home/user/.config/assistant/guides/backups.md', '# before backing up the home folder\nZip ~ into ~/Backups.\n');
    await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: 'Assistant', entry: 'apps/assistant/index.html' }) });
  }, KEY);
  const assistant = page.frameLocator('iframe[src*="apps/assistant/index.html"]');
  const prompt = assistant.getByRole('textbox', { name: 'Message' });
  await prompt.fill('make my theme green');
  await prompt.press('Enter');

  // The write is refused before anyone is asked, then the guide loads, then the same write asks and runs.
  const card = assistant.getByRole('group', { name: 'Confirmation' });
  await expect(card).toHaveCount(1, { timeout: 20000 });
  await card.getByRole('button', { name: 'Allow' }).press('Enter');
  await expect(assistant.locator('.assistant-claude').last()).toContainText('No luck: 404', { timeout: 20000 });
  expect(await readFile(page, '/etc/user.css')).toContain('--wors-accent: #22c55e');

  const results = requests.slice(1).map((r) => toolResults(r.body)[0].content);
  expect(results[0]).toMatch(/^428 Precondition Required\nNothing ran\. Call read_guide with topic "theming" first/);
  expect(results[1]).toMatch(/^200 OK\n# Theming WOrS/);
  expect(results[1]).toContain('--wors-surface-2');
  expect(results[2]).toMatch(/^2\d\d /);
  expect(results[3]).toContain('Guides: theming, customizing, syscalls, terminal, backups');

  // The prompt carries only the index, with the user's own guide in it, not the guides themselves.
  const { system, tools } = requests[0].body;
  const text = typeof system === 'string' ? system : system.map((b) => b.text).join('');
  expect(text).toContain('- theming: before changing how WOrS looks');
  expect(text).toContain('- backups: before backing up the home folder (the user\'s own');
  expect(text).not.toContain('--wors-surface-2');
  expect(tools.map((t) => t.name)).toContain('read_guide');
});

const startAssistant = (page) => page.evaluate(() => fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: 'Assistant', entry: 'apps/assistant/index.html' }) }));

test('ELIZA mode works with no network, no account and no model', async ({ page, context }) => {
  test.setTimeout(90000);
  const outside = [];
  context.on('request', (r) => { if (!r.url().startsWith(`http://127.0.0.1:${process.env.WORS_TEST_PORT || 8000}/`) && !/^(data|blob):/.test(r.url())) outside.push(r.url()); });
  await bootToDesktop(page);
  await startAssistant(page);
  const assistant = page.frameLocator('iframe[src*="apps/assistant/index.html"]');
  const prompt = assistant.getByRole('textbox', { name: 'Message' });
  await expect(assistant.getByRole('combobox', { name: 'Provider' })).toHaveValue('eliza');
  const say = async (text) => { await prompt.fill(text); await prompt.press('Enter'); };

  await say('write "eliza was here" to note.txt');
  await expect(assistant.locator('.assistant-tool').last()).toContainText('write_file /home/user/note.txt');
  await expect(assistant.locator('.assistant-claude').last()).toContainText('201 Created');
  expect(await readFile(page, '/home/user/note.txt')).toBe('eliza was here\n');

  await say('read note.txt');
  await expect(assistant.locator('.assistant-claude').last()).toContainText('eliza was here');

  // The same confirmation cards as a real model.
  await say('delete note.txt');
  const card = assistant.getByRole('group', { name: 'Confirmation' });
  await expect(card).toContainText('Move /home/user/note.txt to the Trash?');
  await card.getByRole('button', { name: 'Allow' }).press('Enter');
  await expect(assistant.locator('.assistant-claude')).toHaveCount(3);
  await expect(assistant.locator('.assistant-claude').last()).toContainText('200 OK');
  expect(await readFile(page, '/home/user/.Trash/note.txt')).toBe('eliza was here\n');

  await say('I feel tested');
  await expect(assistant.locator('.assistant-claude').last()).toHaveText('Why do you feel tested?');
  await say('qwertyuiop');
  await expect(assistant.locator('.assistant-claude').last()).toContainText('help');
  await page.keyboard.press('Alt+a');
  await page.keyboard.press('Alt+ArrowUp');
  await page.screenshot({ path: '.cache/assistant-eliza.png' });
  expect(outside).toEqual([]);
});

/** A Chat Completions stream, the way OpenAI-compatible servers send it. */
const chatSSE = (chunks) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
const delta = (d, finish = null) => ({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', choices: [{ index: 0, delta: d, finish_reason: finish }] });

test('free providers: opt in, survive a 429, translate tool calls, and carry the chat over to another provider', async ({ page, context }) => {
  test.setTimeout(120000);
  const POLLINATIONS = 'https://text.pollinations.ai/openai/chat/completions';
  const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/openai/';
  const seen = [];
  let limited = false;
  await context.route(POLLINATIONS, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const body = request.postDataJSON();
    seen.push({ host: 'pollinations', headers: request.headers(), body });
    if (!limited) {
      limited = true;
      return route.fulfill({ status: 429, headers: { ...CORS, 'retry-after': '1', 'access-control-expose-headers': 'retry-after' }, contentType: 'application/json', body: JSON.stringify({ error: 'Queue full for IP' }) });
    }
    const last = body.messages.at(-1);
    if (last.role === 'tool') {
      return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: chatSSE([delta({ role: 'assistant', content: 'Saved. ' }), delta({ content: `The kernel said ${last.content.split('\n')[0]}.` }), delta({}, 'stop')]) });
    }
    const args = JSON.stringify({ path: '~/free.txt', content: 'free as in beer\n' });
    return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: chatSSE([
      delta({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'write_file', arguments: '' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: args.slice(0, 15) } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: args.slice(15) } }] }),
      delta({}, 'tool_calls'),
    ]) });
  });
  await context.route(`${GEMINI}**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    seen.push({ host: 'gemini', url: request.url(), headers: request.headers(), body: request.method() === 'POST' ? request.postDataJSON() : null });
    if (request.url().endsWith('/models')) {
      return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ object: 'list', data: [{ id: 'models/gemini-embedding-001' }, { id: 'models/gemini-9-pro' }, { id: 'models/gemini-9-flash' }] }) });
    }
    // Not streamed, even though stream: true was asked for. Some servers do that.
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'I can see you saved free.txt.' }, finish_reason: 'stop' }] }) });
  });

  await bootToDesktop(page);
  await startAssistant(page);
  const assistant = page.frameLocator('iframe[src*="apps/assistant/index.html"]');
  const prompt = assistant.getByRole('textbox', { name: 'Message' });
  const providerSelect = assistant.getByRole('combobox', { name: 'Provider' });

  // Free hosted models are opt-in, with a warning about where your data goes.
  await providerSelect.selectOption('pollinations');
  await expect(assistant.getByRole('heading', { name: 'Pollinations: free, but not private' })).toBeVisible();
  await expect(assistant.locator('#optInWarning')).toContainText('text.pollinations.ai');
  await expect(prompt).toBeHidden();
  await page.screenshot({ path: '.cache/assistant-optin.png' });
  await assistant.getByRole('button', { name: 'Use Pollinations anyway' }).press('Enter');
  await expect(prompt).toBeVisible();
  expect(JSON.parse(await readFile(page, '/home/user/.config/assistant/settings.json'))).toMatchObject({ provider: 'pollinations', optIn: { pollinations: true } });

  await prompt.fill('save something for free');
  await prompt.press('Enter');
  await expect(assistant.locator('.assistant-note').filter({ hasText: '429 Too Many Requests' })).toBeVisible();
  await expect(assistant.locator('.assistant-tool').last()).toContainText('write_file /home/user/free.txt', { timeout: 20000 });
  await expect(assistant.locator('.assistant-claude').last()).toHaveText('Saved. The kernel said 201 Created.');
  expect(await readFile(page, '/home/user/free.txt')).toBe('free as in beer\n');

  const first = seen[0].body;
  expect(first).toMatchObject({ model: 'openai-fast', stream: true, messages: [{ role: 'system' }, { role: 'user', content: 'save something for free' }] });
  expect(first.tools[0]).toMatchObject({ type: 'function', function: { name: 'list_directory', parameters: { type: 'object' } } });
  expect(JSON.stringify(first.tools)).not.toContain('additionalProperties');
  expect(seen[0].headers.authorization).toBeUndefined();
  const followUp = seen.filter((s) => s.host === 'pollinations').at(-1).body.messages;
  expect(followUp.at(-2)).toEqual({ role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: '~/free.txt', content: 'free as in beer\n' }) } }] });
  expect(followUp.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'call_1', content: expect.stringMatching(/^201 Created\n/) });

  // A provider that needs an account: a key screen with a link, then the models it offers today.
  await providerSelect.selectOption('gemini');
  await expect(assistant.getByRole('heading', { name: 'Google Gemini needs a key' })).toBeVisible();
  await expect(assistant.getByRole('link', { name: 'Get a Gemini API key' })).toHaveAttribute('href', 'https://aistudio.google.com/apikey');
  await assistant.getByRole('textbox', { name: 'API key' }).fill('AIza-fake');
  await assistant.getByRole('textbox', { name: 'API key' }).press('Enter');
  await expect(prompt).toBeVisible();
  expect(await readFile(page, '/home/user/.config/assistant/gemini-key')).toBe('AIza-fake');
  const modelSelect = assistant.getByRole('combobox', { name: 'Model' });
  await expect(modelSelect).toHaveValue('gemini-9-flash');
  await expect(modelSelect.locator('option')).toHaveText(['gemini-9-flash', 'gemini-9-pro']);

  await prompt.fill('what did we just do?');
  await prompt.press('Enter');
  await expect(assistant.locator('.assistant-claude').last()).toHaveText('I can see you saved free.txt.');
  const gemini = seen.filter((s) => s.host === 'gemini' && s.body).at(-1);
  expect(gemini.headers.authorization).toBe('Bearer AIza-fake');
  expect(gemini.body.model).toBe('gemini-9-flash');
  // The whole conversation came along, Pollinations' tool call included.
  expect(gemini.body.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'assistant', 'user']);
  expect(JSON.stringify(gemini.body)).not.toContain('AIza-fake');
});
