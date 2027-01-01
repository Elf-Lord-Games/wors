import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appId, APP_ID } from '../os/appid.js';

test('an installed app is its folder in /apps', () => {
  assert.equal(appId('fs:/apps/js-paint/index.html'), 'js-paint');
  assert.equal(appId('fs:/apps/My App/a/b.html'), 'my-app');
  for (const e of ['apps/files/index.html', 'https://example.com/', 'fs:/home/user/x.html', 'fs:/apps/loose.html', 'fs:/node_modules/loose.html', undefined]) assert.equal(appId(e), null, e);
});

test('npm packages get ids of their own, never shared with another package or an app', () => {
  assert.equal(appId('fs:/node_modules/wors-dice/index.html'), 'npm--wors-dice');
  const names = ['a-b', '@a/b', 'a.b', 'a_b', 'a--b', '-a-b', '@a/b-c', '@a-b/c', 'x'.repeat(58), 'x'.repeat(59), 'x'.repeat(60), '___'];
  const ids = names.map((n) => appId(`fs:/node_modules/${n}/dist/index.html`));
  for (const id of ids) assert.match(id, APP_ID);
  assert.equal(new Set(ids).size, names.length, ids.join(' '));
  assert.equal(appId('fs:/node_modules/@a/b/index.html'), appId('fs:/node_modules/@a/b/dist/app.html'));
});
