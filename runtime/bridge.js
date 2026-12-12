import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import variant from '@jitl/quickjs-singlefile-browser-release-sync';

// This is a browser API adapter, not a security sandbox. Application code and
// callbacks execute in QuickJS; DOM, network and storage operations reach the
// browser through this reference membrane. Never expose it to untrusted code.
let engine;
export async function createVM(bindings = {}, { hostGlobal = globalThis } = {}) {
  engine ||= newQuickJSWASMModuleFromVariant(variant);
  const runtime = (await engine).newRuntime();
  runtime.setMemoryLimit(192 * 1024 * 1024);
  const ctx = runtime.newContext();
  const refs = new Map(), ids = new WeakMap(), callbacks = new Map(), guestIds = new WeakMap();
  let sequence = 1, disposed = false, scheduled = false, draining = false;
  const symbols = Object.getOwnPropertyNames(Symbol).filter(k => typeof Symbol[k] === 'symbol');
  const symbolName = s => symbols.find(k => Symbol[k] === s);
  const ref = value => {
    if (!ids.has(value)) { ids.set(value, sequence); refs.set(sequence++, value); }
    return ids.get(value);
  };
  function encode(value, seen = new Set()) {
    if (value === undefined) return { t: 'undefined' };
    if (typeof value === 'number' && !Number.isFinite(value)) return { t: 'number', v: String(value) };
    if (typeof value === 'bigint') return { t: 'bigint', v: String(value) };
    if (typeof value === 'symbol') return { t: 'symbol', v: symbolName(value), key: Symbol.keyFor(value) ?? value.description };
    if (value === null || typeof value !== 'object' && typeof value !== 'function') return value;
    if (guestIds.has(value)) return { t: 'guest', id: guestIds.get(value) };
    if (value === hostGlobal) return { t: 'global' };
    if (value instanceof ArrayBuffer) return { t: 'buffer', v: Array.from(new Uint8Array(value)) };
    if (ArrayBuffer.isView(value)) return { t: 'view', c: value.constructor.name, v: Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
    if (!seen.has(value) && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype)) {
      seen.add(value);
      return { t: Array.isArray(value) ? 'array' : 'object', v: Object.entries(value).map(([k, v]) => [k, encode(v, seen)]) };
    }
    return { t: 'host', id: ref(value), fn: typeof value === 'function' };
  }
  function decode(value) {
    if (!value || typeof value !== 'object') return value;
    switch (value.t) {
      case 'undefined': return undefined;
      case 'number': return Number(value.v);
      case 'bigint': return BigInt(value.v);
      case 'symbol': return value.v ? Symbol[value.v] : Symbol.for(value.key);
      case 'global': return hostGlobal;
      case 'host': return refs.get(value.id);
      case 'buffer': return new Uint8Array(value.v).buffer;
      case 'view': { const b = new Uint8Array(value.v).buffer; return new globalThis[value.c](b); }
      case 'array': case 'object': {
        const out = value.t === 'array' ? [] : {};
        for (const [k, v] of value.v) Object.defineProperty(out, k, { value: decode(v), enumerable: true, writable: true, configurable: true });
        return out;
      }
      case 'guest': {
        if (!callbacks.has(value.id)) {
          // Guest objects are passed by value except functions and exotic objects.
          // Functions retain identity, which is required by removeEventListener.
          const invoke = (op, args) => callGuest(op, value.id, args);
          const target = value.fn ? function(...args) { return invoke('apply', [this, args]); } : {};
          const proxy = new Proxy(target, {
            get: (_, key) => invoke('get', [key]),
            set: (_, key, v) => invoke('set', [key, v]),
          });
          callbacks.set(value.id, proxy); guestIds.set(proxy, value.id);
        }
        return callbacks.get(value.id);
      }
      default: throw new Error(`Unknown bridge value: ${value.t}`);
    }
  }
  function pump() {
    if (disposed || draining) return;
    draining = true;
    try {
      const result = runtime.executePendingJobs(1024);
      if (result.error) { const error = ctx.dump(result.error); result.error.dispose(); console.error('QuickJS job:', error); }
      if (runtime.hasPendingJob()) schedule();
    } finally { draining = false; }
  }
  function schedule() {
    if (!scheduled && !disposed) {
      scheduled = true;
      queueMicrotask(() => { scheduled = false; pump(); });
    }
  }
  function callGuest(op, id, args) {
    if (disposed) return undefined;
    const payload = ctx.newString(JSON.stringify(args.map(x => encode(x))));
    let result;
    try {
      const fn = ctx.getProp(ctx.global, '__worsGuest');
      const operation = ctx.newString(op), handle = ctx.newNumber(id);
      try { result = ctx.callFunction(fn, ctx.undefined, operation, handle, payload); }
      finally { fn.dispose(); operation.dispose(); handle.dispose(); }
      if (result.error) { const e = ctx.dump(result.error); result.error.dispose(); throw new Error(e?.message || String(e)); }
      try { return decode(JSON.parse(ctx.getString(result.value))); }
      finally { result.value.dispose(); }
    } finally { payload.dispose(); schedule(); }
  }
  const host = ctx.newFunction('__worsHost', (operation, payload) => {
    try {
      const op = ctx.getString(operation), data = JSON.parse(ctx.getString(payload));
      const target = refs.get(data.id), args = (data.args || []).map(decode);
      let value;
      switch (op) {
        case 'get': value = Reflect.get(target, args[0]); break;
        case 'set': value = Reflect.set(target, args[0], args[1]); break;
        case 'has': value = Reflect.has(target, args[0]); break;
        case 'keys': value = Reflect.ownKeys(target); break;
        case 'delete': value = Reflect.deleteProperty(target, args[0]); break;
        case 'apply': value = Reflect.apply(target, args[0], args[1]); break;
        case 'construct': value = Reflect.construct(target, args[0]); break;
        default: throw new Error(`Unknown bridge operation: ${op}`);
      }
      return ctx.newString(JSON.stringify({ value: encode(value) }));
    } catch (error) {
      return ctx.newString(JSON.stringify({ error: { name: error.name, message: error.message } }));
    } finally { schedule(); }
  });
  ctx.setProp(ctx.global, '__worsHost', host); host.dispose();
  const guestSource = `(${installGuest.toString()})(${JSON.stringify(symbols)});`;
  function evaluate(source, filename = 'wors.js') {
    const result = ctx.evalCode(source, filename);
    if (result.error) { const error = ctx.dump(result.error); result.error.dispose(); throw new Error(error?.stack || error?.message || String(error)); }
    result.value.dispose(); schedule();
  }
  evaluate(guestSource, 'wors:browser-bridge');
  const globals = { ...bindings };
  for (const [name, value] of Object.entries(globals)) {
    // Exposed objects must be references even when a host adapter is a plain object.
    const descriptor = value && (typeof value === 'object' || typeof value === 'function')
      ? { t: 'host', id: ref(value), fn: typeof value === 'function' } : encode(value);
    evaluate(`globalThis[${JSON.stringify(name)}] = __worsDecode(${JSON.stringify(descriptor)});`);
  }
  evaluate(`globalThis.window = globalThis.self = globalThis;`);
  return {
    evaluate,
    // Tests and diagnostics only; the actual VM remains private to this adapter.
    read(expression) { const r = ctx.evalCode(`JSON.stringify(${expression})`); try { return JSON.parse(ctx.getString(ctx.unwrapResult(r))); } finally { if (r.value?.alive) r.value.dispose(); } },
    dispose() { if (disposed) return; disposed = true; callbacks.clear(); refs.clear(); ctx.dispose(); runtime.dispose(); },
  };
}

