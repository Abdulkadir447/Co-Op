#!/usr/bin/env node
'use strict';
/**
 * Read the fuse wire back out of an already-packaged app and assert it
 * matches what afterPack.js intended. Run after `electron-builder`:
 *
 *   node scripts/readFuses.js                 # auto-detects dist/win-unpacked
 *   node scripts/readFuses.js path/to/app.exe # explicit target
 *
 * Exit code 0 = packaged binary carries the intended fuse states.
 * Exit 1 = mismatch, missing artifact, or a package without node_modules
 * (@electron/fuses is needed to parse the wire — run `npm ci` first).
 *
 * This exists because the afterPack read-back only proves the build-time
 * state; this proves the file that is about to be shipped (or the .exe
 * downloaded from a GitHub Release) still carries it.
 */
const fs = require('fs');
const path = require('path');
const {
  buildConfig,
  expectedBytes,
  FUSE_NAMES,
  WIRE_LENGTH,
  WIRE_ON,
} = require('./afterPack');

function findDefaultTarget() {
  // Auto-detect the usual electron-builder outputs, Windows first because
  // that is the platform we actually ship.
  const dist = path.join(__dirname, '..', 'dist');
  const candidates = [
    path.join(dist, 'win-unpacked'),
    path.join(dist, 'linux-unpacked'),
    path.join(dist, 'mac'),
    path.join(dist, 'mac-arm64'),
    path.join(dist, 'mac-universal'),
  ];
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    const entries = fs.readdirSync(dir);
    const exe = entries.find((e) => e.endsWith('.exe'));
    if (exe) return path.join(dir, exe);
    const app = entries.find((e) => e.endsWith('.app'));
    if (app) return path.join(dir, app);
    // linux: the executable is the lowercased product name
    const bin = entries.find((e) => {
      const full = path.join(dir, e);
      try {
        return fs.statSync(full).isFile() && (fs.statSync(full).mode & 0o111);
      } catch {
        return false;
      }
    });
    if (bin) return path.join(dir, bin);
  }
  return null;
}

function platformOf(target) {
  if (target.endsWith('.exe')) return 'win32';
  if (target.endsWith('.app') || target.includes('.app/')) return 'darwin';
  return 'linux';
}

async function main() {
  let lib;
  try {
    // eslint-disable-next-line global-require
    lib = require('@electron/fuses');
  } catch {
    console.error('readFuses: @electron/fuses is not installed — run `npm ci` in electron/ first.');
    process.exit(1);
  }

  const target = process.argv[2] ? path.resolve(process.argv[2]) : findDefaultTarget();
  if (!target || !fs.existsSync(target)) {
    console.error('readFuses: no packaged app found. Build first (npm run pack) or pass a path.');
    process.exit(1);
  }

  const platform = platformOf(target);
  const config = buildConfig(platform);
  const expected = expectedBytes(config);

  let wire;
  try {
    wire = await lib.getCurrentFuseWire(target);
  } catch (e) {
    console.error(`readFuses: could not read fuse wire from ${target}`);
    console.error(`  ${e.message}`);
    process.exit(1);
  }

  console.log(`readFuses: ${target}`);
  console.log(`  fuse wire version: ${wire.version} (expected ${config.version})`);
  let failed = false;
  if (String(wire.version) !== String(config.version)) {
    console.error(`  FAIL: wire version mismatch`);
    failed = true;
  }
  for (let i = 0; i < WIRE_LENGTH; i++) {
    const want = expected[i];
    const got = wire[i];
    const ok = got === want;
    if (!ok) failed = true;
    console.log(
      `  ${ok ? 'ok  ' : 'FAIL'} ${FUSE_NAMES[i]}: ${got === WIRE_ON ? 'on' : 'off'}` +
        `${ok ? '' : ` (expected ${want === WIRE_ON ? 'on' : 'off'})`}`,
    );
  }

  if (failed) {
    console.error('readFuses: packaged binary does NOT carry the intended fuse states.');
    process.exit(1);
  }
  console.log('readFuses: all fuse states match the intended configuration.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
