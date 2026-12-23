/*
 * Apps that install on your device: open-source, static, client-side web
 * apps, downloaded file by file into /apps/<slug>/ and run from the WOrS
 * filesystem, so they work offline. (The rest of the store opens websites.)
 *
 * install: { gh: 'owner/repo', ref: <commit>, path, entry, exclude }
 *      or  { npm: 'package', version, path, entry, exclude }
 * Refs are pinned to a commit or a version, so an install today gets the same
 * bytes as an install next year. `exclude` lists files and folders (ending in
 * /) the app doesn't need. `add` is small files of ours, { path: text }, to put
 * next to the app's own, such as a config file. Every one of these was installed in WOrS and run
 * from fs/ before it was listed. Checked December 2026.
 *
 * Licenses: each app comes from its authors' own repository or package, under
 * their license, which the store shows. To suggest an app, open a pull request.
 */

export const INSTALL_CATEGORIES = ['Office', 'Create', 'Read', 'Develop', 'Play'];

export const INSTALLABLE = [
  // Office
  { name: 'KeeWeb', icon: '🔐', category: 'Office', license: 'MIT', size: '8.4 MB',
    desc: 'A password manager for KeePass (.kdbx) files. Encrypted, offline, and on plain http it warns you about plain http, which is fair.',
    install: { gh: 'keeweb/keeweb', ref: 'ddd73ad740ee2a51c8c4bfb7b4617db5e076f3f3', entry: 'wors.html',
      // KeeWeb won't start in a frame unless its config says so, and every WOrS window is a frame.
      add: {
        'wors.html': '<!DOCTYPE html><title>KeeWeb</title><script>location.replace("index.html?config=wors.json")</script>',
        'wors.json': '{"settings":{"allowIframes":true}}',
      } } },
  { name: 'Luckysheet', icon: '📊', category: 'Office', license: 'MIT', size: '10.6 MB',
    desc: 'An Excel-like spreadsheet: formulas, charts, pivot tables, conditional formatting. Opens on a demo workbook; your edits stay in its local cache. (For .xlsx, .ods and .csv files in your filesystem, use the built-in Sheets.)',
    install: { npm: 'luckysheet', version: '2.1.13', path: 'dist' } },
  { name: 'ZenPen', icon: '🖋️', category: 'Office', license: 'MIT', size: '0.1 MB',
    desc: 'A minimalist writing zone. Bold, italics, quotes, a word count, light or dark, and nothing else to distract you, including features.',
    install: { gh: 'tholman/zenpen', ref: 'b39f57bbf505890bc6371700a1c532c58d1a59c0' } },
  // Create
  { name: 'miniPaint', icon: '🎨', category: 'Create', license: 'MIT', size: '7.2 MB',
    desc: 'An image editor with layers, filters, effects and transforms. Photoshop, if Photoshop weighed 7 MB.',
    install: { gh: 'viliusle/miniPaint', ref: '586e07065b06894077c3474466dc7f46a28af6c6' } },
  { name: 'JS Paint', icon: '🖌️', category: 'Create', license: 'MIT', size: '41.7 MB',
    desc: 'MS Paint, remade for the web, with extras. Too big for jsDelivr, so it comes straight from GitHub: about 3,000 files.',
    install: { gh: '1j01/jspaint', ref: '53be67ab8c47cc0d2168899e7481bc04839c4c81', exclude: ['cypress/', 'discord-activity/', 'package-lock.json', 'package.json'] } },
  { name: 'Piskel', icon: '👾', category: 'Create', license: 'Apache-2.0', size: '11.6 MB',
    desc: 'A pixel-art and sprite animation editor, with onion skinning, layers and GIF export.',
    install: { gh: 'piskelapp/piskel', ref: 'f8c61cfe0c5487cb5604b18342d5e972f64766dc', exclude: ['dev/', 'chromebook_alert/', 'chromebook_no_alert/', 'transparent_bg_color/'] } },
  { name: 'AudioMass', icon: '🎚️', category: 'Create', license: 'MIT', size: '16.4 MB',
    desc: 'A waveform audio editor: cut, paste, fade, normalise, add effects, record, export.',
    install: { gh: 'pkalogiros/AudioMass', ref: '21f5ee1362a47be6f0dbe6e4969a15e43d21b044', path: 'src' } },
  // Read
  { name: 'Foliate', icon: '📚', category: 'Read', license: 'MIT', size: '5.3 MB',
    desc: 'An e-book reader for EPUB, MOBI, KF8, FB2 and CBZ. Drop a book on it or pick a file.',
    install: { gh: 'johnfactotum/foliate-js', ref: '78914aef4466eb960965702401634c2cb348e9b1', entry: 'reader.html', exclude: ['tests/'] } },
  // Develop
  { name: 'CyberChef', icon: '🧪', category: 'Develop', license: 'Apache-2.0', size: '50.2 MB',
    desc: 'The Cyber Swiss Army Knife: 500 operations to encode, decode, hash, compress and analyse data. The offline edition of the website version below.',
    install: { gh: 'gchq/CyberChef', ref: '925af727ca0e1acda6b0ae7885b3f545be91bf73', exclude: ['BundleAnalyzerReport.html', 'sitemap.xml'] } },
  // Play
  { name: '2048', icon: '🔢', category: 'Play', license: 'MIT', size: '0.6 MB',
    desc: 'Slide the tiles, join the numbers, lose an afternoon.',
    install: { gh: 'gabrielecirulli/2048', ref: '478b6ec346e3787f589e4af751378d06ded4cbbc' } },
  { name: 'Tetris', icon: '🧱', category: 'Play', license: 'MIT', size: '70 KB',
    desc: 'Falling blocks in one HTML file and a canvas. Press Space.',
    install: { gh: 'jakesgordon/javascript-tetris', ref: 'e5c0c42f7dac0f3514a55eff656c6e22e95d68ed' } },
  { name: 'A Dark Room', icon: '🔥', category: 'Play', license: 'MPL-2.0', size: '10.3 MB',
    desc: 'A minimalist text adventure. The fire is dead. The room is freezing. It gets much bigger than that.',
    install: { gh: 'doublespeakgames/adarkroom', ref: '1fada4620b6c66bd07bf15a3f1eb8223df8bc1d7' } },
  { name: 'Pac-Man', icon: '🟡', category: 'Play', license: 'GPL-3.0', size: '24.8 MB',
    desc: 'Pac-Man, Ms. Pac-Man and Cookie-Man, with a mode that teaches how the ghosts think.',
    install: { gh: 'masonicGIT/pacman', ref: '7407174c1d6a38be8cd230577489e39e0873145b' } },
  { name: 'Floppy Bird', icon: '🐦', category: 'Play', license: 'Apache-2.0', size: '0.4 MB',
    desc: 'A certain flapping-bird game from 2014, recreated in HTML. Just as unfair as the original.',
    install: { gh: 'nebez/floppybird', ref: 'efd2c7f740299688e524e57bfa3f635c9b857f82' } },
];
