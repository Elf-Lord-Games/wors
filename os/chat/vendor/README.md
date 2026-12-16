# nostr-tools

`nostr-tools.js` is [nostr-tools](https://github.com/nbd-wtf/nostr-tools) 2.26.1 and the cryptography it uses, bundled into one unmodified ES module. It's checked in, rather than imported from `node_modules`, because `hack` runs WOrS straight from its source files. Licenses are in `LICENSES.md`.

To rebuild it, in an empty folder:

```sh
npm install nostr-tools@2.26.1 esbuild@0.28.2
cat > vendor.js <<'JS'
export { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent, getEventHash } from 'nostr-tools/pure';
export * as nip44 from 'nostr-tools/nip44';
export * as nip19 from 'nostr-tools/nip19';
export { sha256 } from '@noble/hashes/sha2.js';
export { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
JS
npx esbuild vendor.js --bundle --format=esm --platform=browser --target=es2022 --legal-comments=inline --outfile=nostr-tools.js
```
