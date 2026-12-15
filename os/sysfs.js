/*
 * The kernel's filesystem syscalls for Web Workers (the WASI runner, the
 * node runner), which have no SDK: plain HTTP to <prefix>fs/<path>.
 *
 * httpFS is synchronous, with XMLHttpRequest (allowed in workers, and what
 * WASI's synchronous calls need). asyncFS is the same with fetch(). Errors
 * carry the kernel's status and its errno name: the kernel's messages start
 * with one ("ENOENT: no such file or directory, '/x'").
 */

export const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
const CODE_FOR_STATUS = { 400: 'EINVAL', 403: 'EACCES', 404: 'ENOENT', 405: 'EEXIST', 409: 'EEXIST', 412: 'EEXIST', 507: 'ENOSPC' };

function sysError(status, statusText, body, method, path) {
  let message = `${status} ${statusText}`;
  try { message = JSON.parse(body).error || message; } catch { /* not JSON */ }
  const code = /^(E[A-Z]+)\b/.exec(message)?.[1] || CODE_FOR_STATUS[status] || 'EIO';
  return Object.assign(new Error(message), { status, code, syscall: method, path });
}

/** Synchronous: { stat, read, write, list, mkdir, remove, rename, copy }. */
export function httpFS(prefix) {
  const call = (method, path, { body = null, headers = {}, binary = false } = {}) => {
    const x = new XMLHttpRequest();
    x.open(method, `${prefix}fs${enc(path)}`, false);
    if (binary) x.responseType = 'arraybuffer';
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.send(body);
    if (x.status === 0) throw Object.assign(new Error(`${method} ${path}: network error`), { status: 0, code: 'EIO' });
    if (x.status >= 400) throw sysError(x.status, x.statusText, binary ? new TextDecoder().decode(x.response) : x.responseText, method, path);
    return x;
  };
  const dest = (to) => new URL(`${prefix}fs${enc(to)}`, location.href).href;
  return {
    stat(path) {
      try {
        const x = call('HEAD', path);
        return { type: x.getResponseHeader('X-WOrS-Type') || 'file', size: +(x.getResponseHeader('Content-Length') || 0), mtime: Date.parse(x.getResponseHeader('Last-Modified')) || 0 };
      } catch (e) { if (e.status === 404) return null; throw e; }
    },
    read: (path) => new Uint8Array(call('GET', path, { binary: true }).response),
    write: (path, bytes, { parents = false } = {}) => { call('PUT', path, { body: bytes, headers: { 'Content-Type': 'application/octet-stream', ...(parents ? { 'X-WOrS-Parents': '1' } : {}) } }); },
    list: (path) => JSON.parse(call('GET', path, { headers: { Accept: 'application/json' } }).responseText),
    mkdir: (path, { parents = false } = {}) => { call('MKCOL', path, { headers: parents ? { 'X-WOrS-Parents': '1' } : {} }); },
    remove: (path, { recursive = false } = {}) => { call('DELETE', path, { headers: recursive ? { Depth: 'infinity' } : {} }); },
    rename: (from, to) => { call('MOVE', from, { headers: { Destination: dest(to) } }); },
    copy: (from, to) => { call('COPY', from, { headers: { Destination: dest(to) } }); },
  };
}

/** The same, asynchronous, with fetch(). */
export function asyncFS(prefix) {
  const call = async (method, path, { body, headers = {} } = {}) => {
    let r;
    try { r = await fetch(`${prefix}fs${enc(path)}`, { method, body, headers, cache: 'no-store' }); } catch (e) {
      throw Object.assign(new Error(`${method} ${path}: ${e.message}`), { status: 0, code: 'EIO' });
    }
    if (r.status >= 400) throw sysError(r.status, r.statusText, await r.text(), method, path);
    return r;
  };
  const dest = (to) => new URL(`${prefix}fs${enc(to)}`, location.href).href;
  return {
    async stat(path) {
      try {
        const r = await call('HEAD', path);
        return { type: r.headers.get('X-WOrS-Type') || 'file', size: +(r.headers.get('Content-Length') || 0), mtime: Date.parse(r.headers.get('Last-Modified')) || 0 };
      } catch (e) { if (e.status === 404) return null; throw e; }
    },
    read: async (path) => new Uint8Array(await (await call('GET', path)).arrayBuffer()),
    write: async (path, bytes, { parents = false } = {}) => { await call('PUT', path, { body: bytes, headers: { 'Content-Type': 'application/octet-stream', ...(parents ? { 'X-WOrS-Parents': '1' } : {}) } }); },
    async list(path) {
      const r = await call('GET', path, { headers: { Accept: 'application/json' } });
      if (r.headers.get('X-WOrS-Type') !== 'dir') throw Object.assign(new Error(`ENOTDIR: not a directory, '${path}'`), { status: 409, code: 'ENOTDIR', path });
      return r.json();
    },
    mkdir: async (path, { parents = false } = {}) => { await call('MKCOL', path, { headers: parents ? { 'X-WOrS-Parents': '1' } : {} }); },
    remove: async (path, { recursive = false } = {}) => { await call('DELETE', path, { headers: recursive ? { Depth: 'infinity' } : {} }); },
    rename: async (from, to) => { await call('MOVE', from, { headers: { Destination: dest(to) } }); },
    copy: async (from, to) => { await call('COPY', from, { headers: { Destination: dest(to) } }); },
  };
}
