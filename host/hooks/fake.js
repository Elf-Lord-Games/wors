// The machine hooks (docs/host-hooks.md) of the fake machine in
// docs/host-api.md ("Test mode"). Plain JavaScript, like the core: any
// platform can run it, so a new host can pass the conformance suite before
// it has a single real driver.
//
// It works at the level of the hooks, not of the API: it lists block
// devices, adds partitions, scans for Wi-Fi. The core turns that into the
// API's answers, so the suite checks the core's contract logic too.

import { utf8, tar, gzipStored } from '../core/bytes.js';

const GiB = 1024 ** 3;
const PASSWORD = 'correct horse';
const SCENARIOS = {
  storage: ['live', 'persistent', 'installed'],
  network: ['wifi', 'wired', 'no-wifi', 'no-networkmanager'],
  disks: ['original', 'swapped'],
};

const fail = (status, message) => Object.assign(new Error(message), { status });

export function createFakeMachine(platform) {
  let scenario;
  let powerLog;
  let disks;
  let net;

  function reset(body = {}) {
    const next = { storage: 'live', network: 'wifi', disks: 'original' };
    for (const [key, value] of Object.entries(body)) {
      if (!SCENARIOS[key] || !SCENARIOS[key].includes(value)) throw fail(400, `unknown fake scenario ${key}=${JSON.stringify(value)}`);
      next[key] = value;
    }
    scenario = next;
    powerLog = [];
    const swapped = scenario.disks === 'swapped';
    disks = {
      // The stick WOrS started from: the ISO's partitions are in use.
      '/dev/sdb': {
        device: '/dev/sdb', name: 'sdb', model: 'WOrS Fake Stick', serial: 'WORSFAKESTICK', wwn: null, size: 32 * GiB,
        removable: true, transport: 'usb', readOnly: false, inUse: true,
        volumes: [{ device: '/dev/sdb1', label: 'WOrS' }, { device: '/dev/sdb2', label: null }],
      },
      // Another disk, idle unless WOrS is installed on it.
      '/dev/sda': {
        device: '/dev/sda', name: 'sda', model: swapped ? 'WOrS Fake SSD (another one)' : 'WOrS Fake SSD',
        serial: swapped ? 'WORSFAKESSD2' : 'WORSFAKESSD1', wwn: null, size: (swapped ? 256 : 512) * GiB,
        removable: false, transport: 'sata', readOnly: false, inUse: scenario.storage === 'installed',
        volumes: [{ device: '/dev/sda1', label: null }],
      },
    };
    const wifi = scenario.network !== 'no-wifi';
    net = {
      wifiDevice: wifi ? 'wlan0' : null,
      wired: scenario.network === 'wired' ? { device: 'eth0', connection: 'Wired connection 1' } : null,
      active: scenario.network === 'wifi' ? 'Home' : null,
      inRange: wifi ? new Map([['Home', [72, 'WPA2']], ['Office', [55, 'WPA2']], ['Cafe', [40, '']], ['Faraway', [8, '']]]) : new Map(),
      saved: wifi ? new Map([['Home', PASSWORD], ['Old Place', PASSWORD]]) : new Map(),
    };
  }
  reset();

  const nm = () => {
    if (scenario.network === 'no-networkmanager') throw fail(503, 'NetworkManager is not running.');
  };

  return {
    name: 'fake',
    features: { update: true, storage: true, network: true },
    fake: {
      reset,
      state: () => ({ scenario: { ...scenario }, power: [...powerLog] }),
    },

    power(action) {
      powerLog.push(action);
    },

    /** A release is a tiny tarball: index.html, and os/kernel.js with its version. */
    download(url) {
      return new Promise((resolve, reject) => {
        platform.setTimeout(() => {
          const tag = url.slice(url.lastIndexOf('/') + 1);
          if (tag === 'v0.0.0') return reject(fail(502, "there's no release v0.0.0"));
          const dir = `wors-${tag.slice(1)}`;
          resolve(gzipStored(tar([
            { path: `${dir}/index.html`, data: utf8(`<!DOCTYPE html><html><title>WOrS ${tag} (test mode)</title></html>\n`) },
            { path: `${dir}/os/kernel.js`, data: utf8(`export const KERNEL_VERSION = '${tag.slice(1)}';\n`) },
          ])));
        }, 1000); // long enough for the suite to see a second install get 409
      });
    },

    storageState() {
      return {
        live: scenario.storage !== 'installed',
        medium: scenario.storage === 'installed' ? null : '/dev/sdb',
        persistence: scenario.storage === 'persistent' ? { device: '/dev/sdb3', size: 30 * GiB, free: 29 * GiB } : null,
      };
    },
    blockDevices: () => Object.values(disks).map((d) => ({ ...d, volumes: d.volumes.map((v) => ({ ...v })) })),
    freeSpace(device) {
      return device === '/dev/sdb' && disks['/dev/sdb'].volumes.length === 2 ? { start: 2 * 1024 * 1024 * 4, bytes: 30 * GiB } : null;
    },
    addPartition(device) {
      const part = { device: `${device}3`, label: null };
      disks[device].volumes.push(part);
      return part.device;
    },
    removePartition(device, part) {
      disks[device].volumes = disks[device].volumes.filter((v) => v.device !== part);
    },
    eraseAndPartition(device) {
      disks[device].volumes = [{ device: `${device}1`, label: null }];
      return `${device}1`;
    },
    formatPersistence(part) {
      for (const d of Object.values(disks)) for (const v of d.volumes) if (v.device === part) v.label = 'persistence';
    },

    networkStatus() {
      nm();
      let wifi = null;
      if (net.wifiDevice) {
        wifi = { device: net.wifiDevice, connected: net.active !== null };
        if (net.active) {
          const [signal, security] = net.inRange.get(net.active);
          Object.assign(wifi, { ssid: net.active, signal, security });
        }
      }
      return { connectivity: net.wired || net.active ? 'full' : 'none', wired: net.wired, wifi };
    },
    wifiScan() {
      nm();
      return [...net.inRange].map(([ssid, [signal, security]]) => ({ ssid, signal, security, active: ssid === net.active }));
    },
    wifiSaved() {
      nm();
      return [...net.saved.keys()];
    },
    wifiConnect(ssid, password) {
      nm();
      if (!net.inRange.has(ssid)) throw fail(404, `No network with SSID '${ssid}' found.`);
      if (ssid === 'Faraway') throw fail(502, "Connection activation failed: the network didn't answer.");
      const secure = Boolean(net.inRange.get(ssid)[1]);
      const key = password ?? net.saved.get(ssid) ?? null;
      if (secure && key === null) throw fail(401, 'this network needs a password');
      if (secure && key !== PASSWORD) throw fail(401, 'wrong password'); // the saved password, if any, is untouched
      net.saved.set(ssid, key);
      net.active = ssid;
    },
    wifiDisconnect() {
      nm();
      net.active = null;
    },
    wifiForget(ssid) {
      nm();
      if (!net.saved.has(ssid)) return 0;
      net.saved.delete(ssid);
      if (net.active === ssid) net.active = null;
      return 1;
    },
  };
}
