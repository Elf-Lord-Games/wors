/*
 * The host API (docs/host-api.md): what WOrS asks of the machine under it.
 * On bare metal that's wors-host.py, in the desktop app it's Electron, and in
 * WOrS Lite there's nothing there at all. Every call needs X-WOrS-Host: 1,
 * which a web page on another origin can't send without a CORS preflight.
 */

import { req, fmtBytes } from './sdk.js';

export class HostError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Calls _host/<path>. Answers the JSON body, or throws a HostError with the host's message. */
export async function hostCall(method, path, body) {
  let r;
  try {
    r = await req(method, `_host/${path}`, { body, headers: { 'X-WOrS-Host': '1' } });
  } catch (e) { throw new HostError(0, `the host didn't answer: ${e.message}`); }
  let j = null;
  if ((r.headers.get('content-type') || '').includes('json')) { try { j = await r.json(); } catch { /* not json */ } }
  if (!r.ok || !j) throw new HostError(r.status, (j && j.error) || `HTTP ${r.status} ${r.statusText}`);
  return j;
}

let infoPromise = null;
/** _host/info, or null when nothing is hosting WOrS (WOrS Lite). */
export function hostInfo() {
  infoPromise ||= hostCall('GET', 'info').catch(() => null);
  return infoPromise;
}

/** Does the host have this feature ("network", "storage", "update")? */
export async function hostCan(feature) {
  const info = await hostInfo();
  return !!(info && info[feature]);
}

/** One line about the network, for a tray icon's tooltip or Settings. */
export function describeNetwork(s) {
  if (!s) return 'Network status unknown.';
  const internet = s.internet ? '' : s.connectivity === 'portal' ? ' Sign in to the network in the Browser to reach the internet.' : ' No internet, though.';
  if (s.state === 'wired') return `Wired (${s.wired.device}).${internet}`;
  if (s.state === 'wifi') return `Wi-Fi: ${s.wifi.ssid || 'connected'}${s.wifi.signal != null ? `, signal ${s.wifi.signal}%` : ''}.${internet}`;
  return s.wifi ? 'Offline. Pick a Wi-Fi network in Settings > Network.' : 'Offline, and this computer has no Wi-Fi. Plug in a cable.';
}

export function networkGlyph(s) {
  if (!s) return '❔';
  return s.state === 'wired' ? '🔌' : s.state === 'wifi' ? '📶' : '🚫';
}

/**
 * Keeps a tray element showing the host's network state: wired, Wi-Fi or
 * offline (onUpdate hears each new status). The element gets data-state (and data-signal on Wi-Fi), so
 * /etc/user.css can restyle it. Answers false (and does nothing) when the
 * host can't report its network.
 */
export async function watchNetwork(el, { onClick, onUpdate, every = 15000 } = {}) {
  if (!(await hostCan('network'))) return false;
  el.classList.add('wors-tray-host-net');
  if (onClick) {
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    el.addEventListener('click', onClick);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } });
  }
  const update = async () => {
    let s = null;
    try { s = await hostCall('GET', 'network'); } catch { /* host busy; try again later */ }
    el.textContent = networkGlyph(s);
    el.title = `${describeNetwork(s)} Click for network settings.`;
    el.dataset.state = s ? s.state : 'unknown';
    if (s && s.state === 'wifi' && s.wifi.signal != null) el.dataset.signal = String(s.wifi.signal); else delete el.dataset.signal;
    if (onUpdate) onUpdate(s);
  };
  await update();
  setInterval(update, every);
  addEventListener('online', update);
  addEventListener('offline', update);
  addEventListener('wors-network-changed', update);
  return true;
}

/** On a live system whose files vanish at power-off, says so (once per boot), with what to do. */
export async function storageNotice(toast) {
  if (!(await hostCan('storage'))) return;
  let s;
  try { s = await hostCall('GET', 'storage'); } catch { return; }
  if (!s.live || s.persistent) return;
  if (s.pending) {
    toast(`Reboot to start keeping your files on ${s.pending.device}.`, '', 'Almost there');
    return;
  }
  const stick = s.options.find((o) => o.mode === 'free-space');
  toast(stick
    ? `Your files live in memory and vanish when you power off. Settings > Storage can keep them in the ${fmtBytes(stick.free)} of free space on this USB stick.`
    : 'Your files live in memory and vanish when you power off. Settings > Storage shows where they could be kept.',
  '', '507 Insufficient Storage');
}
