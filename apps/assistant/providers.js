/*
 * Where the Assistant's brain lives, if it has one.
 *
 * Every provider takes the same conversation (kept in Messages API shape)
 * and the same tools, and returns a message in that shape, so the tool loop,
 * the confirmation cards and the status codes don't care who is answering.
 *
 *   eliza      runs in this window. No network, no account, no intelligence.
 *   free       hosted models with no account and no key. Opt-in, because your
 *              messages and whatever files the agent reads go to a stranger.
 *   account    free tiers that want you to sign up for a key.
 *   anthropic  Claude. Costs money, works best.
 */

export const STATUS_TEXT = {
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 400: 'Bad Request', 401: 'Unauthorized', 402: 'Payment Required',
  403: 'Forbidden', 404: 'Not Found', 408: 'Request Timeout', 409: 'Conflict', 413: 'Content Too Large', 422: 'Unprocessable Content', 428: 'Precondition Required',
  429: 'Too Many Requests', 451: 'Unavailable For Legal Reasons', 499: 'Client Closed Request', 500: 'Internal Server Error',
  501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout', 508: 'Loop Detected',
  529: 'Overloaded',
};

export class HttpError extends Error {
  constructor(status, message, { statusText, retryAfter } = {}) {
    super(message);
    this.status = status;
    this.statusText = statusText || STATUS_TEXT[status] || '';
    if (retryAfter) this.retryAfter = retryAfter;
  }
}

export const PROVIDERS = [
  {
    id: 'eliza', kind: 'eliza', group: 'offline', label: 'ELIZA (offline, no account)',
    models: [{ id: 'eliza-1966', label: 'ELIZA, 1966 edition' }],
  },
  {
    id: 'pollinations', kind: 'openai', group: 'free', label: 'Pollinations (free, no account)',
    host: 'text.pollinations.ai', url: 'https://text.pollinations.ai/openai/chat/completions', site: 'https://pollinations.ai',
    models: [{ id: 'openai-fast', label: 'openai-fast' }],
    maxResult: 3000, // the anonymous lane caps the whole prompt at about 16,000 characters
    notice: 'Pollinations runs this for free with no account. Limits are unpublished, and long chats hit its size cap.',
  },
  {
    id: 'kilo', kind: 'openai', group: 'free', label: 'Kilo Gateway free models (free, no account)',
    host: 'ai-gateway.kilo.ai', url: 'https://ai-gateway.kilo.ai/api/v1/chat/completions', site: 'https://kilo.ai',
    modelsUrl: 'https://ai-gateway.kilo.ai/api/v1/models',
    modelFilter: (m) => m.id.endsWith(':free') && (!m.supported_parameters || m.supported_parameters.includes('tools')),
    models: [{ id: 'nvidia/nemotron-3.5-lightning:free', label: 'nvidia/nemotron-3.5-lightning:free' }],
    notice: 'Kilo lets anyone use its free models, about 200 requests an hour. Kilo says free models may be routed to providers that log prompts and outputs.',
  },
  {
    id: 'gemini', kind: 'openai', group: 'account', label: 'Google Gemini (free tier, needs a Google account)',
    host: 'generativelanguage.googleapis.com', url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    modelsUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/models',
    modelFilter: (m) => /^gemini/.test(m.id) && !/embed|tts|image|live|audio|native/.test(m.id),
    preferModel: /flash(?!.*lite)/,
    models: [{ id: 'gemini-flash-latest', label: 'gemini-flash-latest' }],
    keyUrl: 'https://aistudio.google.com/apikey', keyName: 'Gemini API key', keyHint: 'AIza...',
    notice: 'Make a free key in Google AI Studio. The free tier has daily limits, and Google may use free-tier prompts to improve its products.',
  },
  {
    id: 'openrouter', kind: 'openai', group: 'account', label: 'OpenRouter free models (free, needs an account)',
    host: 'openrouter.ai', url: 'https://openrouter.ai/api/v1/chat/completions',
    modelsUrl: 'https://openrouter.ai/api/v1/models',
    modelFilter: (m) => m.id === 'openrouter/free' || (m.id.endsWith(':free') && (m.supported_parameters || []).includes('tools')),
    models: [{ id: 'openrouter/free', label: 'openrouter/free' }],
    headers: { 'X-Title': 'WOrS Assistant' },
    keyUrl: 'https://openrouter.ai/settings/keys', keyName: 'OpenRouter API key', keyHint: 'sk-or-...',
    notice: 'Sign up at OpenRouter and make a key. Models ending in :free cost nothing, with daily limits. Some free models log prompts.',
  },
  {
    id: 'anthropic', kind: 'anthropic', group: 'paid', label: 'Claude (Anthropic API key, paid)',
    host: 'api.anthropic.com', url: 'https://api.anthropic.com/v1/messages',
    models: [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }, { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (smarter, pricier)' }],
    keyUrl: 'https://console.anthropic.com/settings/keys', keyName: 'Claude API key', keyHint: 'sk-ant-...',
    notice: 'Make a key in the Claude Console under Settings > API keys. This is the one that actually knows what it is doing.',
  },
];
export const provider = (id) => PROVIDERS.find((p) => p.id === id) || PROVIDERS[0];
export const needsKey = (p) => !!p.keyUrl;

/* --------------------------------------------------------------- shared */

async function errorFrom(res, host) {
  let message = '';
  try {
    const j = await res.json();
    const e = j && (j.error || j);
    message = (typeof e === 'string' ? e : e && (e.message || e.error)) || '';
  } catch { /* not JSON */ }
  const retry = parseFloat(res.headers.get('retry-after') || '');
  return new HttpError(res.status, message || `${host} said no`, { statusText: res.statusText, retryAfter: Number.isFinite(retry) ? retry : undefined });
}

/** Reads server-sent events through the QuickJS bridge, calling onData with each parsed `data:` payload. */
async function readSSE(res, onData) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
    let cut;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const event = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = event.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
      if (data && data !== '[DONE]') onData(JSON.parse(data));
    }
  }
}

