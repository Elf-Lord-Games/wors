# State for the standalone kernel

The host keeps two things in its state folder (`/state`): installed updates, and the browser engine's own files (cookies, caches and IndexedDB's SQLite files, under `/_host/state/`). The boot disk is FAT and read-only, so they live on a second disk.

The JavaScript in this folder is the filesystem on that disk. Native code only moves sectors, as with the network in [`../net`](../net/README.md).

```sh
node --test metal/state/test/     # the store, over a fake disk that loses power
```

| File | |
|---|---|
| `store.js` | `openStore(disk)` gives `platform.files` hooks ([`docs/host-hooks.md`](../../docs/host-hooks.md#files)) for one disk. |
| `files.js` | `createFiles({boot, store})` gives the host one `platform.files`. It reads the boot disk everywhere and keeps the store at `/state`. Writing anywhere else is **403**. Without a store, `/state` doesn't exist and writing there is **503**. |

## The kernel's side: `platform.disk`

The second virtio-blk device, which is not the boot disk, is passed to JavaScript as `platform.disk`. Leave it unset if there is none.

| Member | Contract |
|---|---|
| `sectors` | The disk's size, in 512-byte sectors. |
| `read(sector, count)` | A new `Uint8Array` of `count` sectors. `count` is 1 to 128. |
| `write(sector, bytes)` | Writes the bytes, a whole number of sectors, at most 128. When it returns, the device has them, or has queued them. |
| `flush()` | Returns once every write before it is on stable storage: a virtio-blk `FLUSH`, which `block.zig` already negotiates. |

All four are synchronous, as `platform.files` is. A failure throws `{status, message}`: **400** for a range past the end, **500** for a device error, **503** if the disk has gone. The store never writes the boot disk, and never asks for more than 128 sectors at a time, which is `block.max_read_sectors`.

Then, where the host starts:

```js
import { openStore } from './state/store.js';
import { createFiles } from './state/files.js';
const store = platform.disk ? openStore(platform.disk, { log: platform.log }).files : null;
platform.files = createFiles({ boot: platform.files, store });
```

QEMU attaches one with `-drive file=state.img,if=virtio,format=raw`. A blank disk becomes an empty store the first time it's opened.

## How it stays whole

The disk is 4 KB blocks. Blocks 0 and 1 are two header slots. Everything else is file data and the index: a JSON tree of folders and files, each file a list of block extents.

A change never overwrites a block the current state uses. It goes in this order:
1. Write the new data, and the new index, to free blocks.
2. Flush.
3. Write a header naming that index to the older slot, with the generation one higher and a CRC-32 of the header and of the index.
4. Flush.

Only then are the old blocks free.

At mount, the store takes the valid header with the highest generation. A power cut before step 4 finishes leaves a header that is missing, torn or older, so the previous state is used. A cut after it leaves the new state. So `writeFile`, `mkdir`, `remove` and `rename` each happen entirely or not at all, which is what the host's `rename` needs.

| Status | When |
|---|---|
| **403** | Replacing the store's root folder. |
| **404** | The folder to write in, or the thing to rename, isn't there. |
| **409** | A file and a folder are in each other's way, or a rename would replace a folder that has things in it. |
| **400** | Moving a folder into itself. |
| **507** | Not enough free blocks. A replaced file needs room for both copies until the switch. |
| **500** | The disk failed during step 3 or 4. The store then refuses every change until it is opened again, because it can't tell which state the disk holds. |

If neither header is valid, the disk gets an empty store, but only if both header blocks are zero or carry this version's magic. Anything else (the boot disk handed over by mistake, a store from a later version) is refused with 409 and left untouched, and the host runs without saved state. The protocol never writes both slots in one change, so that only happens to a new disk, or to one whose hardware damaged both blocks.

Limits, for now: the whole index is rewritten on every change, and it's kept in memory. That's fine for thousands of files, the scale of an engine's profile and a few releases. The index must fit in contiguous free blocks.
