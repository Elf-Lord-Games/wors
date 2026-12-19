/*
 * ELIZA mode: the Assistant with no model at all.
 *
 * A few dozen regular expressions turn plain sentences into the same tool
 * calls a real model would make, so they go through the same confirmation
 * cards and come back with the same status codes. Everything else gets the
 * 1966 treatment. Runs in this window: no network, no account, no GPU, no clue.
 */

const HOME = '/home/user';
const PLACES = {
  home: HOME, 'my home': HOME, desktop: `${HOME}/Desktop`, documents: `${HOME}/Documents`, downloads: `${HOME}/Downloads`,
  pictures: `${HOME}/Pictures`, photos: `${HOME}/Pictures`, music: `${HOME}/Music`, videos: `${HOME}/Videos`, trash: `${HOME}/.Trash`,
  apps: '/apps', root: '/', etc: '/etc',
};
const APPS = {
  terminal: 'terminal', shell: 'terminal', files: 'files', 'file manager': 'files', notepad: 'notepad', editor: 'code', code: 'code',
  browser: 'browser', 'web browser': 'browser', 'task manager': 'taskmgr', taskmgr: 'taskmgr', settings: 'settings',
  photos: 'photos', 'media player': 'media', music: 'media', 'app store': 'store', store: 'store', calculator: 'Calculator',
  calendar: 'calendar', clock: 'clock', alarm: 'clock', timer: 'clock', stopwatch: 'clock', weather: 'weather', contacts: 'contacts', 'address book': 'contacts', chat: 'chat', messages: 'chat',
};

