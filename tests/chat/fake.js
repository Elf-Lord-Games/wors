// A pretend network, and a backend for it. As text messages (`sms: true`) it has
// the awkward habits a real one would: no encryption, no accept step, sends that
// can't be safely repeated, long texts in parts and delivery reports that come later.
import { problem } from '../../os/chat/store.js';

export function fakeNetwork({ sms = false } = {}) {
  const net = { boxes: new Map(), listeners: new Map(), sends: 0, next: null };
  net.deliver = async (to, ev) => {
    const on = net.listeners.get(to);
    // It stays in the box until the receiver says it's saved.
    if (!on || (await on(ev)) === false) net.boxes.set(to, [...(net.boxes.get(to) || []), ev]);
  };
  net.report = (from, ev) => net.listeners.get(from)?.({ type: 'state', ...ev });
  const scheme = sms ? 'sms:' : 'fake:';
  net.backend = {
    name: sms ? 'Text messages' : 'Fake', schemes: [scheme], retrySafe: !sms,
    available: () => ({ ok: true }),
    parse(address) { const key = String(address).trim().replace(scheme, ''); if (!/^[+\w-]+$/.test(key)) throw problem(400, 'not an address'); return { key, address: scheme + key, short: key }; },
    setUp: (answers) => ({ me: answers.me, created: new Date().toISOString() }),
    address: (account) => scheme + account.me,
    describe: () => ({ encrypted: !sms, accepts: !sms, receipts: sms, seenBy: sms ? 'Phone companies can read these.' : 'Nobody else.' }),
    measure: (text) => ({ fits: text.length > 0 && text.length <= 10000, parts: sms ? Math.ceil(text.length / 160) : 1 }),
    code: (account, address) => [account.me, address.replace(scheme, '')].sort().join(' '),
    async send(account, message) {
      net.sends++;
      const how = net.next; net.next = null;
      if (how?.before) await how.before();
      if (how?.result) return how.result;
      await net.deliver(message.to.replace(scheme, ''), { type: 'message', id: message.id, from: account.me, address: scheme + account.me, short: account.me, text: message.text, at: message.at, encrypted: !sms });
      return { state: 'sent', status: sms ? 202 : 201, ref: `ref-${message.id}` };
    },
    async receive(account, io) {
      const had = net.boxes.get(account.me) || [];
      net.boxes.delete(account.me);
      net.listeners.set(account.me, (ev) => io.on(ev));
      io.on({ type: 'connection', connected: 1, total: 1, servers: [{ url: `${scheme}//network`, status: 101, statusText: 'Switching Protocols' }] });
      for (const ev of had) await net.deliver(account.me, ev);
      await new Promise((resolve) => { if (io.signal.aborted) resolve(); else io.signal.addEventListener('abort', resolve); });
      net.listeners.delete(account.me);
    },
  };
  return net;
}
