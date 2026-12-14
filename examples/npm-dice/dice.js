// A bare import. WOrS's npm adds an import map to this page at install time,
// pointing 'canvas-confetti' at the kernel's node_modules route.
import confetti from 'canvas-confetti';

const faces = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
const face = document.getElementById('face');
const said = document.getElementById('said');

// /etc/user.css restyles this app too, like everything else in WOrS.
try {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('../../etc/user.css', location.href).href;
  document.head.append(css);
} catch { /* not running inside WOrS: that's fine */ }

document.getElementById('roll').addEventListener('click', () => {
  const n = 1 + (crypto.getRandomValues(new Uint8Array(1))[0] % 6);
  face.textContent = faces[n - 1];
  face.dataset.value = String(n);
  said.textContent = n === 6 ? 'A six! 200 OK.' : `${n}. 418 I'm a teapot. Roll again.`;
  if (n === 6) confetti({ particleCount: 120, spread: 70, origin: { y: 0.7 } });
});
