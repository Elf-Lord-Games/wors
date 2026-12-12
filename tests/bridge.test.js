import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../runtime/bridge.js';

test('QuickJS executes guest code with live host references, callbacks and binary promises', async () => {
  class Node { constructor() { this.textContent = ''; } append(s) { this.textContent += s; } }
  const node = new Node();
  let fn;
  let promise;
  const vm = await createVM({
    node, Node,
    register: cb => { fn = cb; },
    respond: value => { promise = Promise.resolve(value); },
    load: () => Promise.resolve(new Uint8Array([4, 8, 15]).buffer),
  });
  try {
    vm.evaluate(`
      globalThis.done = false;
      node.textContent = 'hello'; node.append(' world');
      globalThis.same = node instanceof Node;
      register(x => { node.textContent = x; return x.length; });
      respond(Promise.resolve('guest promise'));
      (async () => { const bytes = new Uint8Array(await load()); globalThis.bytes = [...bytes]; globalThis.done = true; })();
    `);
    assert.equal(node.textContent, 'hello world');
    assert.equal(vm.read('same'), true);
    assert.equal(fn('callback'), 8);
    assert.equal(await promise, 'guest promise');
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(node.textContent, 'callback');
    assert.deepEqual(vm.read('bytes'), [4, 8, 15]);
    assert.equal(vm.read('done'), true);
  } finally { vm.dispose(); }
});
