/*
 * Settings > Network, and the "This computer" card in Settings > Storage.
 * Both only appear on bare metal, where wors-host answers the host API
 * (docs/host-api.md). Elsewhere your browser or computer looks after them.
 */

import { fmtBytes } from '../../os/sdk.js';
import { hostCall, hostCan, describeNetwork, networkGlyph } from '../../os/host.js';

const $ = (id) => document.getElementById(id);
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) e.append(kid);
  return e;
}
const clear = (node) => { node.textContent = ''; return node; };
const reboot = () => (window.top.wors ? window.top.wors.reboot() : window.top.location.reload());

hostCan('network').then((ok) => { document.querySelector('nav button[data-tab="network"]').hidden = !ok; });

/* --------------------------------------------------------------- network */

function showNetError(msg) {
  $('netError').hidden = !msg;
  $('netError').textContent = msg || '';
}

function tellShell() {
  // The tray icon polls, but there's no need to wait for it.
  try { window.top.dispatchEvent(new Event('wors-network-changed')); } catch { /* not ours */ }
}

export async function loadNetwork(rescan = false) {
  if (!(await hostCan('network'))) {
    $('netStatus').textContent = "WOrS isn't running on bare metal here, so your browser or computer looks after the network.";
    $('netRescan').hidden = true;
    clear($('netList'));
    return;
  }
  await refreshStatus();
  await refreshList(rescan);
}

async function refreshStatus() {
  try { renderStatus(await hostCall('GET', 'network')); } catch (e) { $('netStatus').textContent = `Couldn't read the network: ${e.message}`; }
}

function renderStatus(s) {
  const box = clear($('netStatus'));
  const name = s.state === 'wired' ? 'Wired' : s.state === 'wifi' ? `Wi-Fi: ${s.wifi.ssid || 'connected'}` : 'Offline';
  box.append(el('h3', {}, `${networkGlyph(s)} ${name}`), el('div', {}, describeNetwork(s)));
}

async function refreshList(rescan = false) {
  const list = $('netList');
  if (rescan) list.setAttribute('aria-busy', 'true');
  try {
    const { networks } = await hostCall('GET', `network/wifi${rescan ? '?rescan=1' : ''}`);
    clear(list);
    if (!networks.length) list.append(el('p', {}, 'No Wi-Fi networks in range.'));
    for (const n of networks) list.append(networkRow(n));
  } catch (e) {
    clear(list);
    list.append(el('p', {}, e.status === 404 || e.status === 501 ? 'This computer has no Wi-Fi.' : `Couldn't list Wi-Fi networks: ${e.message}`));
  } finally { list.removeAttribute('aria-busy'); }
}

function networkRow(n) {
  const details = [n.security || 'open', `${n.signal}%`, n.active ? 'connected' : n.saved ? 'saved' : ''].filter(Boolean).join(' · ');
  const row = el('div', { class: `net${n.active ? ' active' : ''}`, 'data-ssid': n.ssid },
    el('div', { class: 'net-name' }, `${n.secure ? '🔒' : '📶'} ${n.ssid} `, el('small', {}, details)));
  if (n.active) {
    row.append(el('button', { type: 'button', onclick: () => act(row, () => hostCall('POST', 'network/disconnect'), `Disconnecting from ${n.ssid}…`) }, 'Disconnect'));
  } else {
    row.append(el('button', { type: 'button', class: 'primary', onclick: () => (n.secure && !n.saved ? askPassword(row, n) : join(row, n)) }, 'Connect'));
  }
  if (n.saved) {
    row.append(el('button', { type: 'button', onclick: () => {
      if (confirm(`Forget ${n.ssid}? WOrS will ask for its password next time.`)) act(row, () => hostCall('POST', 'network/forget', { ssid: n.ssid }), `Forgetting ${n.ssid}…`);
    } }, 'Forget'));
  }
  return row;
}

function askPassword(row, n) {
  if (row.querySelector('.net-join')) return row.querySelector('input').focus();
  const input = el('input', { type: 'password', placeholder: 'Password', 'aria-label': `Password for ${n.ssid}`, autocomplete: 'off' });
  const go = () => join(row, n, input.value);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  row.append(el('div', { class: 'net-join' }, input, el('button', { type: 'button', class: 'primary', onclick: go }, 'Join')));
  input.focus();
}

async function join(row, n, password) {
  await act(row, () => hostCall('POST', 'network/connect', password ? { ssid: n.ssid, password } : { ssid: n.ssid }), `Connecting to ${n.ssid}…`, (e) => {
    if (e.status !== 401) return `Couldn't connect to ${n.ssid}: ${e.message}`;
    askPassword(row, { ...n, saved: false });
    return password ? `Wrong password for ${n.ssid}.` : `${n.ssid} needs a password.`;
  });
}

