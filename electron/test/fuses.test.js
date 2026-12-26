'use strict';
/**
 * Fuses: the hook that flips them at package time, and the states it pins.
 *
 * Runs on bare Node with no node_modules (desktop CI has no install step):
 * the hook must be require-able without @electron/fuses present, and every
 * test here uses injected fakes for the wire read/write.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const afterPack = require('../scripts/afterPack');
const {
  buildConfig,
  expectedBytes,
  resolvePackagedBinary,
  FUSE,
  FUSE_NAMES,
  WIRE_LENGTH,
  WIRE_OFF,
  WIRE_ON,
} = afterPack;

function fakeContext(electronPlatformName) {
  return {
    appOutDir: '/tmp/out',
    electronPlatformName,
    packager: {
      appInfo: { productFilename: 'Co-op', sanitizedName: 'Co-op' },
      executableName: 'coop',
    },
  };
}

/** Fake @electron/fuses: records calls, serves a wire that starts at defaults. */
function fakeLib(overrides = {}) {
  const calls = { flipFuses: [], getCurrentFuseWire: [] };
  // Electron 33 default wire: runAsNode on, cookie off, nodeOptions on,
  // inspect on, asarIntegrity off, onlyLoadApp off, snapshot off, filePriv on.
  let wire = [49, 48, 49, 49, 48, 48, 48, 49];
  const lib = {
    calls,
    async flipFuses(target, config) {
      calls.flipFuses.push({ target, config });
      if (overrides.flipError) throw overrides.flipError;
      // Simulate the real library applying the config to the wire.
      if (!overrides.skipApply) {
        wire = wire.map((_, i) => (config[i] ? WIRE_ON : WIRE_OFF));
      }
      if (overrides.wireAfterFlip) wire = overrides.wireAfterFlip;
      return 1;
    },
    async getCurrentFuseWire(target) {
      calls.getCurrentFuseWire.push(target);
      if (overrides.wireError) throw overrides.wireError;
      const result = { version: '1' };
      wire.forEach((b, i) => {
        result[i] = b;
      });
      return result;
    },
  };
  return lib;
}

test('the hook module is require-able without @electron/fuses installed', () => {
  // Desktop CI runs `npm test` on bare Node. If anyone adds a top-level
  // require of the lib, this file fails to load and the whole job goes red —
  // which is exactly the tripwire we want.
  assert.equal(typeof afterPack, 'function');
  assert.equal(typeof afterPack.afterPack, 'function');
});

test('buildConfig pins the eight Electron 33 wire fuses', () => {
  const config = buildConfig('win32');
  assert.equal(config.version, '1'); // FuseVersion.V1 is the string "1"
  assert.equal(config.strictlyRequireAllFuses, true);
  assert.equal(config[FUSE.RunAsNode], false);
  assert.equal(config[FUSE.EnableCookieEncryption], false);
  assert.equal(config[FUSE.EnableNodeOptionsEnvironmentVariable], false);
  assert.equal(config[FUSE.EnableNodeCliInspectArguments], false);
  assert.equal(config[FUSE.EnableEmbeddedAsarIntegrityValidation], false);
  assert.equal(config[FUSE.OnlyLoadAppFromAsar], true);
  assert.equal(config[FUSE.LoadBrowserProcessSpecificV8Snapshot], false);
  assert.equal(config[FUSE.GrantFileProtocolExtraPrivileges], true);
  // Exactly the 8 positions Electron 33.4.11 has — index 8 (WasmTrapHandlers)
  // must be absent or @electron/fuses throws "wire not long enough".
  const numericKeys = Object.keys(config).filter((k) => /^\d+$/.test(k));
  assert.deepEqual(
    numericKeys.map(Number).sort((a, b) => a - b),
    Object.values(FUSE).sort((a, b) => a - b),
  );
  assert.equal(numericKeys.length, WIRE_LENGTH);
});

test('asar integrity fuse is on for darwin only (Windows writer does not exist in eb 24.13.3)', () => {
  assert.equal(buildConfig('darwin')[FUSE.EnableEmbeddedAsarIntegrityValidation], true);
  assert.equal(buildConfig('win32')[FUSE.EnableEmbeddedAsarIntegrityValidation], false);
  assert.equal(buildConfig('linux')[FUSE.EnableEmbeddedAsarIntegrityValidation], false);
});

