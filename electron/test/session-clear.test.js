'use strict';
/**
 * Sign-in on every launch.
 *
 * The requirement ("close the app, sign in again") is met by clearing
 * Electron's session storage before the first window exists. These tests pin
 * the parts that are easy to get subtly wrong: the ORDER, and the fact that a
 * failure must never stop the app from opening.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { clearSessionOnStart } = require('../sessionClear');

function fakeSession({ failStorage = false, failCache = false } = {}) {
  const calls = [];
  return {
    calls,
    async clearStorageData() {
      calls.push('storage');
      if (failStorage) throw new Error('disk gone');
    },
    async clearCache() {
      calls.push('cache');
      if (failCache) throw new Error('cache gone');
    },
  };
}

const quiet = { warn: () => {} };

test('it clears stored session data, which is where Clerk lives', async () => {
  const ses = fakeSession();
  assert.equal(await clearSessionOnStart(ses, quiet), true);
  assert.deepEqual(ses.calls, ['storage', 'cache']);
});

test('a storage failure is logged, not thrown', async () => {
  // The app is how somebody records a sale. Refusing to start because a cache
  // directory is locked is worse than starting with a stale session.
  const ses = fakeSession({ failStorage: true });
  const warned = [];
  assert.equal(await clearSessionOnStart(ses, { warn: (m) => warned.push(m) }), false);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /could not clear stored session/);
});

test('a cache failure is not fatal either', async () => {
  const ses = fakeSession({ failCache: true });
  assert.equal(await clearSessionOnStart(ses, quiet), false);
});

test('a missing session object is tolerated', async () => {
  assert.equal(await clearSessionOnStart(null, quiet), false);
});

test('main.js clears the session before it creates a window', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

  const readyAt = main.indexOf('app.whenReady()');
  const clearAt = main.indexOf('clearSessionOnStart(');
  assert.ok(readyAt > 0, 'whenReady block not found');
  assert.ok(clearAt > readyAt, 'the clear must happen inside whenReady');

  // The load-bearing assertion: no window may exist before the clear. A
  // createWindow() call before it would paint the previous user's session for
  // a frame, and on a shared till a frame is enough to read a total.
  const firstWindow = main.indexOf('createWindow(');
  assert.ok(
    firstWindow === -1 || clearAt < firstWindow,
    'clearSessionOnStart must run before the first createWindow()',
  );

  // And it must be awaited: an un-awaited promise races the window creation.
  assert.match(main, /await clearSessionOnStart\(/);
});