/** Runs one network action with the row's buttons disabled, then refreshes everything. */
async function act(row, fn, busyText, explain = (e) => e.message) {
  showNetError('');
  row.querySelectorAll('button, input').forEach((b) => { b.disabled = true; });
  $('netStatus').textContent = busyText;
  try {
    await fn();
  } catch (e) {
    showNetError(explain(e));
    row.querySelectorAll('button, input').forEach((b) => { b.disabled = false; });
  }
  tellShell();
  await refreshStatus();
  if (!$('netError').textContent) await refreshList();
}

$('netRescan').onclick = () => loadNetwork(true);

/* ------------------------------------------------ storage: this computer */

export async function loadHostStorage() {
  const box = $('hostStorage');
  if (!(await hostCan('storage'))) { box.hidden = true; return; }
  box.hidden = false;
  box.textContent = 'Asking the host…  GET /_host/storage';
  let s;
  try { s = await hostCall('GET', 'storage'); } catch (e) { box.textContent = `Couldn't read this computer's storage: ${e.message}`; return; }
  renderHostStorage(box, s);
}

const diskName = (o) => `${o.model || 'disk'} (${o.device}, ${fmtBytes(o.size)})`;

function renderHostStorage(box, s) {
  clear(box).append(el('h3', {}, 'This computer'));
  const note = (text) => box.append(el('div', {}, text));
  if (s.persistent) {
    const p = s.persistence;
    note(`✅ Your files and settings are kept across reboots, on ${p.device}${p.free != null ? ` (${fmtBytes(p.free)} free of ${fmtBytes(p.size)})` : ''}.`);
    box.dataset.state = 'persistent';
    return;
  }
  if (s.pending) {
    note(`🔁 Storage is ready on ${s.pending.device}. Reboot to start keeping your files. Files from this session aren't copied over, so back up anything you need first (below).`);
    box.append(el('div', { class: 'row' }, el('button', { type: 'button', class: 'primary', onclick: reboot }, 'Reboot now')));
    box.dataset.state = 'pending';
    return;
  }
  if (!s.live) {
    note('WOrS is running from a disk here, so your files are kept on it.');
    box.dataset.state = 'installed';
    return;
  }
  box.dataset.state = 'live';
  note('⚠️ Live session: your files and settings are in memory, and they are lost when you power off.');
  if (!s.options.length) {
    note(s.medium && s.medium.removable
      ? "This USB stick has no free space left after WOrS. Plug in another USB stick or disk to keep your files on, then open this tab again."
      : 'There is nowhere to keep them yet. Plug in a USB stick or disk to keep your files on, then open this tab again.');
    return;
  }
  for (const o of s.options) {
    const free = o.mode === 'free-space';
    const text = free
      ? `Use the ${fmtBytes(o.free)} of empty space on this USB stick, ${diskName(o)}. WOrS adds a partition there; nothing already on the stick changes.`
      : `Erase ${diskName(o)}${o.removable ? ', a removable disk,' : ''} and keep your files there. Everything on it is deleted.`;
    const btn = el('button', { type: 'button', class: free ? 'primary' : 'danger', 'data-device': o.device, 'data-mode': o.mode },
      free ? 'Keep my files on this stick' : `Erase ${o.device} and use it…`);
    btn.onclick = () => enable(box, o);
    box.append(el('div', { class: 'row' }, el('span', { class: 'grow' }, text), btn));
  }
  note('After the next reboot WOrS starts fresh and keeps everything from then on, Wi-Fi networks included. Files from this session aren\'t copied over: back them up first.');
}

async function enable(box, o) {
  if (o.mode === 'free-space') {
    if (!confirm(`Keep your files on this USB stick?\n\nWOrS will add a ${fmtBytes(o.free)} partition labelled "persistence" in the empty space on ${diskName(o)}. Nothing already on the stick changes.\n\nThen reboot, and your files and settings are kept from then on.`)) return;
  } else {
    const name = o.device.split('/').pop();
    const typed = prompt(`This ERASES EVERYTHING on ${diskName(o)}.\n\nType ${name} to erase it and keep your WOrS files there.`);
    if (typed === null) return;
    if (typed.trim() !== name) { alert(`You typed "${typed}", not "${name}", so nothing was erased.`); return; }
  }
  box.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  box.append(el('div', { class: 'muted' }, `Setting up ${o.device}… POST /_host/storage/enable. This can take a minute.`));
  try {
    // confirm_token says what the person agreed to; the host checks it still describes this disk.
    await hostCall('POST', 'storage/enable', { mode: o.mode, device: o.device, confirm_token: o.confirm_token });
  } catch (e) {
    box.append(el('div', { class: 'error' }, `Couldn't set up ${o.device}: ${e.message}`));
    box.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    return;
  }
  await loadHostStorage();
}
