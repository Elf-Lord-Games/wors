/*
 * The ways a message can travel. Each is one file with the same shape, which
 * docs/chat.md describes and tests/chat-contract.js checks. A backend knows
 * nothing about windows, files or notifications.
 */
import nostr from './nostr.js';

export default { nostr };
