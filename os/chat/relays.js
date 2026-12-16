/*
 * The Nostr relays Chat suggests. Nobody here runs them, and none is contacted
 * until you pick it and turn Chat on. Check the list before each release: does
 * each still answer, and is `private` still true?
 *
 * private: it only shows a person's messages to that person (NIP-42), so a
 * stranger can't watch when your key receives something.
 */
export default [
  { url: 'wss://auth.nostr1.com', private: true, pick: true },
  { url: 'wss://nos.lol', private: false, pick: true },
  { url: 'wss://relay.primal.net', private: false, pick: false },
  { url: 'wss://nostr.mom', private: false, pick: false },
];
