// Secret files at rest (docs/app-isolation.md): AES-GCM with a key the browser
// won't export, kept here on the native side. The kernel only sees Blobs.
let key = null;

function keyStore() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('wors-keys', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('keys');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
const ask = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

function secretKey() {
  key ??= (async () => {
    const d = await keyStore();
    const found = await ask(d.transaction('keys').objectStore('keys').get('secret'));
    if (found) return found;
    const made = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    // add(), not put(): if another worker made one first, use theirs.
    try { await ask(d.transaction('keys', 'readwrite').objectStore('keys').add(made, 'secret')); return made; }
    catch { return ask(d.transaction('keys').objectStore('keys').get('secret')); }
  })();
  return key;
}

export async function seal(blob) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await secretKey(), await blob.arrayBuffer());
  return new Blob([iv, data]);
}

export async function unseal(blob, type = '') {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, await secretKey(), bytes.subarray(12));
  return new Blob([data], { type });
}
