# Chat: the design

**Status: the first version is built, with Nostr only.** The other backends are still plans. [What building it changed](#what-building-it-changed) lists where this design turned out to be wrong.

Chat is for people messaging each other from WOrS. (Talking to an AI is the [Assistant](../README.md#the-assistant)'s job.)

## The short version

The Chat app doesn't care how messages travel. That's the job of a **backend**: a small module that knows how to send and receive one kind of message. The window, the files and the notifications are the same for all of them.

| Order | Backend | Why | Who runs the servers |
| --- | --- | --- | --- |
| 1 | **Nostr** | You can start with no account, and nobody in this project hosts anything | Volunteers and companies, today |
| 2 | **WOrS relay** | The most private option here, for people willing to run a small server | You, or a friend |
| 3 | **Matrix** | Reaches many people outside WOrS | matrix.org and others, with an account |
| Later | **Text messages** | When WOrS boots on a phone | Your phone company |

Chat is off until you turn it on, and contacts nobody before then.

![The Chat app: people on the left, an encrypted conversation with Ada over Nostr on the right, and each sent message showing a status code](chat-mockup.png)

The mockups are [`chat-mockup.html`](chat-mockup.html), drawn with WOrS's real `os/theme.css`.

## 1. Getting a message across

WOrS's kernel is a service worker. It can't listen for connections, and browsers stop it when it's idle. Two people are also rarely online at the same moment. So something that's always on has to hold the message in between, and it can't depend on us running it.

### First: Nostr

[Nostr](https://github.com/nostr-protocol/nips) is an open protocol with many public servers, called relays. You are a key pair. Your WOrS makes the keys, with no sign-up, and uses any relays you like. It also connects to the relays of people you write to. Its [private messages](https://github.com/nostr-protocol/nips/blob/master/17.md) are encrypted on your computer and hide the sender from the relay. Other Nostr apps understand them, so the other person doesn't have to use WOrS.

The weak points:

- **Anyone can see that a key is receiving messages, and when.** Most relays we tried hand encrypted messages to whoever asks. The text and sender stay hidden. Chat therefore makes a fresh key used for nothing else, and prefers relays that only show you your own messages.
  **Decided (16 December 2026):** this is acceptable for the first version. Chat has to say so on the screen where you turn it on, before it contacts anything.
- **Relays promise nothing.** They can drop messages or disappear, and one of the biggest answered `503` on the day we tested. So Chat uses at least two.

### Then: the WOrS relay

This is one JavaScript file that anyone can run, with `npx wors relay` or on Cloudflare Workers. It speaks plain HTTP. It carries **the same encrypted messages with the same keys** as Nostr, so there's only one kind of encryption to get right, and switching doesn't change who you are.

Compared with a public relay, it only shows a mailbox to its owner, deletes messages after 30 days, and can require a join code. None exists today, and WOrS never assumes one does. You can also host your own Nostr relay with existing software, so this is worth building only once somebody wants to run it.

### Then: Matrix

[Matrix](https://matrix.org) is mature, with phone apps, groups and several devices per person. It comes third because it's the most work:

- Everyone needs an account on somebody's server.
- Its [encryption library](https://www.npmjs.com/package/@matrix-org/matrix-sdk-crypto-wasm) is about 6 MB of WebAssembly. It would run beside QuickJS, as WASI programs do.
- It has devices to verify and keys to back up, which Chat would need screens for.

Sign-in fits WOrS well, though: it's real OAuth. matrix.org lets a web app register itself and answers requests from any origin, so no server of ours is needed. Its sign-in page refuses to be framed, so it opens in a tab.

### Ruled out

| Option | Why not |
| --- | --- |
| **[ntfy](https://docs.ntfy.sh/publish/#limitations)** | Built for notifications: 4,096 bytes a message, 250 a day, and kept for 12 hours by default |
| **WebRTC** | Both people must be online, and a server still has to introduce them. Maybe later, for calls |
| **Web Push** | Depends on each browser maker's push service. Google's didn't allow a web page to post to it when we tried |
| **ActivityPub** | Needs a server per user or an account on one, and [encryption is still a draft](https://swicg.github.io/activitypub-e2ee/mls) |

## 2. How the backends differ

| | Nostr | WOrS relay | Matrix | Text messages |
| --- | --- | --- | --- | --- |
| **Encrypted** | Always | Always | Usually; some rooms aren't | **Never** |
| **The server sees** | Who receives, when, size, IP addresses | The same | Who talks to whom, when, IP addresses | Everything, text included |
| **Strangers see** | On many relays: who receives, and when | Nothing | Usually nothing | Nothing |
| **If your keys are stolen** | Old messages can be read, if someone kept them. [Signal-style encryption](#9-signal-style-encryption) would stop that | The same | Better protected | There are no keys |
| **While you're offline** | Held, but nobody promises how long | Held for 30 days | Held by your server | Held by the phone company for a while |
| **Sender is who they say** | Yes, by key | Yes, by key | Yes, once verified | No, numbers can be faked |
| **Says it was delivered** | No | No | When they've read it, if they share that | Sometimes |

In every case, [apps installed in WOrS can read all your files](roadmap.md#security), and that includes chats and keys. Nostr's own [list of limits](https://github.com/nostr-protocol/nips/blob/master/44.md#limitations) says to use a specialised app for high-risk situations, and Chat should say so too: good for friends, not for secrets that could get someone hurt.

**The window never lets you guess.** Every conversation shows its backend and whether it's encrypted, in words. An unencrypted one also has a bar above the message box and a different Send button:

![A text message conversation, with a bar reading "Not encrypted. Phone companies can read these messages."](chat-mockup-sms.png)

**Chat never switches backend by itself.** If Ada is on Nostr and also has a phone number, those are two conversations. A message that can't go out encrypted waits. It doesn't quietly become a text.

## 3. The backend interface

A backend is one object with this shape. It knows nothing about windows, files or notifications. Where it comes from is [below](#where-a-backend-comes-from).

```js
{
  name: 'Nostr',
  schemes: ['nostr:'],              // the addresses it handles
  retrySafe: true,                  // is sending the same message again harmless?
  available(hostInfo) {},           // can it work on this machine?
  setUp(answers) {},                // makes an account. Contacts nobody
  address(account) {},              // the address to give people
  parse(address) {},                // -> { key, address, short }. One key is one person
  code(account, address) {},        // the code two people compare
  describe(account, conversation) {},
    // -> { encrypted, accepts, receipts, seenBy: 'a sentence for people' }
  measure(text) {},                 // -> { fits, parts }
  send(account, message, io) {},    // -> { state, status, ref }
  receive(account, io) {},          // runs until stopped, calling io.on(event)
}
```

`io` gives it `fetch`, `WebSocket`, a place to keep its own state, and a signal to stop. It reports four events: a **message**, a change of **state**, a message it **refused**, and its **connection**.

Some rules come from how different these networks are:

- **Addresses are URLs, and the scheme picks the backend:** `nostr:nprofile1…`, `https://relay.example.org/box/…`, `matrix:u/ada:example.org`, `sms:+15550100`.
- **Encryption belongs to a conversation**, not to a backend, because Matrix has both kinds.
- **A conversation has a list of people**, even though the first version only allows one.
- **A message counts as received only once it's saved.** `io.on()` finishes after the file is written, and only then may the backend delete its copy. If it answers `false`, the message stays on the server for later.
- **A sent message is** `waiting`, `sent`, `delivered`, `read`, `failed` or **`unknown`**, each with a status code. Backends without HTTP translate: a Nostr relay's `rate-limited:` becomes `429`.
- **Only the backend says whether a retry is safe.** Nostr, the WOrS relay and Matrix recognise a repeat. SMS doesn't, so an `unknown` text is never sent again unless you ask. If WOrS stops halfway through sending one, that's `unknown` too.

### Where a backend comes from

WOrS doesn't ship one. Turning Chat on installs it from npm, with the same installer as `npm install`, into `/node_modules`.

[`os/chat/catalog.js`](../os/chat/catalog.js) lists each backend's package, one exact version, its size and its sha512. Nostr's is [`nostr-tools`](https://www.npmjs.com/package/nostr-tools), which does the encryption and the addresses. WOrS's own part, `os/chat/nostr.js`, decides which checks are made on a message. It stays in the repo, as a small download of its own.

1. **You see it first.** The screen names the package, version, size, the registry and the relays. Nothing is contacted until you agree, and if any of it changes in between, the answer is `409` and you're asked again.
2. **It's checked twice.** The download has to match the registry's sha512 and ours. The registry's alone wouldn't help if someone took over the package, because they'd publish a matching one. The package has to come from the registry you were shown.
3. **It runs from your files.** The one file that runs is checked again each time Chat starts, so a changed copy is never used. After the install, nothing more is fetched from npm.
4. **It's updated only if you say so.** A new version of WOrS can list a newer package and still accept the old one. Then **My address** offers the update. If the old one isn't safe to keep, WOrS stops listing it, and Chat waits for you.

When it can't be used, Chat says why. Conversations stay readable, and new messages wait:

| Status | Meaning |
| --- | --- |
| `503 Service Unavailable` | You're offline, or the registry is down |
| `404 Not Found` | That version is gone from the registry |
| `422 Unprocessable Content` | It isn't the copy WOrS checked. It isn't installed, or isn't run |
| `424 Failed Dependency` | The package was removed. **Install it…** puts it back |
| `426 Upgrade Required` | Another version is installed |

**The whole package has to be one script**, because QuickJS, which runs WOrS's pages, can't import modules. `nostr-tools` ships one with everything inside, so there are no dependencies to install or pin. If a package did need some, the installer would refuse any that weren't pinned as well.

**The risk:** an installed backend can do anything WOrS can. It can read your files and your chat keys, like every app. The checks prove it's the copy we tested. They don't prove that copy is safe, so someone has to read what changed before a version goes in the catalog. `node scripts/chat-backend.mjs <package>@<version> <file>` prints the entry.

**A whole backend can be a package too.** If a package's script exports the shape above, it needs only a catalog entry, and nothing in `os/chat/`. `nostr.js` could move out that way later. The [Signal-style library](#9-signal-style-encryption) also ships as one script, so it could be installed the same way, with a small part of ours like `nostr.js`.

### Does it hold text messages?

On paper, yes. This is only a check, not a design:

| Text messages have… | Where it goes |
| --- | --- |
| Phone numbers | `sms:` addresses |
| No encryption | `describe()` says so, and the window shows the bar |
| No accept step | `accepts: false`. Unknown numbers are listed under "New", and can be blocked |
| Delivery reports, sometimes minutes later | A `state` event that names the earlier message |
| Long messages sent in parts, each possibly costing money | `measure()` gives the count, shown as "2 texts". The backend splits and joins them |
| Sends that [time out but arrive anyway](https://gitlab.freedesktop.org/mobile-broadband/ModemManager/-/issues/328) | `unknown` |
| Pictures and groups (MMS) | Groups fit the list of people. Attachments need a new field, and safe handling first |

The modem would be reached through new `/_host` endpoints, with an `sms` flag in `_host/info`. The host has to keep each text until WOrS has saved it. Everywhere else, `available()` says no and the option doesn't appear.

## 4. Lite, desktop and bare metal

Nostr, the WOrS relay and Matrix need only a browser, so they work in all three. None needs native code. While WOrS is closed nothing is received, and waiting messages arrive at the next start.

| | What's different |
| --- | --- |
| **WOrS Lite** | Works while the tab is open. Servers must be secure (`wss:` or `https:`). Clearing the site's data deletes your keys, so back them up |
| **Desktop app** | Works while the app is open. Notifications appear inside WOrS, not in Windows or macOS |
| **Bare metal** | If files are only in memory, your keys vanish at power-off. Chat says so (`507 Insufficient Storage`) and offers Settings > Storage first. The backend goes too, so each start needs a network, and your agreement, to install it again |

When chat can't work, the window says why. Not turned on: what chat is, what others can see, and a button. Offline: `503`, with old messages readable and new ones waiting. Turning Chat on for the first time needs a network, on bare metal too. Without one it says `503`, keeps what you picked, and you can try again.

## 5. Who you are

**Turning it on.** You choose a backend. For Nostr, Chat shows a short list of public relays, says what they can see, and you pick. Nothing is contacted before that. The list is a file in the repo, like the App Store's catalog, checked before each release. Then Chat makes your keys and shows your address to copy.

**Adding someone takes one paste:** their address, and a first message. Their address contains their key, so a relay can't swap in someone else's. On their side, a message from a new key waits under **Wants to chat** until they accept, ignore or block. You name people yourself, because a name in a message is only a claim. **Compare codes** gives both of you the same short code to read out over the phone.

**"Sign in with WOrS" isn't an account.** It's a local consent screen where everyone is `user`, so Chat can't use it to prove who you are. It does use the screen: turning chat on asks for a new `chat` scope, which names the servers it will contact, and an `install` scope, which names the package.

At first, one identity belongs to one WOrS. Lite and the desktop app on the same PC are two addresses.

## 6. The web app way

| File | What it is |
| --- | --- |
| `~/Chat/nostr/ada/2026-12-16.jsonl` | A day of one conversation: a JSON object per line, each saying whether it was encrypted |
| `~/Chat/.outbox/<id>.json` | Messages waiting to be sent |
| `~/.config/chat/nostr.json` | One backend's account: keys and servers |
| `~/.config/chat/people.json` | Addresses, and who is accepted, checked or blocked |
| `~/Chat/.status.json` | What the service is doing: relays, and the last answer from one |
| `~/Chat/.state/nostr.json` | Which messages have been seen already |

One object per line means `tail`, `grep` and `wc -l` work on a conversation, and a message with line breaks can't forge another.

**To send, write a file.** The window, the Terminal's `chat ada "hello"` and any other app all `PUT` into `~/Chat/.outbox`. If Ada is on two backends, `chat` answers `300 Multiple Choices`. There's no new system call: the kernel only gains an entry in its app list.

**The desktop does the networking**, in a new `os/chat.js` that `os/wm.js` starts when chat is on. The kernel can't, because browsers stop it when it's idle. The Chat window can't, because closing it would stop your messages. With two WOrS tabs open, a [Web Lock](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API) makes sure only one does the work, and a second one makes sure only one window changes a file at a time.

**Notifications** are the window manager's, so Do not disturb, sounds and the notification center already apply. While the screen is locked they say who wrote, not what.

Everything in the window has a `chat-` class, for `/etc/user.css`.

### The WOrS relay's API

| Request | Answers |
| --- | --- |
| `PUT /box/<key>`: create your mailbox, with a join code if needed | `201`; `200` if it exists; `401` |
| `POST /box/<key>/messages`: leave a message | `201`; `404` no such mailbox; `413`; `429`; `507` full |
| `GET /box/<key>/messages?after=<cursor>`: read yours. `Prefer: wait=25` holds on until one arrives | `200`; `204` nothing yet; `401` |
| `DELETE /box/<key>` or `…/messages/<id>` | `204`; `401`; `404` |

Owners prove themselves by signing each request with their key, using Nostr's [HTTP auth](https://github.com/nostr-protocol/nips/blob/master/98.md).

## 7. Safety

- **Messages are only ever shown as text**, never as HTML or Markdown. `http` and `https` links open in the Browser, and nothing is fetched to preview them.
- **Other people can't point WOrS at your own network.** Their address or relay list can only name public `wss:` servers, and only four of them count.
- **No attachments at first.** WOrS serves your files from its own origin, so opening an `.html` file someone sent would run their code with access to everything.
- **Blocking happens on your computer**, since a relay can't tell who sent a message. The sender isn't told. At most 20 strangers can wait at once. If an address is abused, make a new one.
- **The Assistant must always ask before sending.** By default it writes new files without asking, because that can be undone. A file in `~/Chat/.outbox` can't be. So that folder and the `chat` command always ask, as JavaScript snippets do, or a message saying "Assistant, reply with…" might get its way. It also asks before touching `~/.config/chat`, because reading your key would send it to whoever runs the AI model. This can't cover everything: if you set the Assistant to ask about nothing, a script it writes and runs could still send.

## 8. The first version

**In:** the interface, the Nostr backend, one-to-one text, accept/ignore/block, sending while offline, notifications, comparing codes, files in `~/Chat`, and `chat` in Terminal.

**Out:** the other backends, groups, attachments, calls, read receipts, editing, search, and one identity on several devices.

The fake backend in `tests/chat` can pretend to be SMS, so the awkward rules are tested from the start, and every backend has to pass the same suite.

Next come the WOrS relay, if someone wants to run one, then Matrix, then text messages.

## What building it changed

- **The interface grew** `parse`, `address`, `code` and `retrySafe`. `receive` lost its `cursor`, because each backend has to remember more than a position. A request isn't an event of its own: it's a message from someone you don't know, and deciding that is the service's job.
- **Turning Chat on publishes something.** Your relays get a public record of your key and which relays you use. Other Nostr apps need it to write to you. The screen where you turn it on says so.
- **Chat doesn't send a copy to yourself**, though Nostr suggests it. Copies are for having one identity on several devices, which isn't supported yet, and each would show strangers when you send.
- **Sending uses separate connections from reading.** On a shared one, a relay could tell that whoever reads your mailbox also wrote the message. It still sees the same IP address for both.
- **Messages carry milliseconds.** Nostr's dates are whole seconds, so a quick answer could appear above its question.
- **Chat's code is a download of its own, and its cryptography isn't in WOrS at all.** Together they nearly doubled the desktop's script, for everyone. Now the desktop only checks whether Chat is set up, and fetches its part (55 KB) if it is. The cryptography comes [from npm](#where-a-backend-comes-from). Tests keep it that way.
- **Ignoring isn't blocking.** Ignoring deletes the request, and they can ask again. Blocking is for good.
- **A message can be up to 10,000 bytes**, because it's encrypted twice and relays usually stop at 64 KB.
- **Group messages from other Nostr apps are refused**, with a `415` in the status bar, rather than shown as if only you could read them.

## 9. Signal-style encryption

**Status: a proposal, waiting for the owner.** Nothing here is built.

**The question:** can Chat use the Signal protocol? Yes, its kind of encryption. That doesn't mean messaging people on the Signal app: Signal is a closed network, and Chat can't reach it.

**The recommendation: not yet.** The library that fits best is young and nobody independent has checked it. What it protects is also narrower than it sounds. If you want it sooner, it should be a choice for each conversation, marked experimental, with today's encryption staying the default.

### What it would protect

Today one long-lived key opens every message you've ever been sent. With Signal's Double Ratchet, the keys change as you talk and the old ones are deleted.

| What happens | Today | With a ratchet |
| --- | --- | --- |
| Someone recorded your encrypted messages, and later gets your key (from a key backup, say) | They can read everything sent to you | Old messages stay locked |
| Someone gets into your WOrS, or an app you installed is hostile | They can read `~/Chat` | **The same** |
| Someone has your key and pretends to be you | They can | **The same** |
| Strangers on a public relay | See that your key is receiving messages | See messages, but not who they're for |

The second row is the big one. Chat keeps conversations as readable files, because that's how WOrS works, so the ratchet only protects copies held by *other* people. Deleting messages after a while would help there, with or without a ratchet.

### The options

| | Licence | Independent audit | Size | Verdict |
| --- | --- | --- | --- | --- |
| [**nostr-double-ratchet**](https://github.com/irislib/nostr-double-ratchet) 0.0.191 | MIT | **None found** | About 140 KB | **Best fit.** Uses the relays and keys we have |
| [**vodozemac**](https://github.com/matrix-org/vodozemac), Matrix's ratchet | Apache-2.0 | [Yes, in 2022](https://leastauthority.com/blog/audit-of-matrix-vodozemac/), for the Rust code | 400 to 450 KB of WebAssembly | Best checked, but we'd design how it travels over Nostr, and only WOrS would understand it |
| [**Marmot**](https://github.com/marmot-protocol/marmot), group encryption (MLS) over Nostr | MIT | [Yes, in March 2026](https://leastauthority.com/blog/audit-of-white-noise-marmot-development-kit-mdk/), for the Rust version only | Not measured | Look again for groups. The [JavaScript version](https://github.com/marmot-protocol/marmot-ts) calls itself alpha and unaudited |
| [**libsignal**](https://www.npmjs.com/package/@signalapp/libsignal-client), Signal's own | AGPL-3.0 | Not checked | Not measured | Its licence doesn't fit WOrS, which is MIT |

Two warnings about audits. The one for Marmot found several critical bugs, including ways to pretend to be someone else. Those were fixed or judged harmless, but an unaudited library may well have some too. And vodozemac's browser packages are made by other people, outside its audit.

**What nostr-double-ratchet really is.** Its ratchet follows Signal's, with encrypted headers. Its **handshake doesn't**: it isn't X3DH or PQXDH. You publish an invite, and the other person combines one key from it with a new one of their own. Two things follow:

- With a public invite, whoever gets your saved invite key and your main key can read the first messages of a conversation, up to your first reply. We tested this. Single-use invites avoid it, once the key is deleted.
- It doesn't protect against future quantum computers. Nor does vodozemac's handshake. Signal's newer one does.

**Who else could read it:** the Iris apps, and WOrS. Nostr has no agreed standard for this, only [an open proposal](https://github.com/nostr-protocol/nips/pull/1813). Today's encryption (NIP-17) is a standard that many Nostr apps read. The library has had breaking changes, and warns of more.

### How it would work

**Starting.** People still meet the way they do now. Once both have accepted, either can press **Protect old messages**. Chat sends a single-use invite inside an ordinary encrypted message, so nothing new is published, and the other person's WOrS accepts it and answers straight away, because whoever accepts has to speak first. Until then, the conversation stays as it was and says so. Using Iris's public invites could come later.

**Showing it.** The line under the name always says which encryption is in use:

- `Nostr, encrypted.`
- `Nostr, encrypted. Old messages stay locked if your key is stolen.`

**No silent step back.** Once a conversation has changed over, it's recorded, and Chat never sends with the old encryption there. If a message can't go, it waits and says why. One that *arrives* the old way is shown with a warning on it. Going back takes a button and a yes.

**Comparing codes** still works, and still proves the same thing: whose key it is.

### What has to be saved, and when

A ratchet has state that changes with every message, so a crash at the wrong moment matters. We tested the library without any relays:

| What we tried | What happened |
| --- | --- |
| Messages out of order, or twice | Fine |
| A crash after sending but before saving, then a different message | **The second message vanished.** No error on either side |
| Restoring an old copy of the state | **Messages vanished in both directions.** No error on either side |

So the rules are:

1. **Sending:** write the new state and the finished encrypted message to one file, together. Then send. A retry sends those same bytes, and never encrypts again.
2. **Receiving:** write the new state and the decrypted message to one file, together. Then add it to the day's log, skipping it if it's already there. Only then does it count as received.
3. **Two tabs:** only the one holding the lock touches this state, as now. The window and `chat` only write to the outbox.
4. **Backups leave the state out.** An old copy is worse than none.
5. **When the state is gone** (a restored backup, cleared site data), Chat can't just carry on, and the other person gets no error. The restored WOrS sends a new invite. The other side shows "Ada's WOrS started over", and asks before using it, because a thief with Ada's key could send the same thing. Messages sent in between are lost, and Chat says so.
6. **Where files are only in memory**, as on a live USB without storage, the choice isn't offered (`507 Insufficient Storage`).

The state would live in `~/.config/chat/ratchet/`. Other apps can read that too.

### What it changes elsewhere

- **Size:** WOrS itself wouldn't grow much, because the library would be installed from npm, like `nostr-tools`. Its ready-made script is about 320 KB, partly a second copy of maths code that `nostr-tools` has too. Bundled without that copy it added about 140 KB, but WOrS would have to ship that itself.
- **The interface:** small. Encryption already belongs to a conversation, not a backend. `describe()` would name the kind, and a backend needs a way to save its state and a message together.
- **The WOrS relay:** it still works, because it stores messages without looking inside. But ratchet messages don't name who they're for, so the sender has to say which mailbox. The relay knows that already. It would carry two kinds of encryption, not one.
- **Public relays:** ratchet messages are a different kind (1060). Whether relays accept them is **untested**, above all ones like `auth.nostr1.com` that only show you your own messages.

### To decide

1. **Wait (recommended).** Keep today's encryption. Look again when the library has been audited, or when Chat gets groups. Deleting old messages automatically would protect more people sooner.
2. **Build it now, as an experiment.** Off by default, for each conversation, labelled as unaudited.

We won't write our own cryptography either way.

## What was tested

The tests run two or more WOrSes against small relays on the same computer. They cover asking and accepting, both directions, tampering, forged senders, duplicates, relays going down, blocking, and messages that arrive while WOrS is closed. Nostr's encryption is checked against all its [published test vectors](https://github.com/nostr-protocol/nips/blob/master/44.md). They also cover installing the backend, being offline, a package that isn't the pinned one, one that was removed, and one that was changed on disk. The browser they use can't reach the internet.

Before that, throwaway tests on 16 December 2026, inside WOrS's own QuickJS page runtime (Edge 159), found:

- **Nostr's encryption is fast enough.** With [`nostr-tools`](https://www.npmjs.com/package/nostr-tools), about 58 KB, encrypting a short message took about 35 ms and decrypting one about 20 ms.
- **Public relays can be reached from WOrS.** Of six, four let anyone read encrypted messages (`nos.lol`, `relay.primal.net`, `nostr.mom`, `offchain.pub`), `auth.nostr1.com` asked us to sign in first, and `relay.damus.io` answered `503`.
- **A request held open across origins, and the lock, both work.**

**Not tested:** sending a message through a public relay, or with another Nostr app. Nor installing from the real npm registry: the tests fake it, and install the published package from a copy on disk. Nor Matrix beyond its sign-in answers, Firefox, Safari, phones, the desktop app and bare metal.

For [Signal-style encryption](#9-signal-style-encryption), we ran `nostr-double-ratchet` 0.0.191 in Node with made-up keys and no relays, read its ratchet and handshake code, and measured it. We haven't run it in QuickJS or tried it with Iris.