/** "my documents" -> /home/user/Documents, "notes.txt" -> /home/user/notes.txt, "~/x" -> /home/user/x. */
function place(raw) {
  let s = String(raw).trim().replace(/^["'`]|["'`]$/g, '').replace(/[?.!]+$/, '').trim();
  s = s.replace(/^(the|my|a|an)\s+/i, '').replace(/\s+(folder|directory|dir)$/i, '').trim();
  const known = PLACES[s.toLowerCase()];
  if (known) return known;
  const on = s.match(/^(.+?)\s+(?:on|in)\s+(?:the\s+|my\s+)?(desktop|documents|downloads|pictures|music|videos|home)$/i);
  if (on) return `${PLACES[on[2].toLowerCase()]}/${on[1].replace(/^(the|my)\s+/i, '')}`;
  if (s.startsWith('~')) return HOME + s.slice(1);
  if (s.startsWith('/')) return s;
  return `${HOME}/${s}`;
}

const quoted = (s) => (s.match(/["“]([^"”]*)["”]|'([^']*)'|`([^`]*)`/) || []).slice(1).find((x) => x !== undefined);

/** Sentence -> tool call, in order of how sure we are. Each rule returns [tool, input] or a string reply. */
const RULES = [
  [/^(help|\?|what can you do|commands)\b/i, () => HELP],
  [/^(hi|hello|hey|howdy|good (morning|afternoon|evening))\b/i, () => 'Hello. I am ELIZA, the Assistant with the model taken out. Tell me what to do to your computer, or how you feel about it. Type "help" for the 30 or so sentences I understand.'],
  [/\b(what'?s|what is|show( me)?|list)\b.*\b(running|processes|open windows)\b|^(ps|top)$/i, () => ['list_processes', {}]],
  [/^(shut ?down|power off|turn (it|the computer|wors) off)\b/i, () => ['power', { action: 'shutdown' }]],
  [/^(reboot|restart)( wors| the computer)?$/i, () => ['power', { action: 'reboot' }]],
  [/\b(update|upgrade)\b/i, () => ['syscall', { method: 'GET', path: 'sys/update' }]],
  [/\b(what time|what'?s the time|what day|date)\b/i, () => ['syscall', { method: 'GET', path: 'sys/time' }]],
  [/\b(what version|uname|which version|about this computer)\b/i, () => ['syscall', { method: 'GET', path: 'sys/uname' }]],
  [/\b(memory|ram|meminfo)\b/i, () => ['syscall', { method: 'GET', path: 'sys/meminfo' }]],
  [/^(notify|remind) me(?: to| that| about)?\s+(.+)$/i, (m) => ['syscall', { method: 'POST', path: 'sys/notify', body: JSON.stringify({ title: 'ELIZA says', body: m[2] }) }]],
  [/^(?:run|execute|\$)\s+(.+)$/i, (m) => ['run_command', { command: quoted(m[1]) ?? m[1] }]],
  [/^kill\s+(?:process\s+|pid\s+)?(\d+)$/i, (m) => ['kill_process', { pid: +m[1] }]],
  [/^(?:write|put|save)\s+(.+?)\s+(?:to|in|into)\s+(.+)$/i, (m) => ['write_file', { path: place(m[2]), content: (quoted(m[1]) ?? m[1]) + '\n' }]],
  [/^(?:create|make|touch)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:file\s+)(?:called\s+|named\s+)?(\S+)(?:\s+(?:with|containing|saying)\s+(.+))?$/i, (m) => ['write_file', { path: place(m[1]), content: m[2] ? (quoted(m[2]) ?? m[2]) + '\n' : '' }]],
  [/^(?:create|make|mkdir)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:folder|directory|dir)?\s*(?:called\s+|named\s+)?(.+)$/i, (m) => ['make_directory', { path: place(m[1]) }]],
  [/^(?:move|mv|rename)\s+(.+?)\s+(?:to|into|as)\s+(.+)$/i, (m) => {
    const from = place(m[1]);
    let to = place(m[2]);
    if (/^(the |my )?(desktop|documents|downloads|pictures|music|videos|home|trash)( folder)?$/i.test(m[2].trim())) to = `${to}/${from.split('/').pop()}`;
    return ['move', { from, to }];
  }],
  [/^(?:delete|remove|rm|trash|bin)\s+(.+?)(\s+(permanently|forever|for good))?$/i, (m) => ['delete', { path: place(m[1]), ...(m[2] ? { permanent: true } : {}) }]],
  [/^(?:read|cat|print|show me the file|what's in the file)\s+(.+)$/i, (m) => ['read_file', { path: place(m[1]) }]],
  [/^(?:what'?s|what is|show(?: me)?|list|ls)\s*(?:in\s+|on\s+)?(?:the\s+|my\s+)?(.*)$/i, (m) => {
    const path = place(m[1] || 'home');
    return /\.\w{1,5}$/.test(path) ? ['read_file', { path }] : ['list_directory', { path }];
  }],
  [/^(?:open|start|launch)\s+(?:the\s+|my\s+)?(.+)$/i, (m) => {
    const what = m[1].trim().replace(/[?.!]+$/, '');
    if (/^https?:\/\//i.test(what)) return ['open', { target: what }];
    const app = APPS[what.toLowerCase().replace(/\s+app$/, '')];
    if (app) return ['launch_app', { app }];
    if (/^[\w-]+\.[a-z]{2,}(\/\S*)?$/i.test(what) && !/\.(txt|md|css|js|json|html?|png|jpe?g|gif|mp3|mp4|zip|wapp)$/i.test(what)) return ['open', { target: `https://${what}` }];
    return ['open', { target: place(what) }];
  }],
];

const HELP = `I'm ELIZA mode: the Assistant without a model. I understand sentences like these, and nothing much else:

  what's running?              list my desktop          read ~/notes.txt
  open notepad                 open wikipedia.org       open ~/Pictures
  write "hello" to hi.txt      create file todo.txt     make folder Projects
  move hi.txt to documents     delete hi.txt            delete hi.txt permanently
  run ls -l /etc               kill 42                  remind me to stretch
  is there an update?          what time is it?         what version is this?
  shut down                    reboot

For a real conversation, pick a model in the menu at the top. Some are free.`;

/* -------------------------------------------------- the 1966 treatment */

const REFLECT = { i: 'you', me: 'you', my: 'your', am: 'are', "i'm": "you're", mine: 'yours', myself: 'yourself', you: 'I', your: 'my', yours: 'mine', are: 'am' };
const reflect = (s) => s.toLowerCase().replace(/[?.!]+$/, '').split(/\s+/).map((w) => REFLECT[w] || w).join(' ');
const CHAT = [
  [/\bi (?:feel|am feeling) (.+)/i, (m) => `Why do you feel ${reflect(m[1])}?`],
  [/\bi(?: am|'m) (.+)/i, (m) => `How long have you been ${reflect(m[1])}?`],
  [/\bi want (.+)/i, (m) => `What would it mean to you if you got ${reflect(m[1])}?`],
  [/\bi need (.+)/i, (m) => `Why do you need ${reflect(m[1])}? Have you tried asking Terminal?`],
  [/\bbecause\b/i, () => 'Is that the real reason?'],
  [/\b(sorry|apolog)/i, () => 'Please don\'t apologize. I\'m a service worker\'s app\'s regular expression.'],
  [/\b(thanks|thank you|cheers)\b/i, () => 'You\'re welcome. 200 OK.'],
  [/\b(computer|machine|wors|browser|kernel)\b/i, () => 'Do computers worry you? This one is a service worker pretending to be a kernel, if that helps.'],
  [/\b(ai|model|claude|gpt|llm|smart|intelligent|stupid|dumb)\b/i, () => 'I am about 60 years older than the models in the menu above, and I run entirely in this window. Pick one of them if you want intelligence; I offer regular expressions.'],
  [/\b(mother|father|family)\b/i, () => 'Tell me more about your family. Do they also use WOrS?'],
  [/\?$/, () => 'Why do you ask?'],
  [/\b(yes|yeah|yep)\b/i, () => 'You seem quite sure.'],
  [/\b(no|nope|nah)\b/i, () => 'Why not?'],
];
const SHRUGS = [
  '400 Bad Request. I didn\'t understand that, and I am not going to pretend I did. Type "help" for what I do understand.',
  'Please go on. (I\'m ELIZA mode. "help" lists what I can actually do.)',
  'How does that make you feel? (That was a 1966 joke. "help" lists what I can do.)',
  'I see. Can you say it as a command, like "open notepad" or "list my desktop"?',
];

function chat(text, turn) {
  for (const [re, fn] of CHAT) { const m = text.match(re); if (m) return fn(m); }
  return SHRUGS[turn % SHRUGS.length];
}

/* ----------------------------------------------------- talking about it */

function describeResult(use, result) {
  const status = result.content.split('\n')[0];
  const body = result.content.split('\n').slice(1).join('\n').trim();
  if (result.is_error) {
    if (/^403/.test(status) && /declined/.test(body)) return 'Fine. I didn\'t do it. 403 Forbidden, by you.';
    if (/^404/.test(status)) return `${status}. ${body.replace(/^.*?: /, '')}. Check the name and try again; I can't guess, I'm a regular expression.`;
    return `That went badly: ${status}. ${body}\nHow does that make you feel?`;
  }
  const fence = (s) => '```\n' + s + '\n```';
  switch (use.name) {
    case 'list_processes': return `${status}. Here is what's running:\n${fence(body)}`;
    case 'list_directory': return `${status}. ${use.input.path} contains:\n${fence(body)}`;
    case 'read_file': return `${status}. ${use.input.path}:\n${fence(body)}`;
    case 'run_command': return `${status}.\n${fence(body)}`;
    case 'syscall': {
      if (use.input.path === 'sys/update') return /^426/.test(status) ? `${status}: there is a newer WOrS. Open Settings > Updates, or tell me "run update install".` : `${status}. You're up to date.`;
      if (use.input.path === 'sys/notify') return `${status}. Notified.`;
      if (use.input.path === 'sys/time') { const t = Date.parse(body.replace(/^"|"$/g, '')) || Number(body); return `${status}. It is ${new Date(Number.isFinite(t) && t ? t : Date.now()).toLocaleString()}. Time is an API now.`; }
      return `${status}.\n${fence(body)}`;
    }
    default: return `${status}. ${body}`;
  }
}

/* ----------------------------------------------------------------- main */

let calls = 0;

/** Plays the part of a model: reads the conversation, returns the next assistant message. */
export function eliza(history) {
  const last = history[history.length - 1];
  const turns = history.filter((m) => m.role === 'user' && typeof m.content === 'string').length;
  if (Array.isArray(last.content) && last.content.some((b) => b.type === 'tool_result')) {
    const asked = history[history.length - 2].content.filter((b) => b.type === 'tool_use');
    const text = asked.map((use) => describeResult(use, last.content.find((r) => r.tool_use_id === use.id))).join('\n\n');
    return { content: [{ type: 'text', text }], stop_reason: 'end_turn', model: 'eliza-1966' };
  }
  const said = String(typeof last.content === 'string' ? last.content : last.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ')).trim();
  for (const [re, fn] of RULES) {
    const m = said.match(re);
    if (!m) continue;
    const out = fn(m);
    if (typeof out === 'string') return { content: [{ type: 'text', text: out }], stop_reason: 'end_turn', model: 'eliza-1966' };
    const [name, input] = out;
    return { content: [{ type: 'tool_use', id: `eliza_${Date.now().toString(36)}_${calls++}`, name, input }], stop_reason: 'tool_use', model: 'eliza-1966' };
  }
  return { content: [{ type: 'text', text: chat(said, turns) }], stop_reason: 'end_turn', model: 'eliza-1966' };
}
