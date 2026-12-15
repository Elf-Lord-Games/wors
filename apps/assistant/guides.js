/*
 * Guides: reference text the Assistant loads only when a task needs it.
 *
 * The system prompt carries just the index below (one line per guide), so a
 * chat about something else doesn't pay for any of this. The model calls the
 * read_guide tool to load one. Users can add their own: any
 * ~/.config/assistant/guides/<topic>.md is listed in the index too, using its
 * first line as the "when to read it" text.
 *
 * Some writes need a guide first (REQUIRES). Without it the tool answers
 * 428 Precondition Required instead of running.
 */

export const USER_GUIDES = '/home/user/.config/assistant/guides';

export const GUIDES = {
  theming: {
    when: 'before changing how WOrS looks: colors, fonts, themes, /etc/user.css',
    text: `# Theming WOrS

/etc/user.css is loaded into every part of WOrS (boot screen, login, desktop, every window and app, the panic screen) after the base theme, and restyles it live when saved. Writing it needs sudo.

The base theme (os/theme.css) only reads these custom properties. Set them in :root. Generic names like --accent, --primary or --background do nothing in WOrS.

Colors:
- --wors-bg: the desktop background. May be a gradient.
- --wors-fg: text. --wors-muted: secondary text.
- --wors-accent: buttons, highlights, focus. --wors-accent-fg: text on the accent.
- --wors-danger, --wors-ok: error and success.
- --wors-surface, --wors-surface-2: window and panel backgrounds. --wors-window-bg (defaults to --wors-surface). --wors-border.
- --wors-titlebar-bg, --wors-titlebar-fg, --wors-titlebar-inactive-bg.
- --wors-taskbar-bg.
- Phone mode: --wors-statusbar-bg, --wors-navbar-bg.
- --wors-boot-bg, --wors-boot-fg, --wors-panic-bg, --wors-panic-fg.
- States: --wors-hover, --wors-pressed, --wors-selected (backgrounds), --wors-input-bg (text boxes), --wors-focus-ring (an outline value), --wors-scrim (behind dialogs).
- Desktop icon labels: --wors-icon-label-fg, --wors-icon-label-shadow.

Shape and type: --wors-font, --wors-mono, --wors-radius, --wors-shadow, --wors-taskbar-height, --wors-statusbar-height, --wors-navbar-height, --wors-safe-top/right/bottom/left.
Motion: --wors-ease (a timing function), --wors-speed (a duration). --wors-text-scale is set by Settings > Accessibility; don't set it by hand.

The default theme is dark (color-scheme: dark). For a light theme, set color-scheme: light in :root too. Settings > Appearance writes Dark/Light/Automatic mode and the accent colour between /* wors:theme */ markers, and Settings > Accessibility writes text size, high contrast and motion between /* wors:a11y */ markers: leave those blocks alone unless asked, and don't put rules after them that undo them.

A theme the user can see changes several properties together. "Make it green" means --wors-accent plus --wors-bg, --wors-surface, --wors-surface-2, --wors-titlebar-bg, --wors-titlebar-inactive-bg and --wors-taskbar-bg, with --wors-accent-fg and --wors-muted still readable against them.

Classes can be restyled too: .wors-window, .wors-panic, and body[data-app="<app>"] for one app (e.g. body[data-app="terminal"]). The Terminal also reads --term-bg, --term-fg, --term-prompt and --term-path.

Read /etc/user.css first and keep what is already there (the wors:theme, wors:a11y and wallpaper blocks from Settings, the user's own rules) unless asked to replace it. Settings > Appearance has presets that write this file too.`,
  },

  syscalls: {
    when: 'before using the syscall tool, or for anything the other tools do not cover',
    text: `# WOrS syscalls

Paths are relative to WOrS. Each answers with a real HTTP status.

Files (WebDAV): GET/HEAD/PUT/DELETE/MKCOL/MOVE/COPY fs/<path>. GET on a directory with Accept: application/json lists it. MOVE and COPY take a Destination header.

Processes: GET sys/proc lists them; POST sys/proc {name, entry, args} starts one; DELETE sys/proc/<pid> kills one and its children (pid 1 panics the kernel).

System: GET sys/time, sys/uname, sys/meminfo, sys/dmesg, sys/machines. POST sys/notify {title, body} shows a notification. GET sys/update answers 426 Upgrade Required if a newer WOrS exists; POST sys/update (sudo) installs it. POST sys/panic panics the kernel. POST sys/reset (sudo) is a factory reset: confirm with the user in chat first.

Devices: GET dev/null, dev/zero, dev/random.

sudo: true adds X-WOrS-Sudo: please, which /etc, /boot, sys/update and sys/reset need.`,
  },

  terminal: {
    when: 'before run_command, to know which wsh commands exist',
    text: `# wsh, the Terminal's shell

Commands: ls cd cat head tail grep wc sort find echo touch mkdir rm mv cp trash zip unzip ps kill open curl wget ping install uninstall store notify sudo uname date uptime free df dmesg neofetch update gh code hack, and npm (npm install <pkg>, npm ls, npm apps <words>).

Pipes (|), > and >> work. sudo <command> runs with sudo. Interactive commands time out after 90 seconds in run_command.

Prefer the file tools (read_file, write_file, list_directory) over cat and echo: they are clearer and need fewer confirmations.`,
  },
};

/** Writes that need a guide first: which guide, and how to spot the write. */
export const REQUIRES = [
  { guide: 'theming', path: /^\/etc\/user\.css$/ },
];

/** The paths a tool call would write, as far as we can tell from its input. */
export function writtenPaths(name, input, wpath) {
  switch (name) {
    case 'write_file': return [wpath(input.path)];
    case 'move': return [wpath(input.to)];
    case 'syscall': return /^(PUT|PATCH|MOVE|COPY)$/.test(input.method) && /^\/*fs\//.test(input.path) ? [wpath(String(input.path).replace(/^\/*fs/, ''))] : [];
    case 'run_command': return [...String(input.command).matchAll(/>>?\s*(\S+)/g)].map((m) => wpath(m[1].startsWith('/') || m[1].startsWith('~') ? m[1] : `${input.cwd || '/home/user'}/${m[1]}`));
    default: return [];
  }
}

/** The guides this conversation has already loaded. */
export function guidesRead(history) {
  const read = new Set();
  for (const m of history) {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue;
    for (const b of m.content) if (b.type === 'tool_use' && b.name === 'read_guide' && b.input) read.add(String(b.input.topic).trim().toLowerCase());
  }
  return read;
}

/** The one-line-per-guide index for the system prompt. `own` is [{topic, when}] from the user's folder. */
export function guideIndex(own = []) {
  const lines = Object.entries(GUIDES).map(([topic, g]) => `- ${topic}: ${g.when}`);
  for (const g of own) if (!GUIDES[g.topic]) lines.push(`- ${g.topic}: ${g.when} (the user's own, ${USER_GUIDES}/${g.topic}.md)`);
  return lines.join('\n');
}