function installGuest(symbols) {
  const refs = new Map(), ids = new WeakMap(), hosts = new Map(), hostIds = new WeakMap();
  let sequence = 1;
  const sym = s => symbols.find(k => Symbol[k] === s);
  function encode(v, seen = new Set()) {
    if (v === undefined) return { t: 'undefined' };
    if (typeof v === 'number' && !Number.isFinite(v)) return { t: 'number', v: String(v) };
    if (typeof v === 'bigint') return { t: 'bigint', v: String(v) };
    if (typeof v === 'symbol') return { t: 'symbol', v: sym(v), key: Symbol.keyFor(v) ?? v.description };
    if (v === null || typeof v !== 'object' && typeof v !== 'function') return v;
    if (v === globalThis) return { t: 'global' };
    if (hostIds.has(v)) return { t: 'host', id: hostIds.get(v) };
    if (v instanceof ArrayBuffer) return { t: 'buffer', v: Array.from(new Uint8Array(v)) };
    if (ArrayBuffer.isView(v)) return { t: 'view', c: v.constructor.name, v: Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    if (!seen.has(v) && (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype)) {
      seen.add(v);
      return { t: Array.isArray(v) ? 'array' : 'object', v: Object.entries(v).map(([k, x]) => [k, encode(x, seen)]) };
    }
    if (!ids.has(v)) { ids.set(v, sequence); refs.set(sequence++, v); }
    return { t: 'guest', id: ids.get(v), fn: typeof v === 'function' };
  }
  function request(op, id, args) {
    const result = JSON.parse(__worsHost(op, JSON.stringify({ id, args: args.map(v => encode(v)) })));
    if (result.error) { const e = new Error(result.error.message); e.name = result.error.name; throw e; }
    return decode(result.value);
  }
  function decode(v) {
    if (!v || typeof v !== 'object') return v;
    switch (v.t) {
      case 'undefined': return undefined;
      case 'number': return Number(v.v);
      case 'bigint': return BigInt(v.v);
      case 'symbol': return v.v ? Symbol[v.v] : Symbol.for(v.key);
      case 'global': return globalThis;
      case 'guest': return refs.get(v.id);
      case 'buffer': return new Uint8Array(v.v).buffer;
      case 'view': return new globalThis[v.c](new Uint8Array(v.v).buffer);
      case 'array': case 'object': {
        const out = v.t === 'array' ? [] : {};
        for (const [k, x] of v.v) Object.defineProperty(out, k, { value: decode(x), enumerable: true, writable: true, configurable: true });
        return out;
      }
      case 'host': {
        if (!hosts.has(v.id)) {
          const target = v.fn ? function() {}.bind(null) : {};
          const proxy = new Proxy(target, {
            get: (_, k) => request('get', v.id, [k]),
            set: (_, k, x) => request('set', v.id, [k, x]),
            has: (_, k) => request('has', v.id, [k]),
            deleteProperty: (_, k) => request('delete', v.id, [k]),
            apply: (_, self, args) => request('apply', v.id, [self, args]),
            construct: (_, args) => request('construct', v.id, [args]),
            ownKeys: () => request('keys', v.id, []),
            getOwnPropertyDescriptor: (_, k) => ({ configurable: true, enumerable: true, writable: true, value: request('get', v.id, [k]) }),
          });
          hosts.set(v.id, proxy); hostIds.set(proxy, v.id);
        }
        return hosts.get(v.id);
      }
      default: throw new Error('Unknown bridge value: ' + v.t);
    }
  }
  globalThis.__worsDecode = decode;
  globalThis.__worsGuest = (op, id, payload) => {
    const target = refs.get(id), args = JSON.parse(payload).map(decode);
    let value;
    if (op === 'apply') value = Reflect.apply(target, args[0], args[1]);
    else if (op === 'get') value = Reflect.get(target, args[0]);
    else if (op === 'set') value = Reflect.set(target, args[0], args[1]);
    else throw new Error('Unknown guest operation: ' + op);
    return JSON.stringify(encode(value));
  };
}
