# Customizing WOrS

Everything you can change about how WOrS looks and behaves is a file. Settings edits these files, the Assistant edits them, and you can edit them in Notepad. WOrS picks up a change as soon as the file is saved, in every window. None of them need sudo.

| File | What it is |
| --- | --- |
| `/etc/themes/<name>.css` | A saved theme. |
| `/etc/themes/<name>/` | That theme's own pictures and sounds (optional). |
| `/etc/user.css` | Your own CSS. It loads after the theme, and it records which theme is active. |
| `/etc/user.d/*.css` | CSS snippets, each switchable. |
| `/etc/user.d/*.js` | JavaScript snippets. **These are code.** Off until you approve them. |
| `/etc/user.d/scripts.json` | Which JS snippets you approved, by SHA-256. |
| `/etc/shortcuts.json` | Your keyboard shortcuts. |
| `/etc/startup.json` | Apps and files to open when you sign in. |
| `/etc/defaults.json` | Which app opens each file type. |
| `/etc/kernel.css` | System settings, including what the Assistant asks before doing. |

## Themes

A theme is one CSS file in `/etc/themes/`. Its name is lowercase letters, digits and dashes. The first line names it:

```css
/* wors-theme {"name": "Cyberpunk", "author": "you"} */
:root {
  --wors-bg: #0b0014;
  --wors-fg: #f8f8f2;
  --wors-accent: #ff2a6d;
  --wors-surface: #1a0b2e;
  color-scheme: dark;
}
.wors-window { border: 1px solid var(--wors-accent); }
```

The details are JSON in a comment, so the file is still plain CSS. If the line is missing, the file name is used as the name.

### Which theme is active

The active theme is an `@import` at the very top of `/etc/user.css`, between markers:

```css
/* wors:active-theme */
@import url("themes/cyberpunk.css");
/* /wors:active-theme */
```

`@import` has to come before every other rule, which is why the block is first. The URL is relative to `/etc/user.css`, so it works at any subpath and on any machine. With no block, no theme is active and `/etc/user.css` is the whole look, which is how WOrS worked before themes.

Switching themes is one `PUT /fs/etc/user.css`. Settings > Themes and the Assistant's `switch_theme` tool both do exactly that, and both can undo it.

The first time you switch, whatever `/etc/user.css` held before themes existed (a preset, your own rules, the mode and accent) is moved into a theme called **My look**, so nothing is lost. The accessibility and wallpaper settings stay in `/etc/user.css`.

### Mode and accent

Settings > Appearance writes Dark / Light / Automatic and the accent colour into the active theme's file, between `/* wors:theme */` markers. With no theme, it writes them into `/etc/user.css`. Each theme keeps its own.

- **Dark** shows the theme's own colours.
- **Light** and **Automatic** put WOrS's light colours on top of the theme.

So a theme of any colour can leave the block out.

### Theme bundles: layout, icons and sounds

A theme can change more than colours, because the shell's layout, icons and sounds are CSS custom properties too.

The shell's layout. The window manager reads these:

| Property | Values |
| --- | --- |
| `--wors-taskbar-position` | `bottom`, `top` |
| `--wors-taskbar-height` | a length, such as `36px` |
| `--wors-start-style` | `list`, `grid` |
| `--wors-window-radius` | a length; defaults to `--wors-radius` |
| `--wors-window-shadow` | `none` or a `box-shadow`; defaults to `--wors-shadow` |
| `--wors-title-buttons` | the buttons in order, from `minimize maximize close`. Leave one out to hide it. |
| `--wors-title-buttons-side` | `right`, `left` |
| `--wors-desktop-icons` | `show`, `hide` |

Icons, per app. `<app>` is the app's name in lowercase with dashes:

```css
:root {
  --wors-icon-terminal: "🦾";                              /* any text */
  --wors-icon-files: "/etc/themes/cyberpunk/folder.png";   /* or a picture */
}
```

Sounds: `notify`, `error`, `startup`, `lock`, `unlock` and `tap`.

```css
:root {
  --wors-sound-notify: "/etc/themes/cyberpunk/ping.wav";
  --wors-sound-tap: none;   /* silence */
}
```

Paths in icons and sounds are absolute WOrS paths. Custom properties don't resolve relative URLs.

A theme's own files go in `/etc/themes/<name>/`. Settings > Themes exports a theme with such a folder as a `.zip` holding `<name>.css` and `<name>/…`, and a theme without one as a plain `.css`. Import takes either; if the name is taken, the folder is renamed and the CSS's references to it are updated.

