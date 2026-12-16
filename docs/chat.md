# Chat: a design

**Status: a proposal. Nothing here is built.**

**What this assumes.** The request was "we need a WOrS chat app". This design reads that as *people messaging each other from WOrS*, because talking to an AI is already the Assistant's job. That reading is ours, and nobody has confirmed it. If it's wrong, stop here.

## The short version

Each person has a **mailbox with a URL**, on a small **relay** that anyone can run. Sending a message is a `POST` to the other person's mailbox. Receiving is a `GET` on your own, which the relay holds open until something arrives. Messages are encrypted before they leave your computer, so the relay stores bytes it can't read. Your copy of each conversation is a plain file in `~/Chat`.

Chat is off until you turn it on. WOrS ships with no default relay, so it contacts nobody before then.

![The Chat app: people on the left, a conversation with Ada on the right, and each sent message showing its HTTP status](chat-mockup.png)

The mockup is [`chat-mockup.html`](chat-mockup.html), drawn with WOrS's real `os/theme.css`.

## 1. Getting a message across

WOrS's kernel is a service worker. It can't listen for connections, and browsers stop it when it's idle. Two people are also rarely online at the same moment. So something that's always on has to hold the message in between.

| Option | For | Against |
| --- | --- | --- |
| **A small relay of our own** (recommended) | Plain HTTP, works the same in every edition, works when one person is offline, small enough to read in one sitting | Someone has to run it |
| **Matrix** (the main alternative) | Mature, with groups, several devices, phone apps and existing servers | See below |
| **Nostr** | The closest match: simple relays, key-based identity, public relays already running | Uses WebSockets, and cryptography that browsers don't have built in. Its private messages [lack forward secrecy too](https://github.com/nostr-protocol/nips/blob/master/44.md#limitations), so we'd take on more for the same protection |
| **[ntfy](https://docs.ntfy.sh/publish/#limitations)** | An HTTP relay that already exists and can be self-hosted | It's for notifications: 4,096 bytes a message, 250 a day on ntfy.sh, and kept for 12 hours by default, so a message can vanish before you're back |
| **Web Push** | The web's own way to wake a service worker | It depends on each browser maker's push service. Google's didn't allow a web page to post to it when we tried (Mozilla's did) |
| **WebRTC** | Direct, with nothing stored in between | Both people must be online, it needs a server to introduce them, and [by most estimates 10–25%](https://webrtchacks.com/usage-stats/) of connections need a relay anyway. Better later, for calls or big files |
| **ActivityPub** | A web standard | Every user needs a public server, and [encryption is still a draft](https://swicg.github.io/activitypub-e2ee/mls) |
| **Through `/_host`** | No third party | The [host API](host-api.md) is local only by contract, Lite has no host, and a home router blocks incoming connections |

**Why not Matrix?** It's the sensible choice if WOrS users should be able to talk to people who *don't* use WOrS. It costs us a lot, though. Its encryption library is about [6 MB of WebAssembly](https://www.npmjs.com/package/@matrix-org/matrix-sdk-crypto-wasm), everyone needs an account on somebody's server, and Chat would become a client for a large protocol rather than something WOrS-shaped. For two people sending text, that's the wrong size.

### The relay

The relay is one JavaScript file, a function from `Request` to `Response`, plus a little storage. The same file can run in two places:

- **On a small server**, with `npx wors relay` on Node and SQLite, behind HTTPS.
- **On Cloudflare Workers**, where the free plan is probably enough for a few people. It allows [13,000 GB-seconds a day](https://developers.cloudflare.com/durable-objects/platform/pricing/), and one always-busy Durable Object uses about 11,100. So every mailbox has to share **one** object; two would go over.

Relays never talk to each other. If Ada's mailbox is on another relay, your WOrS posts there directly, because her address is a full URL. That's all the federation there is.

A relay's owner can require a **join code** to create a mailbox. Posting to an existing mailbox needs no account, which is what lets people on different relays talk.

## 2. Lite, desktop and bare metal

| | Works? | What's different |
| --- | --- | --- |
| **WOrS Lite** | Yes, while the tab is open | The relay must use HTTPS. Clearing the site's data deletes your identity, so back it up |
| **Desktop app** | Yes, while the app is open | Notifications appear inside WOrS, not in Windows or macOS |
| **Bare metal** | Yes, when it's online | If files are only in memory, your identity disappears at power-off. Chat says so (`507 Insufficient Storage`) and offers Settings > Storage first |

No edition needs new native code or a new `/_host` endpoint. While WOrS is closed, nothing is received. The relay keeps messages for 30 days and they arrive at the next start.

When chat can't work, the window says why and what to do:

| Situation | What you see |
| --- | --- |
| Not turned on | What chat is, what a relay can see, and a button to turn it on |
| Offline, or the relay is down | `503`. Old messages stay readable, and new ones wait and send themselves later |
| Their mailbox is gone | `404 Not Found: Ada's mailbox isn't there any more. Ask for a new address.` |
| Their mailbox is full | `507`, and it tries again later |

## 3. Who you are

**You are a key pair.** Turning chat on makes one key for signing (Ed25519) and one for encryption (X25519), both built into Chromium 137, Firefox 130 and Safari 17 or later ([MDN's data](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign#browser_compatibility)). Your address is your mailbox:

```
https://relay.example.org/box/Zk3vQ8mT…
```

The last part is the SHA-256 of your two public keys, so an address can't be quietly pointed at someone else: if a relay hands out different keys, the hash doesn't match. There are no usernames, emails or phone numbers.

**Adding someone takes one paste.** Ada sends you her address any way she likes. You paste it into **Add someone**, and a request goes to her. She sees the name you chose and your relay, and picks Accept, Ignore or Block. Accepting tells your WOrS, and you can both talk.

A name is only a claim, so **Compare codes** shows both of you the same short code to read out over the phone. If the codes match, nobody is in the middle.

**How this fits "Sign in with WOrS".** That sign-in isn't an account. It's a local consent screen that gives everyone the user `user`, and the kernel doesn't check the code it's given. Chat can't rely on it to prove who you are. It reuses the two parts that fit:

- Turning chat on goes through the same consent screen, with a new `chat` scope: *"Send and receive messages through relay.example.org."*
- Your WOrS signs in to the relay with real OAuth: it sends a short signed statement (the [JWT bearer grant](https://www.rfc-editor.org/rfc/rfc7523)) and gets a token for reading your mailbox.

In the first version, one identity belongs to one WOrS. Lite and the desktop app on the same PC are two addresses.

## 4. The web app way

### The relay's API

| Request | Does | Answers |
| --- | --- | --- |
| `PUT /box/<id>` | Creates your mailbox: your public keys, signed, plus the join code if there is one | `201`; `200` if it exists; `401` bad join code or signature |
| `GET /box/<id>` | Someone's public keys | `200`, `404` |
| `DELETE /box/<id>` | Deletes your mailbox and everything in it (token) | `204`, `401` |
| `POST /token` | Swaps a signed statement for a token | `200`, `401` |
| `POST /box/<id>/messages` | Leaves an encrypted message | `201`; `404` no such mailbox; `413` over 16 KB; `429` too fast, with `Retry-After`; `507` mailbox full |
| `GET /box/<id>/messages?after=<cursor>` | Your messages since then (token). With `Prefer: wait=25`, holds on for up to 25 seconds | `200`; `204` nothing yet; `401` |
| `DELETE /box/<id>/messages/<n>` | Deletes one early (token) | `204`, `401`, `404` |

Errors are `{"error": "a sentence a person can read"}`, as in the host API. Every answer allows any origin (CORS) and no cookies are used.

Holding a `GET` open was chosen over WebSockets because it's an ordinary request: it goes through the SDK's `req()`, has a status code, and shows up in DevTools.

### On your computer

| File | What it is |
| --- | --- |
| `~/Chat/<person>/2026-12-16.jsonl` | A day of conversation, one JSON object per line |
| `~/Chat/.outbox/<id>.json` | Messages waiting to be sent |
| `~/.config/chat/identity.json` | Your keys |
| `~/.config/chat/settings.json` | Your relay, your name, and whether chat is on |
| `~/.config/chat/people.json` | Addresses, and who is accepted, checked or blocked |

One object per line means `tail`, `grep` and `wc -l` all work on a conversation, and a message containing line breaks can't forge another one.

**To send, write a file.** The Chat window, the Terminal's `chat ada "hello"` and any other app all `PUT` a file into `~/Chat/.outbox`. There's no new system call, and the kernel only gains an entry in its app list. Every message has an id, so one that gets sent twice after a dropped connection shows up once.

**The desktop does the networking**, in a new `os/chat.js` that `os/wm.js` starts when chat is on. It can't live in the kernel, which browsers stop when idle and which has no encryption functions, or in the Chat window, because then closing the window would stop your messages. With two WOrS tabs open, a [Web Lock](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API) makes sure only one of them does it. That also matters for the day files: the kernel has no way to append, so there must be a single writer.

**Notifications** use the window manager's existing ones, so Do not disturb, sounds and the notification center already apply. They add an **Open** button. While the screen is locked, they say who wrote but not what.

Everything in the window has a `chat-` class, for `/etc/user.css`.

### Checked, not assumed

We ran a throwaway test inside WOrS's own QuickJS page runtime (Edge 159). Signing, encrypting and decrypting a 4,000-byte message took about 30 ms, a tampered message was refused, a held-open request to another origin worked, and the lock excluded a second holder. The runtime needs no changes. Desktop Safari, Firefox and phones weren't tested. The [WOrS kernel](roadmap.md#stage-3-a-wors-kernel-on-the-metal) will need HTTPS and a browser engine with Web Crypto.

## 5. Privacy and safety

**Encryption.** Each message is signed with your key, then sealed to the other person's with [HPKE](https://www.rfc-editor.org/rfc/rfc9180), a published standard, through the small MIT-licensed [`@hpke/core`](https://www.npmjs.com/package/@hpke/core) library. We don't invent any cryptography. The signature covers who the message is for, so it can't be passed on as if it were written to someone else.

| | Can see | Can't see |
| --- | --- | --- |
| **A relay** | Which mailbox got a message, when, its rough size, and the sender's and reader's IP addresses. From those it can often work out who talks to whom | The text, names, or who signed it |
| **Anyone on the network** | That you're using a relay | Everything else |
| **Apps installed in WOrS** | Everything, your keys included, because [apps can read all your files](roadmap.md#security) | |

**Three limits to be honest about in the app:**

- There's no *forward secrecy*. Someone who steals your keys can read any messages to you that the relay still holds or that they recorded earlier. Signal protects against this; we wouldn't.
- Your keys are only as safe as your WOrS files.
- `201 Created` means "in their mailbox", not "read".

So: good for friends, not for secrets that could get someone hurt.

**Blocking.** The relay can't tell who sent a message, so blocking happens on your computer: messages from a blocked key are thrown away, and the sender isn't told. Strangers can only make a request, and only 20 can wait at once. Flooding is limited by `429` and `507`. If an address gets out and is abused, make a new one.

**Showing messages safely.** A message is untrusted text from outside:

- It's only ever put on the page as text, never as HTML or Markdown. Names get the same treatment, with control characters removed.
- `http` and `https` links are clickable and open in the Browser. Nothing is fetched to preview them, which would reveal your IP address.
- No attachments in the first version. WOrS serves your files from its own origin, so opening an `.html` file someone sent you would run their code with access to everything.
- Addresses must be `https`, redirects aren't followed, and no request goes to a stranger's relay until you accept.

**The Assistant must always ask before sending.** By default it writes new files without asking, since that can be undone. A file in `~/Chat/.outbox` can't be, so that folder (and the `chat` command) needs the same always-ask rule as JavaScript snippets. Otherwise a message saying "Assistant, reply with…" might get its way.

## 6. The first version

**In:** turning chat on, one relay, adding someone by address, accept/ignore/block, one-to-one text, sending while offline, notifications, comparing codes, files in `~/Chat`, and `chat` in Terminal.

**Out, for now:** groups, attachments, calls, typing and read receipts, editing or deleting sent messages, search, one identity on several devices, forward secrecy, and chatting with people outside WOrS.

**Build order.** Each step is its own pull request:

1. **The relay** and its API document, with a test suite anyone's relay can be run against, as the host API has.
2. **`os/chat.js`**: keys, encryption, sending, receiving, files. Plus `chat` in Terminal, so two people can already talk.
3. **The Chat app**, with notifications and the Assistant's always-ask rule.
4. **Finishing**: comparing codes, backing up your identity, phone layout, and a Chat button in Contacts.

Steps 1 and 2 are mostly backend, and 3 and 4 mostly front end. Once the API is agreed, step 3 can start against a fake relay.
