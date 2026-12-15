/*
 * System preferences, as text.
 *
 * WOrS keeps its settings in two stylesheets: what you see in /etc/user.css,
 * what the system does in /etc/kernel.css. These helpers read and rewrite
 * those files without touching anything you wrote by hand: a setting is one
 * custom property, or one marked block like the wallpaper one:
 *
 *   /* wors:theme *\/
 *   ...generated CSS...
 *   /* /wors:theme *\/
 *
 * Nothing here touches the DOM or the network, so `npm test` can run it.
 */

/* ------------------------------------------------------ custom properties */

const varRe = (name) => new RegExp(`(--${name}\\s*:\\s*)([^;]*)(;)`);

/** The value of `--name` in a stylesheet, without quotes, or `fallback`. */
export function getCssVar(css, name, fallback = '') {
  const m = String(css || '').match(varRe(name));
  return m ? m[2].trim().replace(/^["']|["']$/g, '') : fallback;
}

/** `css` with `--name: value;` set: changed where it is, or added to the first :root rule (made if there is none). */
export function setCssVar(css, name, value, comment = '') {
  let t = String(css || '');
  if (varRe(name).test(t)) return t.replace(varRe(name), (_, a, __, c) => `${a}${value}${c}`);
  const line = `${comment ? `  /* ${comment} */\n` : ''}  --${name}: ${value};\n`;
  if (/:root\s*\{/.test(t)) return t.replace(/:root\s*\{\n?/, (m) => `${m.endsWith('\n') ? m : m + '\n'}${line}`);
  return `${t}${t && !t.endsWith('\n') ? '\n' : ''}:root {\n${line}}\n`;
}

/* ---------------------------------------------------------- marked blocks */

const blockRe = (tag) => new RegExp(`/\\* wors:${tag} \\*/[\\s\\S]*?/\\* /wors:${tag} \\*/\\n?`);

/** The generated CSS between the markers, or null. */
export function getBlock(css, tag) {
  const m = String(css || '').match(blockRe(tag));
  return m ? m[0] : null;
}

/**
 * `css` with the block replaced, added, or (body '') removed. A new block goes
 * before the first of `before` that exists, so, for example, a theme never
 * paints over your wallpaper.
 */
export function setBlock(css, tag, body, { before = [] } = {}) {
  let t = String(css || '');
  const block = body ? `/* wors:${tag} */\n${body.replace(/\n?$/, '\n')}/* /wors:${tag} */\n` : '';
  if (blockRe(tag).test(t)) return t.replace(blockRe(tag), block);
  if (!block) return t;
  for (const b of before) {
    const m = t.match(blockRe(b));
    if (m) return t.slice(0, m.index) + block + t.slice(m.index);
  }
  return t + (t && !t.endsWith('\n') ? '\n' : '') + block;
}

/** Settings are kept as JSON in a comment on the block's first line, so they can be read back. */
function blockSettings(css, tag) {
  const b = getBlock(css, tag);
  const m = b && b.match(/^\/\* wors:[a-z0-9-]+ \*\/\n\/\* (\{.*\}) \*\//);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

/* ------------------------------------------------------- theme and accent */

export const ACCENTS = [
  ['Periwinkle', '#7c7cff'], ['Ocean', '#2f80ed'], ['Teal', '#14a3a3'], ['Leaf', '#2fa84f'],
  ['Amber', '#e8a317'], ['Coral', '#f0644b'], ['Rose', '#e0457b'], ['Grape', '#9b51e0'], ['Graphite', '#6b7280'],
];

const LIGHT = `--wors-bg: radial-gradient(1200px 700px at 20% 10%, #c9cdfb 0%, transparent 60%), radial-gradient(900px 600px at 90% 90%, #f3c8e6 0%, transparent 60%), #eef0f8;
  --wors-fg: #1b1d30; --wors-muted: #5b5e78; --wors-surface: #f7f8fc; --wors-surface-2: #eceef6; --wors-border: rgba(24, 26, 56, .14);
  --wors-window-bg: #fcfcff; --wors-titlebar-bg: #e3e6f3; --wors-titlebar-fg: #1b1d30; --wors-titlebar-inactive-bg: #f0f1f8;
  --wors-taskbar-bg: rgba(246, 247, 252, .86); --wors-statusbar-bg: rgba(246, 247, 252, .7); --wors-navbar-bg: rgba(246, 247, 252, .92);
  --wors-hover: rgba(24, 26, 56, .06); --wors-pressed: rgba(24, 26, 56, .12); --wors-input-bg: #fff; --wors-scrim: rgba(30, 32, 60, .25);
  --wors-shadow: 0 18px 50px rgba(30, 32, 70, .18), 0 2px 8px rgba(30, 32, 70, .12); --wors-ok: #1f9d55; --wors-danger: #d93a4a;
  --wors-icon-label-fg: #1b1d30; --wors-icon-label-shadow: 0 1px 2px rgba(255, 255, 255, .8);
  color-scheme: light;`;

/** The theme block: light, dark or following the system, plus an accent colour. */
export function themeCss({ mode = 'dark', accent = '' } = {}) {
  const lines = [`/* ${JSON.stringify({ mode, accent })} */`];
  if (mode === 'light') lines.push(`:root {\n  ${LIGHT}\n}`);
  if (mode === 'auto') lines.push(`@media (prefers-color-scheme: light) {\n  :root {\n  ${LIGHT}\n  }\n}`);
  if (accent) lines.push(`:root { --wors-accent: ${accent}; }`);
  return lines.join('\n');
}
export function readTheme(css) {
  const s = blockSettings(css, 'theme') || {};
  return { mode: ['light', 'dark', 'auto'].includes(s.mode) ? s.mode : 'dark', accent: s.accent || '' };
}
export const setTheme = (css, opts) => setBlock(css, 'theme', themeCss(opts), { before: ['a11y', 'wallpaper'] });

/* ---------------------------------------------------------- accessibility */

export const TEXT_SIZES = [[0.9, 'Small'], [1, 'Default'], [1.15, 'Large'], [1.3, 'Larger'], [1.5, 'Largest']];

/** The accessibility block: text size, high contrast and reduced motion. Empty when everything is default. */
export function a11yCss({ scale = 1, contrast = false, motion = true } = {}) {
  scale = Math.min(2, Math.max(0.75, Number(scale) || 1));
  const out = [];
  if (scale !== 1) {
    out.push(`:root { --wors-text-scale: ${scale}; --wors-taskbar-height: ${Math.round(46 * scale)}px; }`,
      `body.wors-app, .wors-taskbar > *, .wors-menu, .wors-context, .wors-toasts, .wors-panel, .wors-icons, .wors-switcher, .wors-statusbar, .wors-lock, .wors-dialog { zoom: ${scale}; }`);
  }
  if (contrast) {
    out.push(`:root {
  --wors-bg: #000; --wors-fg: #fff; --wors-muted: #e6e6e6; --wors-accent: #ffd400; --wors-accent-fg: #000;
  --wors-surface: #000; --wors-surface-2: #111; --wors-border: #fff; --wors-window-bg: #000;
  --wors-titlebar-bg: #1a1a1a; --wors-titlebar-inactive-bg: #000; --wors-titlebar-fg: #fff; --wors-taskbar-bg: #000;
  --wors-hover: rgba(255, 212, 0, .25); --wors-pressed: rgba(255, 212, 0, .4); --wors-input-bg: #000;
  --wors-danger: #ff6b6b; --wors-ok: #6bff8f; --wors-shadow: none; --wors-focus-ring: 3px solid #ffd400;
  --wors-icon-label-fg: #fff; --wors-icon-label-shadow: 0 0 2px #000, 0 0 4px #000; --wors-selected: rgba(255, 212, 0, .3);
  --wors-statusbar-bg: #000; --wors-navbar-bg: #000; --wors-scrim: rgba(0, 0, 0, .7);
  color-scheme: dark;
}
.wors-window, .wors-menu, .wors-context, .wors-panel, .wors-toast { border: 2px solid #fff !important; }
.wors-focused { outline: 3px solid var(--wors-accent); }
a { color: #ffd400 !important; text-decoration: underline !important; }`);
  }
  if (!motion) out.push('*, *::before, *::after { animation-duration: .001ms !important; animation-iteration-count: 1 !important; transition-duration: .001ms !important; scroll-behavior: auto !important; }');
  if (!out.length) return '';
  return [`/* ${JSON.stringify({ scale, contrast: !!contrast, motion: !!motion })} */`, ...out].join('\n');
}
export function readA11y(css) {
  const s = blockSettings(css, 'a11y') || {};
  return { scale: Number(s.scale) || 1, contrast: !!s.contrast, motion: s.motion !== false };
}
export const setA11y = (css, opts) => setBlock(css, 'a11y', a11yCss(opts), { before: ['wallpaper'] });

/** user.css with only the generated blocks kept: what a theme preset starts from. */
export function generatedBlocks(css) {
  return ['theme', 'a11y', 'wallpaper'].map((t) => getBlock(css, t)).filter(Boolean).join('');
}

/* ------------------------------------------------------------------ clock */

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n) => String(n).padStart(2, '0');

/** "14:05", "2:05 PM", "14:05:09". (QuickJS ignores toLocaleTimeString's options, so WOrS formats its own time.) */
export function formatTime(d, { hour12 = false, seconds = false } = {}) {
  let h = d.getHours();
  let suffix = '';
  if (hour12) { suffix = h < 12 ? ' AM' : ' PM'; h = h % 12 || 12; }
  return `${hour12 ? h : pad(h)}:${pad(d.getMinutes())}${seconds ? ':' + pad(d.getSeconds()) : ''}${suffix}`;
}

/** "Mon 14 Dec" (short), or "Monday, December 14, 2026" (long). */
export function formatDate(d, { long = false } = {}) {
  if (long) return `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  return `${DAYS[d.getDay()].slice(0, 3)} ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`;
}

/** How long ago, for notifications: "now", "5 min ago", "3 h ago", "2 d ago". */
export function ago(then, now = Date.now()) {
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 45) return 'now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/* ----------------------------------------------------------------- sounds */

/**
 * A tiny WAV file: 16-bit mono, one sine tone after another, each with a soft
 * attack and a decay, so it chimes instead of clicking. tones: [{ hz, ms, gain }].
 */
export function wav(tones, rate = 22050) {
  const samples = tones.reduce((n, t) => n + Math.round(rate * t.ms / 1000), 0);
  const buf = new Uint8Array(44 + samples * 2);
  const dv = new DataView(buf.buffer);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + samples * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  str(36, 'data'); dv.setUint32(40, samples * 2, true);
  let o = 44;
  for (const t of tones) {
    const n = Math.round(rate * t.ms / 1000);
    const attack = Math.min(n, Math.round(rate * 0.006));
    for (let i = 0; i < n; i++) {
      const env = (i < attack ? i / attack : 1) * Math.exp(-4 * i / n);
      const v = t.hz ? Math.sin(2 * Math.PI * t.hz * i / rate) * env * (t.gain ?? 0.5) : 0;
      dv.setInt16(o, Math.max(-1, Math.min(1, v)) * 32767, true);
      o += 2;
    }
  }
  return buf;
}

export const SOUNDS = {
  notify: [{ hz: 880, ms: 90, gain: 0.35 }, { hz: 1318.5, ms: 180, gain: 0.3 }],
  error: [{ hz: 311, ms: 120, gain: 0.4 }, { hz: 233, ms: 200, gain: 0.4 }],
  startup: [{ hz: 523.25, ms: 110, gain: 0.3 }, { hz: 659.25, ms: 110, gain: 0.3 }, { hz: 783.99, ms: 110, gain: 0.3 }, { hz: 1046.5, ms: 320, gain: 0.3 }],
  lock: [{ hz: 659.25, ms: 80, gain: 0.3 }, { hz: 440, ms: 160, gain: 0.3 }],
  unlock: [{ hz: 440, ms: 80, gain: 0.3 }, { hz: 659.25, ms: 160, gain: 0.3 }],
  tap: [{ hz: 1760, ms: 30, gain: 0.15 }],
};

/* -------------------------------------------------------------- shortcuts */

export const SHORTCUTS = [
  ['General', [
    ['Ctrl+Space', 'Open the start menu and search'],
    ['Alt+/', 'Show this list of shortcuts'],
    ['Alt+N', 'Notifications and quick settings'],
    ['Alt+L', 'Lock the screen'],
    ['Alt+A', 'Assistant'],
    ['Alt+T', 'New Terminal'],
    ['Alt+E', 'Files'],
    ['Esc', 'Close a menu, panel or dialog'],
  ]],
  ['Windows', [
    ['Alt+`', 'Switch windows (hold Alt, press ` again to move on)'],
    ['Alt+Shift+`', 'Switch windows, backwards'],
    ['Alt+Q', 'Close the window'],
    ['Alt+↑', 'Maximize or restore'],
    ['Alt+↓', 'Minimize'],
    ['Alt+← / Alt+→', 'Snap to the left or right half'],
    ['Drag to an edge', 'Snap to a half; to a corner, a quarter; to the top, maximize'],
    ['Double-click a title bar', 'Maximize or restore'],
  ]],
  ['Desktop and Files', [
    ['Enter', 'Open the selected item'],
    ['F2', 'Rename (Files)'],
    ['Delete', 'Move to the Trash (Files)'],
    ['Alt+Enter', 'Properties (Files)'],
    ['Right-click / long-press', 'More actions'],
  ]],
];

/** Which corner or edge a drag at (x, y) on a w × h desktop snaps to, or null. */
export function snapZone(x, y, w, h, edge = 6, corner = 48) {
  const left = x <= edge, right = x >= w - edge, top = y <= edge, bottom = y >= h - edge;
  const nearTop = y <= corner, nearBottom = y >= h - corner, nearLeft = x <= corner, nearRight = x >= w - corner;
  if ((left && nearTop) || (top && nearLeft)) return 'top-left';
  if ((right && nearTop) || (top && nearRight)) return 'top-right';
  if ((left && nearBottom) || (bottom && nearLeft)) return 'bottom-left';
  if ((right && nearBottom) || (bottom && nearRight)) return 'bottom-right';
  if (left) return 'left';
  if (right) return 'right';
  if (top) return 'top';
  return null;
}

/** The rectangle a snap zone fills on a w × h desktop. */
export function snapRect(zone, w, h) {
  const hw = Math.floor(w / 2), hh = Math.floor(h / 2);
  switch (zone) {
    case 'left': return { left: 0, top: 0, width: hw, height: h };
    case 'right': return { left: w - hw, top: 0, width: hw, height: h };
    case 'top-left': return { left: 0, top: 0, width: hw, height: hh };
    case 'top-right': return { left: w - hw, top: 0, width: hw, height: hh };
    case 'bottom-left': return { left: 0, top: h - hh, width: hw, height: hh };
    case 'bottom-right': return { left: w - hw, top: h - hh, width: hw, height: hh };
    default: return { left: 0, top: 0, width: w, height: h };
  }
}

/* ------------------------------------------------------------ default apps */

/** The extension a default-app setting is keyed by: "photo.JPG" -> "jpg". */
export const extOf = (p) => ((String(p).split('/').pop().match(/\.([^.]+)$/) || [])[1] || '').toLowerCase();

/** handlers ([name, fn] pairs, best first) with the user's default for this file's type moved to the front. */
export function preferHandler(handlers, defaults, p) {
  const want = defaults && defaults[extOf(p)];
  if (!want) return handlers;
  const i = handlers.findIndex(([n]) => n === want);
  return i <= 0 ? handlers : [handlers[i], ...handlers.slice(0, i), ...handlers.slice(i + 1)];
}

/* ----------------------------------------------------------------- themes */

/*
 * Saved themes are files: /etc/themes/<slug>.css. The active one is an
 * @import at the very top of /etc/user.css, between markers, so user.css
 * (your own rules, accessibility, wallpaper) still loads after it and wins:
 *
 *   /* wors:active-theme *\/
 *   @import url("themes/cyberpunk.css");
 *   /* /wors:active-theme *\/
 *
 * A theme file starts with a comment naming it, and may hold its own
 * wors:theme block (mode and accent), layout variables, icons and sounds.
 */
export const THEMES_DIR = '/etc/themes';
export const SNIPPETS_DIR = '/etc/user.d';
export const SCRIPTS_FILE = '/etc/user.d/scripts.json';
export const SHORTCUTS_FILE = '/etc/shortcuts.json';
export const STARTUP_FILE = '/etc/startup.json';

/** "My Cyberpunk Theme!" -> "my-cyberpunk-theme". */
export function themeSlug(name) {
  return String(name || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'theme';
}
export const themePath = (slug) => `${THEMES_DIR}/${slug}.css`;

const activeRe = /\/\* wors:active-theme \*\/\n?@import url\("themes\/([a-z0-9-]+)\.css"\);\n?\/\* \/wors:active-theme \*\/\n?/;

/** The slug of the active theme in user.css, or '' for none. */
export function activeTheme(userCss) {
  const m = String(userCss || '').match(activeRe);
  return m ? m[1] : '';
}

/** user.css with `slug` active (first thing in the file, as @import must be), or with no theme for ''. */
export function setActiveTheme(userCss, slug) {
  const t = String(userCss || '').replace(activeRe, '');
  return slug ? `/* wors:active-theme */\n@import url("themes/${themeSlug(slug)}.css");\n/* /wors:active-theme */\n${t}` : t;
}

/** The name and other details from a theme's first comment: /* wors-theme {"name": "Cyberpunk"} *\/ */
export function themeMeta(css, slug = '') {
  const m = String(css || '').match(/^\s*\/\* wors-theme (\{.*?\}) \*\//);
  let meta = {};
  if (m) { try { meta = JSON.parse(m[1]); } catch { meta = {}; } }
  return { ...meta, name: String(meta.name || slug || 'Untitled') };
}

/** A theme file's text with its details replaced (name, author, ...). */
export function setThemeMeta(css, meta) {
  const body = String(css || '').replace(/^\s*\/\* wors-theme \{.*?\} \*\/\n?/, '');
  return `/* wors-theme ${JSON.stringify(meta)} */\n${body}`;
}

/** A new theme file: details, the CSS, then its mode and accent. */
export function makeTheme(name, css = '', { mode = 'dark', accent = '' } = {}) {
  return setTheme(setThemeMeta(`${css}`.replace(/\n?$/, '\n'), { name }), { mode, accent });
}

/**
 * user.css before themes existed: its hand-written part (a preset, your own
 * rules) and its mode, split out so they can become a theme. Leaves the
 * accessibility and wallpaper blocks where they are.
 */
export function splitLegacy(userCss) {
  let rest = String(userCss || '').replace(activeRe, '');
  const theme = readTheme(rest);
  const keep = ['a11y', 'wallpaper', 'shell'].map((t) => getBlock(rest, t)).filter(Boolean);
  for (const t of ['theme', 'a11y', 'wallpaper', 'shell']) rest = setBlock(rest, t, '');
  const own = rest.replace(/^\/\*[\s\S]*?\*\/\n*/, '').trim(); // the header comment isn't anybody's theme
  return { css: own, mode: theme.mode, accent: theme.accent, user: `/* /etc/user.css: your own rules. They load after the theme, everywhere. */\n${keep.length ? '\n' + keep.join('') : ''}` };
}

/* --------------------------------------------------------- shell layout */

/*
 * The shell's layout is CSS too: custom properties that a theme or user.css
 * sets and the window manager reads. Settings writes yours into a wors:shell
 * block in user.css, so they win over the theme's.
 */
export const SHELL_VARS = {
  'taskbar-position': { values: ['bottom', 'top'], label: 'Taskbar position' },
  'taskbar-height': { values: ['36px', '46px', '56px'], label: 'Taskbar size' },
  'start-style': { values: ['list', 'grid'], label: 'Start menu style' },
  'window-radius': { values: ['0px', '6px', '10px', '16px'], label: 'Window corners' },
  'window-shadow': { values: ['none', '0 18px 50px rgba(0, 0, 0, .45), 0 2px 8px rgba(0, 0, 0, .3)'], label: 'Window shadows' },
  'title-buttons': { values: ['minimize maximize close', 'close minimize maximize', 'close'], label: 'Title bar buttons' },
  'title-buttons-side': { values: ['right', 'left'], label: 'Title bar buttons side' },
  'desktop-icons': { values: ['show', 'hide'], label: 'Desktop icons' },
};

export function readShell(css) {
  const b = getBlock(css, 'shell') || '';
  const out = {};
  for (const k of Object.keys(SHELL_VARS)) { const v = getCssVar(b, `wors-${k}`); if (v) out[k] = v; }
  return out;
}
/** user.css with these layout settings (missing or '' ones follow the theme). */
export function setShell(css, settings) {
  const lines = Object.entries(settings).filter(([k, v]) => SHELL_VARS[k] && v).map(([k, v]) => `  --wors-${k}: ${v};`);
  return setBlock(css, 'shell', lines.length ? `:root {\n${lines.join('\n')}\n}` : '', { before: ['a11y', 'wallpaper'] });
}

/** Title-bar buttons in order, from "--wors-title-buttons": known names only, each once. */
export function titleButtons(value) {
  const known = ['minimize', 'maximize', 'close'];
  const list = String(value || '').replace(/["']/g, '').split(/[\s,]+/).filter((b) => known.includes(b));
  const out = [...new Set(list)];
  return out.length ? out : ['minimize', 'maximize', 'close'];
}

/** An icon or sound from a custom property: a WOrS path ("/home/user/x.png"), "none", or text (an emoji). */
export function assetValue(value) {
  const v = String(value || '').trim().replace(/^["']|["']$/g, '');
  if (!v) return null;
  if (v === 'none') return { none: true };
  if (v.startsWith('/')) return { path: v };
  return { text: v };
}

/* ------------------------------------------------------------- shortcuts */

/** "Alt+T", "Ctrl+Alt+K", "Ctrl+Space" for a keydown event (code-based, so layouts agree). */
export function comboName(e) {
  const code = e.code || '';
  let key = code.startsWith('Key') ? code.slice(3) : code.startsWith('Digit') ? code.slice(5)
    : { Space: 'Space', Backquote: '`', Slash: '/', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Enter: 'Enter', Escape: 'Esc', Backspace: 'Backspace', Delete: 'Delete', Tab: 'Tab' }[code]
    || (/^F\d+$/.test(code) ? code : '');
  if (!key) return '';
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta'].filter(Boolean);
  return [...mods, key].join('+');
}

/** "alt + t" -> "Alt+T", so /etc/shortcuts.json is forgiving about how keys are written. */
export function normalizeCombo(s) {
  const parts = String(s).split('+').map((p) => p.trim()).filter(Boolean);
  const order = ['Ctrl', 'Alt', 'Shift', 'Meta'];
  const mods = [];
  let key = '';
  for (const p of parts) {
    const c = p[0].toUpperCase() + p.slice(1).toLowerCase();
    const m = { Control: 'Ctrl', Option: 'Alt', Cmd: 'Meta', Win: 'Meta', Super: 'Meta' }[c] || c;
    if (order.includes(m)) mods.push(m);
    else key = p.length === 1 ? p.toUpperCase() : ({ up: 'Up', down: 'Down', left: 'Left', right: 'Right', escape: 'Esc', esc: 'Esc', space: 'Space' }[p.toLowerCase()] || c);
  }
  return [...order.filter((m) => mods.includes(m)), key].join('+');
}

/**
 * /etc/shortcuts.json, parsed: { "Alt+B": "run browser", "Alt+T": "none" }.
 * Actions: a built-in name (terminal, files, lock, ...), "run <app>",
 * "open <path or URL>", or "none" to turn a built-in shortcut off.
 */
export function parseShortcuts(text) {
  let j = {};
  try { j = JSON.parse(text || '{}'); } catch { return {}; }
  const out = {};
  if (j && typeof j === 'object' && !Array.isArray(j)) for (const [k, v] of Object.entries(j)) if (typeof v === 'string') out[normalizeCombo(k)] = v.trim();
  return out;
}

/** /etc/startup.json: ["clock", "/home/user/todo.txt"]: apps by name, or files and URLs to open. */
export function parseStartup(text) {
  try { const j = JSON.parse(text || '[]'); return Array.isArray(j) ? j.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()).slice(0, 12) : []; } catch { return []; }
}

/* ------------------------------------------------------- user.d snippets */

/** A file in /etc/user.d: { name, kind: 'css' | 'js', on }. CSS is on as *.css, off as *.css.off. */
export function snippetInfo(file) {
  const m = String(file).match(/^(.+)\.(css|js)(\.off)?$/);
  if (!m) return null;
  return { name: m[1], kind: m[2], on: m[2] === 'css' ? !m[3] : null, file };
}

/** SHA-256 of some text, hex. A JS snippet runs only while its hash matches the one you approved. */
export async function sha256(text, subtle = globalThis.crypto && globalThis.crypto.subtle) {
  const buf = await subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------------------------------------ the Assistant */

export const ASK_LEVELS = ['everything', 'destructive', 'nothing'];
export const readAsk = (kernelCss) => { const v = getCssVar(kernelCss, 'assistant-ask', 'destructive'); return ASK_LEVELS.includes(v) ? v : 'destructive'; };