All the colour, shape and type properties are listed in `os/theme.css` and in the Assistant's theming guide (`apps/assistant/guides.js`).

## /etc/user.css

`/etc/user.css` holds your own rules. They load after the theme, everywhere: boot screen, login, desktop, every app, the panic screen. Settings keeps some generated blocks in it, each between markers:

- `wors:active-theme`: the active theme (see above).
- `wors:shell`: your choices from Settings > Desktop & taskbar. They are the layout properties above, and they win over the theme's. "Theme's choice" removes a line.
- `wors:a11y`: text size, high contrast and motion.
- `wors:wallpaper`: your wallpaper, as `--wors-bg`.

Leave the markers alone and write anything else around them.

## Snippets: /etc/user.d

Snippets are small files you can switch on and off without editing a theme.

**CSS snippets.** `name.css` is on and `name.css.off` is off. Settings > Desktop & taskbar > Snippets renames them for you. The ones that are on load after `/etc/user.css`, in name order, in every window.

**JS snippets are code.** A file like `/etc/user.d/hello.js` runs in the WOrS shell, the desktop's own page, with full access to your files, your apps and everything you can do. So:

- A JS snippet is **off by default**. Writing the file does nothing.
- Turning one on in Settings **always asks first**, and shows you the code. This is true even if you told the Assistant never to ask.
- When you approve it, Settings writes the file's SHA-256 into `/etc/user.d/scripts.json`:

  ```json
  { "hello.js": "5e88…" }
  ```

- At every sign-in, and right away when you turn it on, WOrS runs each approved snippet whose file still matches its hash. If the file changes after you approved it, it **doesn't run**, and WOrS tells you. Turn it on again to approve the new version.
- Turning a snippet off removes it from `scripts.json`. Whatever it already did lasts until you sign in again.

Inside a snippet, `document` is the desktop and `wors` is the window manager (for example, `wors.toast('hi')`). The code runs inside an `async` function, so `await` works. Only turn on code you wrote or trust.

## Keyboard shortcuts: /etc/shortcuts.json

```json
{
  "Alt+B": "run browser",
  "Alt+K": "open /home/user/todo.txt",
  "Ctrl+Alt+W": "open https://example.com",
  "Alt+T": "none"
}
```

A combo is any of `Ctrl`, `Alt`, `Shift`, `Meta`, plus a key: a letter, a digit, `F1`–`F12`, `Space`, `Enter`, `Esc`, `Up`, `Down`, `Left`, `Right`, `/` or `` ` ``. Case and spaces don't matter.

An action is one of:

- `run <app>`: start an app, by name.
- `open <path or URL>`: open it with its default app.
- `none`: turn a built-in shortcut off.
- A built-in action: `launcher`, `close`, `minimize`, `maximize`, `snap-left`, `snap-right`, `terminal`, `files`, `assistant`, `cycle`, `cycle-back`, `shortcuts`, `notifications` or `lock`.

Your shortcuts win over the built-in ones. Alt+/ lists the built-in ones. Shortcuts work in every window, because apps ask the window manager what a key does.

## Startup apps: /etc/startup.json

These open when you sign in, after your windows from last time come back:

```json
["clock", "/home/user/todo.txt", "https://example.com"]
```

An entry is an app's name, or a file or URL to open.

## Default apps: /etc/defaults.json

This maps a file extension to the app that opens it:

```json
{ "md": "Writer", "png": "Photos" }
```

Change one from a file's Properties, or reset it in Settings > Default apps.

## What the Assistant asks before doing

Settings > Assistant > Ask before sets `--assistant-ask` in `/etc/kernel.css`:

| Value | The Assistant asks before… |
| --- | --- |
| `everything` | every change, even one it could undo. |
| `destructive` (default) | things it can't undo: deleting files, moving over files, killing apps, power, factory reset, sudo, other syscalls, Terminal commands that change things (installing or running code). |
| `nothing` | nothing, except turning on a JS snippet. |

Changes it can undo happen without asking: writing a file, switching themes, moving something to a free name. Each reply that made such changes ends with an **Undo** button, which puts every file back as it was. The next message tells the model that you pressed it.

Turning on a JS snippet (writing `/etc/user.d/scripts.json`) always asks, whatever this is set to.

The Assistant learns all of this from two guides in `apps/assistant/guides.js`: **theming** (themes, colours, layout, icons, sounds) and **customizing** (shortcuts, startup apps, default apps, snippets). It has to read the right guide before it may write any of these files.