test('ad-hoc darwin re-sign is requested only when building darwin on darwin', () => {
  assert.equal(buildConfig('darwin', 'darwin').resetAdHocDarwinSignature, true);
  assert.equal(buildConfig('darwin', 'win32').resetAdHocDarwinSignature, undefined);
  assert.equal(buildConfig('win32', 'darwin').resetAdHocDarwinSignature, undefined);
});

test('buildConfig rejects unknown platforms', () => {
  assert.throws(() => buildConfig('android'), /unknown electronPlatformName/);
});

test('resolvePackagedBinary matches electron-builder naming per platform', () => {
  assert.equal(
    resolvePackagedBinary(fakeContext('win32')),
    path.join('/tmp/out', 'Co-op.exe'),
  );
  assert.equal(
    resolvePackagedBinary(fakeContext('darwin')),
    path.join('/tmp/out', 'Co-op.app'),
  );
  assert.equal(
    resolvePackagedBinary(fakeContext('linux')),
    path.join('/tmp/out', 'coop'),
  );
});

test('expectedBytes maps config booleans to raw wire bytes', () => {
  const expected = expectedBytes(buildConfig('win32'));
  assert.equal(expected[FUSE.RunAsNode], WIRE_OFF);
  assert.equal(expected[FUSE.OnlyLoadAppFromAsar], WIRE_ON);
  assert.equal(expected[FUSE.GrantFileProtocolExtraPrivileges], WIRE_ON);
  assert.equal(Object.keys(expected).length, WIRE_LENGTH);
});

test('afterPack flips the fuses and reads the wire back', async () => {
  const lib = fakeLib();
  await afterPack(fakeContext('win32'), lib);
  assert.equal(lib.calls.flipFuses.length, 1);
  assert.equal(lib.calls.flipFuses[0].target, path.join('/tmp/out', 'Co-op.exe'));
  assert.equal(lib.calls.getCurrentFuseWire.length, 1);
  // every configured fuse must equal the post-flip wire
  const { config } = lib.calls.flipFuses[0];
  const wire = await lib.getCurrentFuseWire('x');
  for (let i = 0; i < WIRE_LENGTH; i++) {
    assert.equal(wire[i], config[i] ? WIRE_ON : WIRE_OFF, `fuse ${i}`);
  }
});

test('afterPack refuses to package when read-back disagrees with the config', async () => {
  // Simulate a binary where the write silently did not take (e.g. wrong file).
  const lib = fakeLib({ skipApply: true });
  await assert.rejects(
    afterPack(fakeContext('win32'), lib),
    /fuse read-back mismatch.*RunAsNode/s,
  );
});

test('afterPack propagates flipFuses failures instead of packaging a plain binary', async () => {
  const lib = fakeLib({ flipError: new Error('Could not find sentinel') });
  await assert.rejects(
    afterPack(fakeContext('win32'), lib),
    /Could not find sentinel/,
  );
});

test('package.json wires the hook into electron-builder', () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'),
  );
  assert.equal(pkg.build.afterPack, './scripts/afterPack.js');
  assert.equal(pkg.devDependencies['@electron/fuses'], '2.1.3');
});

test('app runtime never depends on RunAsNode / NODE_OPTIONS (the fuses we cut)', () => {
  // Source pin: if someone starts forking or reading NODE_OPTIONS, the
  // RunAsNode=false / NodeOptions=false choices must be revisited.
  const appSources = ['main.js', 'preload.js', 'updater.js', 'sync.js', 'dataLayerApp.js', 'platform.js', 'security.js', 'sessionClear.js', 'apiOrigin.js'];
  for (const rel of appSources) {
    const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    assert.doesNotMatch(src, /child_process/, `${rel} must not fork/spawn`);
    assert.doesNotMatch(src, /ELECTRON_RUN_AS_NODE/, `${rel}`);
    assert.doesNotMatch(src, /NODE_OPTIONS/, `${rel}`);
  }
});
