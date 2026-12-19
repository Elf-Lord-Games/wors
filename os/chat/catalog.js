/*
 * The ways a message can travel, and the npm package each one needs.
 *
 * WOrS doesn't ship these packages. Turning Chat on downloads one, with os/npm.js,
 * after the person has seen its name, version, size and where it comes from.
 * It handles keys and private messages, so it has to be the exact copy
 * somebody here looked at:
 *
 *   size, unpacked the download, and what it takes up afterwards, in bytes
 *   integrity      sha512 of the package, checked before it's unpacked, as well as the registry's own
 *   fileIntegrity  sha512 of the one file that runs, checked every time it's loaded
 *
 * versions: the first is the one to install. Any others still work, so an
 * update to WOrS doesn't stop Chat before its owner has agreed to a download.
 * To add a version, `node scripts/chat-backend.mjs <package>@<version> <file>`
 * prints an entry. Read what changed first, and run the tests.
 *
 * file: a script with everything the package needs inside it, because QuickJS
 * can't import modules. That also means there are no dependencies to pin.
 * global: the variable the script makes, unless it fills in `exports`.
 *
 * A backend that's a whole package of its own needs no adapter in
 * os/chat/backends.js: its file exports what an adapter's does.
 */
export default {
  nostr: {
    name: 'Nostr',
    package: 'nostr-tools',
    license: 'Unlicense',
    file: 'lib/nostr.bundle.js',
    global: 'NostrTools',
    versions: [
      {
        version: '2.26.1', size: 1138700, unpacked: 5587376,
        integrity: 'sha512-PMsQ80lMeLhb9t6GiCWG0YkwaOy0GiLZI7Ag1BalG0SqU9g/sqxwvBrnZZpnCEVK7WDcc6rVYV5GmPDeg+g8yA==',
        fileIntegrity: 'sha512-FzOzgYNN1qz4+Xb3KdTqomsn6e94H3QnUncYR6pzkpNbr27b3d4Nwvnc9yKWVnkHJwSFaWkwezCY0sPZ+fDCMQ==',
      },
    ],
  },
};
