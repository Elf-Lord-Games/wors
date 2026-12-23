# The WOrS Browser

The Browser ([`apps/browser`](../apps/browser)) is meant to be someone's everyday browser on the bootable image and in the desktop app, and still useful in WOrS Lite. Pages are iframes, so what it can do depends on where WOrS runs.

## What works where

| | Bare metal (WOrS Unchained built in) | Desktop app (Electron) | Any browser + WOrS Unchained | WOrS Lite (a normal browser tab) |
|---|---|---|---|---|
| Every site loads | ✅ | ✅ | ✅ | Sites that send `X-Frame-Options` or `frame-ancestors` get a 403 page with "open in a real tab" |
| Tabs: new, close, drag, reopen closed, tab menu | ✅ | ✅ | ✅ | ✅ |
| Ctrl+click, middle-click and `target=_blank` open tabs | ✅ | ✅ | ✅ | In your files and WOrS pages; on other sites the host browser opens a real tab |
| Address bar follows links, back and forward per tab | ✅ | ✅ | ✅ | Only inside your files and WOrS pages (other sites are sealed off; the Browser says when one has moved on) |
| Address bar search and suggestions (history, bookmarks) | ✅ | ✅ | ✅ | ✅ |
| History, history page | ✅ | ✅ | ✅ | Visits you start; not links followed inside other sites |
| Bookmarks: bar, Ctrl+D, manager | ✅ | ✅ | ✅ | ✅ |
| Downloads into `~/Downloads`, with progress | ✅ | ✅ | ✅ | Your files, and sites that send CORS headers; other sites' download links go to the real computer |
| Find in page | ✅ | ✅ | ✅ | Your files and WOrS pages; elsewhere it says why not |
| Zoom per site | ✅ | ✅ (Ctrl+= zooms all of WOrS; use ☰) | ✅ | Your files and WOrS pages; elsewhere it says why not |
| Print | ✅ | ✅ | ✅ | Your files and WOrS pages; elsewhere it says why not |
| Full screen (F11) | ✅ | ✅ (F11 is the whole window's) | ✅ | ✅ |
| Load errors as status pages (523, 504, 495, ...) | ✅ | ✅ | ✅ | The host browser's own error page |
| New-tab page, settings page, private windows | ✅ | ✅ | ✅ | ✅ |
| Ctrl+T, Ctrl+W, Ctrl+N, Ctrl+Tab, Ctrl+Shift+T | Chromium keeps them | ✅ | Chrome keeps them | Chrome keeps them |
| Every other shortcut | ✅ | ✅ | ✅ | ✅ |

**Why Lite can't do more:** a page from another origin in an iframe is sealed off from the page around it. WOrS can't read its address, title, text or links, can't zoom or print it, and can't see whether it failed to load. Sites that send `X-Frame-Options` won't load in a frame at all. [WOrS Unchained](../extension) works around both, and the desktop app speaks the same protocol ([`desktop/preload.js`](../desktop/preload.js)). Without it, the Browser does all of this for pages from WOrS's own origin (your files, `os/` pages, anything served next to WOrS) and says why it can't for the rest, both in the status bar and on `wors:settings`.

**Why some shortcuts are missing:** Chrome, Edge and the Chromium on the bootable image never hand Ctrl+T, Ctrl+W, Ctrl+N, Ctrl+Tab or Ctrl+Shift+T to a web page. Use the + button, middle-click, the tab menu (right-click a tab) and ☰ instead. The desktop app has no browser shortcuts of its own, so there they all reach the Browser.

**Private windows** save no history, tabs or closed tabs, and say so. They share cookies and site storage with normal windows: WOrS runs inside one browser profile and can't split it.

## Shortcuts

| Keys | Does |
|---|---|
| Ctrl+T, Ctrl+W, Ctrl+Shift+T | New tab, close tab, reopen closed tab |
| Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+PgDn, Ctrl+PgUp | Next and previous tab |
| Ctrl+Shift+PgDn, Ctrl+Shift+PgUp | Move the tab right or left |
| Ctrl+1 … Ctrl+8, Ctrl+9 | Go to tab 1 to 8, the last tab |
| Ctrl+L, Alt+D, F6 | Address bar |
| Ctrl+F, F3, Enter / Shift+Enter in the find bar | Find in page, next, previous |
| Ctrl+D, Ctrl+Shift+B, Ctrl+Shift+O | Bookmark the page, show or hide the bar, bookmarks |
| Ctrl+H, Ctrl+J | History, downloads |
| Ctrl+R, F5, Esc | Reload, stop |
| Alt+Shift+← and → | Back and forward (Alt+← and Alt+→ snap windows) |
| Ctrl+=, Ctrl+-, Ctrl+0 | Zoom in, out, reset (for this site) |
| Ctrl+P, Ctrl+S, F11 | Print, save the page to `~/Downloads`, full screen |
| Ctrl+N, Ctrl+Shift+N | New window, new private window |
| Ctrl+click, middle-click a link | Open it in a background tab |

## Internal pages

`wors:newtab`, `wors:history`, `wors:bookmarks`, `wors:downloads`, `wors:settings` and `wors:unchained`. Typing a path such as `/home/user/page.html` or `~/Documents/a.pdf` opens that file, and the address bar shows files as paths.

## Files

Everything the Browser remembers is plain JSON in `/home/user/.config/browser/`, next to a `README.md` the Browser writes that says the same as this section. Edit the files and a running Browser picks up `bookmarks.json` and `settings.json`. Private windows write nothing.

- **`bookmarks.json`**: an array in bar order, `[{ "title": "Wikipedia", "url": "https://en.wikipedia.org/" }]`. No file means the built-in defaults.
- **`history.json`**: an array, oldest first, `[{ "url": "...", "title": "...", "t": 1700000000000 }]`, `t` in milliseconds since 1970. Kept to the last 2000 visits; a revisit within a minute updates the last entry. Two Browser windows read, merge and write, so neither erases the other's.
- **`settings.json`**:
  ```json
  {
    "search": "auto",
    "customSearch": "https://example.com/search?q=%s",
    "home": "wors:newtab",
    "startup": "newtab",
    "bookmarksBar": true,
    "zoom": { "example.com": 1.25 }
  }
  ```
  `search` is `auto` (DuckDuckGo when unchained, Marginalia in Lite, or `--browser-search` from `/etc/kernel.css` if set), `custom` (uses `customSearch`, with `%s` for the words), or one of `duckduckgo`, `google`, `bing`, `brave`, `startpage`, `ecosia`, `marginalia`, `wikipedia`. In Lite, an engine that refuses frames gives way to Marginalia, and the Browser says so. `startup` is `newtab` or `restore` (reopen the last window's tabs). `zoom` maps a host name to a zoom factor.
- **`session.json`**: the last Browser window's tabs and the recently closed ones, `{ "version": 1, "saved": 1700000000000, "tabs": [{ "hist": [{ "url": "...", "title": "..." }], "pos": 0 }], "active": 0, "closed": [{ "hist": [...], "pos": 0, "index": 2, "title": "..." }] }`. Each tab keeps up to 50 back/forward entries; up to 25 closed tabs are kept.
- Downloads go to **`/home/user/Downloads`**, so Files shows them. A name that's taken gets a number: `notes (2).txt`.

## The Unchained protocol, Browser side

The Browser adopts a framed page with `{ worsUnchained: 'adopt', token }`. The page's script (the extension's [`frame.js`](../extension/frame.js), or the desktop app's preload) then reports `page` (`url`, `title`, `icon`, `caps`), `open-tab`, `download` and `key`, and answers `reload`, `find` (`q`, `backwards`, `fresh` → `find-result` with `count` and `index`), `zoom` (`zoom`) and `print` from the Browser when they carry the token. `caps` lists the commands it understands, so an older extension degrades to a message asking for an update.

## Tests

[`tests/browser/web-browser.spec.js`](../tests/browser/web-browser.spec.js) covers tabs, the address bar, history, bookmarks, downloads, find, zoom, print, full screen, private windows and Lite's messages, against the local pages in [`tests/browser/pages`](../tests/browser/pages). [`web-browser-unchained.spec.js`](../tests/browser/web-browser-unchained.spec.js) loads the real extension and does the same on a page from another origin.