/** Tool input as the API sent it, parsed strictly. Small models send {"": {}} for "no arguments". */
function parseArguments(json) {
  if (!json || !json.trim()) return { input: {} };
  try {
    const input = JSON.parse(json);
    if (input && typeof input === 'object' && !Array.isArray(input)) delete input[''];
    return { input };
  } catch { return { input: {}, invalid: json }; }
}

/* ------------------------------------------------------------ anthropic */

const ANTHROPIC_ERRORS = {
  invalid_request_error: 400, authentication_error: 401, permission_error: 403, not_found_error: 404,
  request_too_large: 413, rate_limit_error: 429, api_error: 500, overloaded_error: 529,
};

async function callAnthropic({ p, model, key, system, tools, history, signal, view }) {
  const res = await fetch(p.url, {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model,
      max_tokens: 32000,
      stream: true,
      cache_control: { type: 'ephemeral' },
      output_config: { effort: 'medium' },
      // If a safety classifier declines, the API retries on another model in the same request.
      fallbacks: 'default',
      system,
      tools: tools.map((t) => ({ ...t, eager_input_streaming: true })),
      messages: history,
    }),
  });
  if (!res.ok) throw await errorFrom(res, p.host);

  const blocks = [];
  const message = { content: blocks, stop_reason: null };
  try {
    await readSSE(res, (data) => {
      switch (data.type) {
        case 'content_block_start': {
          const block = { ...data.content_block };
          blocks[data.index] = block;
          if (block.type === 'text') { block.text = block.text || ''; block.view = view.text(); }
          else if (block.type === 'thinking' || block.type === 'redacted_thinking') view.thinking(true);
          else if (block.type === 'tool_use') { block.json = ''; view.status(`Writing a ${block.name} call...`); }
          else if (block.type === 'fallback') view.note(`↪ ${block.from && block.from.model} declined, so ${block.to && block.to.model} took over.`);
          break;
        }
        case 'content_block_delta': {
          const block = blocks[data.index], d = data.delta;
          if (!block) break;
          if (d.type === 'text_delta') { block.text += d.text; block.view.set(block.text); }
          else if (d.type === 'thinking_delta') block.thinking = (block.thinking || '') + d.thinking;
          else if (d.type === 'signature_delta') block.signature = (block.signature || '') + d.signature;
          else if (d.type === 'input_json_delta') block.json += d.partial_json;
          break;
        }
        case 'content_block_stop': {
          const block = blocks[data.index];
          if (block && block.type === 'tool_use') Object.assign(block, parseArguments(block.json));
          break;
        }
        case 'message_delta':
          if (data.delta) { message.stop_reason = data.delta.stop_reason; message.stop_details = data.delta.stop_details || null; }
          break;
        case 'error': {
          const e = (data.error && data.error.type) || 'api_error';
          throw new HttpError(ANTHROPIC_ERRORS[e] || 500, (data.error && data.error.message) || e);
        }
        default: break; // ping, message_start, message_stop, and whatever gets invented next
      }
    });
  } finally { view.thinking(false); }
  return message;
}

/* --------------------------------------------- OpenAI-compatible (most) */

