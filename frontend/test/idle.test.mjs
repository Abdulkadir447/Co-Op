/**
 * The idle watchdog, driven by a fake clock.
 *
 * A 30-minute timer cannot be tested by waiting, and testing it by calling the
 * internals would not exercise the thing that actually breaks: wall-clock
 * drift, a throttled background tab, and the boundary itself.
 */
import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = join(HERE, '..');
const require = createRequire(join(SITE, 'package.json'));

const outfile = join(mkdtempSync(join(tmpdir(), 'coop-idle-')), 'idle.mjs');
await require('esbuild').build({
  entryPoints: [join(SITE, 'src/auth/idle.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  outfile,
  logLevel: 'silent',
});
const idle = await import(pathToFileURL(outfile).href);

/** A window/document stand-in that records listeners. */
function fakeDom() {
  const listeners = new Map();
  const add = (t) => (type, fn) => {
    listeners.set(`${t}:${type}`, fn);
  };
  const remove = (t) => (type) => {
    listeners.delete(`${t}:${type}`);
  };
  globalThis.window = { addEventListener: add('window'), removeEventListener: remove('window') };
  globalThis.document = {
    addEventListener: add('doc'),
    removeEventListener: remove('doc'),
    visibilityState: 'visible',
  };
  return {
    fire: (target, type) => listeners.get(`${target}:${type}`)?.(),
    listeners,
  };
}

/** Run the poll callback by advancing the clock manually. Real timers are not
 *  involved: the watch compares Date.now() on a tick, and `now` is injected. */
function harness(limitMs = 1000) {
  let clock = 0;
  const fired = [];
  const dom = fakeDom();
  const stop = idle.startIdleWatch({
    onIdle: () => fired.push(Date.now()),
    limitMs,
    pollMs: 10_000, // never fires during a test
    now: () => clock,
  });
  return {
    dom,
    fired,
    stop,
    advance: (ms) => {
      clock += ms;
    },
    /** Force one comparison, the way a poll tick would. */
    tick: () => {
      // Touch nothing, just let the interval's closure see the new clock: the
      // only public way is to trigger a check, and visibilitychange does that
      // without counting as activity.
      dom.fire('doc', 'visibilitychange');
    },
  };
}

test('the limit is 30 minutes', () => {
  assert.equal(idle.IDLE_LIMIT_MS, 30 * 60 * 1000);
});

test('nothing happens before the limit, and it fires at exactly the limit', () => {
  const h = harness(1000);
  h.advance(999);
  h.tick();
  assert.deepEqual(h.fired, [], 'must not fire early');

  h.advance(1);
  h.tick();
  assert.equal(h.fired.length, 1, 'must fire at exactly the limit');
  h.stop();
});

test('it fires once, not once per poll', () => {
  const h = harness(1000);
  h.advance(5000);
  h.tick();
  h.tick();
  h.tick();
  assert.equal(h.fired.length, 1, 'a second sign-out would fight Clerk redirecting');
  h.stop();
});

test('activity resets the clock', () => {
  const h = harness(1000);
  h.advance(900);
  h.tick();
  h.dom.fire('window', 'pointermove'); // still here
  h.advance(900);
  h.tick();
  assert.deepEqual(h.fired, [], 'input at 900ms buys another 900ms');

  h.advance(100);
  h.tick();
  assert.equal(h.fired.length, 1);
  h.stop();
});

test('touch and scroll count as activity, not just mouse and keyboard', () => {
  // A cashier working a touchscreen never moves a mouse. If only pointermove
  // and keydown reset the clock, they would be signed out mid-sale.
  for (const event of ['touchstart', 'scroll', 'wheel', 'pointerdown', 'keydown']) {
    const h = harness(1000);
    h.advance(900);
    h.dom.fire('window', event);
    h.advance(900);
    h.tick();
    assert.deepEqual(h.fired, [], `${event} must reset the idle clock`);
    h.stop();
  }
});

test('a suspended machine signs out on wake, not 30 minutes later', () => {
  // The laptop lid closes at t=0 and opens at t=59min. Nothing ran in between,
  // so a naive setInterval would start a fresh 30 minutes on resume.
  const h = harness(1000);
  h.advance(59 * 60 * 1000);
  h.tick();
  assert.equal(h.fired.length, 1, 'wall clock, not tick count');
  h.stop();
});

test('stop() removes every listener and cannot fire afterwards', () => {
  const h = harness(1000);
  h.stop();
  h.advance(9999);
  h.tick();
  assert.deepEqual(h.fired, []);
  // Every registered listener must be gone: a leaked listener in a React
  // StrictMode double-mount is how you get two timers and two sign-outs.
  assert.equal(h.dom.listeners.size, 0, `leaked: ${[...h.dom.listeners.keys()].join(', ')}`);
});

test('stop() is idempotent', () => {
  const h = harness(1000);
  h.stop();
  h.stop();
  assert.deepEqual(h.fired, []);
});
