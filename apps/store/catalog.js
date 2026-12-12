/*
 * The WOrS App Store catalog.
 *
 * Every app here is an existing web app that allows being embedded in an
 * iframe (no X-Frame-Options / frame-ancestors blocking it), which is the
 * one requirement for running on WOrS. Checked December 2026. The web moves,
 * so if one goes blank, it has started refusing to be a WOrS process.
 *
 * To suggest an app, open a pull request adding it here.
 */

export const CATEGORIES = ['Create', 'Productivity', 'Develop', 'Learn', 'Listen', 'Read', 'Computers in computers'];

export const CATALOG = [
  { name: 'Photopea', icon: '🎨', url: 'https://www.photopea.com/', category: 'Create', desc: 'A full Photoshop-style image editor. Opens PSD, XCF, Sketch and more.' },
  { name: 'Excalidraw', icon: '✏️', url: 'https://excalidraw.com/', category: 'Create', desc: 'Hand-drawn style whiteboard for diagrams and sketches.' },
  { name: 'tldraw', icon: '🖍️', url: 'https://www.tldraw.com/', category: 'Create', desc: 'A fast, friendly infinite canvas.' },
  { name: 'JS Paint', icon: '🖌️', url: 'https://jspaint.app/', category: 'Create', desc: 'The classic paint program, rebuilt for the web, with extras.' },
  { name: 'Squoosh', icon: '🗜️', url: 'https://squoosh.app/', category: 'Create', desc: 'Shrink and convert images, entirely in the browser.' },
  { name: 'draw.io', icon: '📐', url: 'https://embed.diagrams.net/?embed=0&ui=dark&libraries=1&noSaveBtn=1', category: 'Productivity', desc: 'Flowcharts, network diagrams and org charts.' },
  { name: 'StackEdit', icon: '📝', url: 'https://stackedit.io/app', category: 'Productivity', desc: 'In-browser Markdown editor with live preview.' },
  { name: 'PairDrop', icon: '📤', url: 'https://pairdrop.net/', category: 'Productivity', desc: 'Send files between your devices on the same network.' },
  { name: 'Maps', icon: '🗺️', url: 'https://www.openstreetmap.org/export/embed.html?bbox=-180,-70,180,80&layer=mapnik', category: 'Productivity', desc: 'OpenStreetMap. The embeddable view, because the full site says no.' },
  { name: 'CyberChef', icon: '🧪', url: 'https://gchq.github.io/CyberChef/', category: 'Develop', desc: 'The Cyber Swiss Army Knife: encode, decode, hash, convert, analyse.' },
  { name: 'p5.js Editor', icon: '🌸', url: 'https://editor.p5js.org/', category: 'Develop', desc: 'Creative coding sketches, right in the browser.' },
  { name: 'JSFiddle', icon: '🎻', url: 'https://jsfiddle.net/', category: 'Develop', desc: 'HTML, CSS and JS playground. A web app for making web apps for your web OS.' },
  { name: 'Desmos', icon: '📈', url: 'https://www.desmos.com/calculator', category: 'Learn', desc: 'Beautiful graphing calculator.' },
  { name: 'GeoGebra', icon: '📐', url: 'https://www.geogebra.org/calculator', category: 'Learn', desc: 'Graphing, geometry, 3D and algebra.' },
  { name: 'Wikipedia', icon: '📚', url: 'https://en.wikipedia.org/wiki/Main_Page', category: 'Learn', desc: 'The free encyclopedia.' },
  { name: 'Webamp', icon: '🦙', url: 'https://webamp.org/', category: 'Listen', desc: 'A faithful web reimplementation of a famous 90s music player. It really whips.' },
  { name: 'Radio Garden', icon: '📻', url: 'https://radio.garden/', category: 'Listen', desc: 'Spin the globe and listen to live radio from anywhere.' },
  { name: 'Online Sequencer', icon: '🎹', url: 'https://onlinesequencer.net/', category: 'Listen', desc: 'Make music in a piano-roll sequencer.' },
  { name: 'Song Maker', icon: '🎶', url: 'https://musiclab.chromeexperiments.com/Song-Maker/', category: 'Listen', desc: 'Make a tune in seconds. Chrome Music Lab.' },
  { name: 'Lobsters', icon: '🦞', url: 'https://lobste.rs/', category: 'Read', desc: 'Computing-focused link aggregator and discussion.' },
  { name: 'NPR Text', icon: '📰', url: 'https://text.npr.org/', category: 'Read', desc: 'The news, as plain text. Fast on any computer, including this one.' },
  { name: 'Project Gutenberg', icon: '📖', url: 'https://www.gutenberg.org/', category: 'Read', desc: 'Over 70,000 free ebooks.' },
  { name: 'Internet Archive', icon: '🏛️', url: 'https://archive.org/', category: 'Read', desc: 'Books, films, software and the Wayback Machine.' },
  { name: 'Marginalia Search', icon: '🔎', url: 'https://search.marginalia.nu/', category: 'Read', desc: 'An independent search engine for the small, weird web. Also the Browser\'s default.' },
  { name: 'v86', icon: '💾', url: 'https://copy.sh/v86/', category: 'Computers in computers', desc: 'An x86 PC emulator. Boot Linux, FreeDOS or an old Windows inside WOrS, inside your browser.' },
  { name: 'Windows 93', icon: '🪟', url: 'https://windows93.net/', category: 'Computers in computers', desc: 'Another web operating system. Run it inside this one.' },
  { name: 'WOrS', icon: '🌀', url: 'self', category: 'Computers in computers', desc: 'WOrS, as an app, inside WOrS. It has its own App Store, which also has WOrS.' },
];