/** The conversation, translated from Messages API shape to Chat Completions shape. */
export function toChatCompletions(system, history) {
  const out = [{ role: 'system', content: system }];
  for (const m of history) {
    if (typeof m.content === 'string') { out.push({ role: m.role, content: m.content }); continue; }
    if (m.role === 'user') {
      const text = [];
      for (const b of m.content) {
        if (b.type === 'tool_result') out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: typeof b.content === 'string' ? b.content : JSON.stringify(b.content) });
        else if (b.type === 'text') text.push(b.text);
      }
      if (text.length) out.push({ role: 'user', content: text.join('\n') });
    } else {
      const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const calls = m.content.filter((b) => b.type === 'tool_use')
        .map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
      if (!text && !calls.length) continue;
      out.push({ role: 'assistant', content: text, ...(calls.length ? { tool_calls: calls } : {}) });
    }
  }
  return out;
}

const chatTool = (t) => {
  const { additionalProperties, ...parameters } = t.input_schema;
  return { type: 'function', function: { name: t.name, description: t.description, parameters } };
};
const FINISH = { stop: 'end_turn', tool_calls: 'tool_use', function_call: 'tool_use', length: 'max_tokens', content_filter: 'refusal' };

async function callChatCompletions({ p, model, key, system, tools, history, signal, view }) {
  const res = await fetch(p.url, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}), ...(p.headers || {}) },
    body: JSON.stringify({ model, stream: true, max_tokens: 8192, messages: toChatCompletions(system, history), tools: tools.map(chatTool) }),
  });
  if (!res.ok) throw await errorFrom(res, p.host);

  let text = null, finish = null;
  const calls = [];
  const take = (choice) => {
    const d = choice.delta || choice.message || {};
    if (d.reasoning || d.reasoning_content) view.thinking(true);
    if (d.content) {
      if (!text) { view.thinking(false); text = { text: '', view: view.text() }; }
      text.text += d.content;
      text.view.set(text.text);
    }
    for (const [i, c] of (d.tool_calls || []).entries()) {
      const slot = calls[c.index ?? i] ||= { id: '', name: '', json: '' };
      if (c.id) slot.id = c.id;
      if (c.function && c.function.name) { slot.name += c.function.name; view.status(`Writing a ${slot.name} call...`); }
      if (c.function && c.function.arguments) slot.json += typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments);
    }
    if (choice.finish_reason) finish = choice.finish_reason;
  };
  try {
    if (/event-stream/.test(res.headers.get('content-type') || '')) {
      await readSSE(res, (data) => {
        if (data.error) throw new HttpError(data.error.code >= 400 ? data.error.code : 502, data.error.message || String(data.error));
        for (const choice of data.choices || []) take(choice);
      });
    } else {
      // Some servers ignore stream: true and answer in one piece.
      const data = await res.json();
      if (data.error) throw new HttpError(502, data.error.message || String(data.error));
      for (const choice of data.choices || []) take(choice);
    }
  } finally { view.thinking(false); }

  const content = [];
  if (text && text.text.trim()) content.push({ type: 'text', text: text.text });
  else if (text) text.view.remove();
  calls.forEach((c, i) => {
    if (!c.name) return;
    content.push({ type: 'tool_use', id: c.id || `call_${Date.now().toString(36)}_${i}`, name: c.name, ...parseArguments(c.json) });
  });
  const stop = content.some((b) => b.type === 'tool_use') ? 'tool_use' : FINISH[finish] || 'end_turn';
  return { content, stop_reason: stop === 'refusal' ? 'refusal' : stop, model };
}

/** Lists the models a provider offers today, best first. Falls back to the built-in list. */
export async function listModels(p, key) {
  if (!p.modelsUrl) return p.models;
  try {
    const res = await fetch(p.modelsUrl, { headers: key ? { authorization: `Bearer ${key}` } : {} });
    if (!res.ok) return p.models;
    const j = await res.json();
    const all = (j.data || j.models || []).map((m) => ({ ...m, id: String(m.id || m.name || '').replace(/^models\//, '') }));
    const ids = all.filter(p.modelFilter || (() => true)).map((m) => m.id).sort();
    if (!ids.length) return p.models;
    const first = p.models[0].id;
    const preferred = ids.find((id) => id === first) || (p.preferModel && ids.find((id) => p.preferModel.test(id)));
    const ordered = preferred ? [preferred, ...ids.filter((id) => id !== preferred)] : ids;
    return ordered.map((id) => ({ id, label: id }));
  } catch { return p.models; }
}

export function call(ctx) {
  if (ctx.p.kind === 'anthropic') return callAnthropic(ctx);
  if (ctx.p.kind === 'openai') return callChatCompletions(ctx);
  throw new HttpError(501, `no way to talk to ${ctx.p.id}`);
}
