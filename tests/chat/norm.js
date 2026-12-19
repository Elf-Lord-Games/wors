// The Assistant's wpath(), without the SDK (which needs a browser).
export function norm(p) {
  const parts = [];
  for (const s of String(p).trim().replace(/^~(?=\/|$)/, '/home/user').split('/')) { if (!s || s === '.') continue; if (s === '..') parts.pop(); else parts.push(s); }
  return `/${parts.join('/')}`;
}
