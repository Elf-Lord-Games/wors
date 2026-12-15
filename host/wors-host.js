// wors-host on QuickJS-ng: the core (host/core/) with the Linux machine, or
// the fake one in test mode.
//
//   wors-qjs host/wors-host.js
//
//   WORS_ROOT   the WOrS to serve (default /opt/wors)
//   WORS_PORT   default 8080, on 127.0.0.1 only
//   WORS_STATE  installed updates (default /var/lib/wors)
//   WORS_HOST_FAKE=1  test mode: the fake machine of docs/host-api.md
//
// docs/host-hooks.md describes the hooks; another platform (the WOrS kernel)
// replaces only this file and host/hooks/quickjs.js and linux.js.

import { startHost } from './core/host.js';
import { platform, env } from './hooks/quickjs.js';
import { createLinuxMachine } from './hooks/linux.js';
import { createFakeMachine } from './hooks/fake.js';

const fake = env('WORS_HOST_FAKE') === '1';
startHost({
  platform,
  machine: fake ? createFakeMachine(platform) : createLinuxMachine(),
  config: {
    root: env('WORS_ROOT') || '/opt/wors',
    port: Number(env('WORS_PORT') || '8080'),
    state: env('WORS_STATE') || '/var/lib/wors',
    repo: env('WORS_UPDATE_REPO') || 'Elf-Lord-Games/wors',
    fake,
  },
});
