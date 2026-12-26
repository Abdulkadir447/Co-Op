'use strict';
/**
 * Electron fuses — flipped at package time, before code signing.
 *
 * Fuses are literal bits in the Electron binary. Once the OS signature covers
 * them, flipping them back requires re-signing, which is why they must be set
 * here (afterPack runs after electron-builder renames the executable and
 * before doSignAfterPack signs it) and never after signing.
 *
 * What this hook flips, and why:
 *
 *   RunAsNode=false              The exe can no longer be re-used as plain
 *                                Node via ELECTRON_RUN_AS_NODE. App code never
 *                                forks (grep-verified), so nothing depends on it.
 *   NodeOptions=false            NODE_OPTIONS / NODE_EXTRA_CA_CERTS in the
 *                                environment can no longer inject flags into a
 *                                customer's packaged app.
 *   NodeCliInspect=false         --inspect / --inspect-brk / SIGUSR1 can no
 *                                longer attach a debugger to a production box.
 *   OnlyLoadAppFromAsar=true     Electron may locate the app only in
 *                                app.asar, not in a sibling `app/` directory an
 *                                attacker could drop next to it.
 *   AsarIntegrity=platform       See below — this one is NOT a flat enable.
 *
 * The integrity fuse is deliberately per-platform:
 *
 *   darwin  ON.  electron-builder 24.13.3 writes the asar header hash into
 *                Info.plist (ElectronAsarIntegrity), which is exactly what
 *                macOS validation reads.
 *   win32   OFF. Electron 33's shell/common/asar/archive_win.cc does
 *                `PLOG(FATAL) << "FindResource failed."` at launch when the
 *                fuse is ON but the exe carries no `Integrity`/`ElectronAsar`
 *                resource — and electron-builder 24.13.3 has no Windows
 *                writer for that resource (electronWin.ts does not exist at
 *                this version; only electronMac.js embeds the hash). Turning
 *                this fuse on today would brick every Windows build at first
 *                launch. Unblock: upgrade electron-builder to a version that
 *                writes the Windows resource, verify with readFuses.js, then
 *                flip this to true.
 *   linux   OFF.  ASAR integrity is unsupported on Linux (docs: macOS >=16,
 *                Windows >=30 only), so enabling it would be a no-op at best.
 *
 * Everything else is left at its Electron default explicitly (cookie
 * encryption off: the renderer's auth lives in localStorage, not cookies, and
 * Linux cookie encryption needs a desktop keyring a headless box may not
 * have; V8 snapshot off: we ship no custom snapshot; file:// extra
 * privileges on: the renderer IS loaded from file:// via loadFile(), and
 * Electron's own security docs say to keep this fuse while you do).
 *
 * strictlyRequireAllFuses=true makes the build FAIL when a future Electron
 * adds a wire position we have not explicitly decided about, instead of
 * silently inheriting the default. Electron 33.4.11 has 8 positions; the
 * config below sets exactly those 8 and must grow in lockstep with the wire.
 *
 * The lib is required lazily so this module can be required (and unit-tested)
 * on a machine with no node_modules — the desktop CI suite runs bare Node.
 */
const path = require('path');

// Fuse wire positions, Electron fuse schema v1 (build/fuses/fuses.json5).
// The schema is frozen: "NEVER remove a fuse or change its meaning". These
// numbers are also what @electron/fuses' FuseV1Options enum contains — they
// are hardcoded here so config construction needs no dependency.
const FUSE = {
  RunAsNode: 0,
  EnableCookieEncryption: 1,
  EnableNodeOptionsEnvironmentVariable: 2,
  EnableNodeCliInspectArguments: 3,
  EnableEmbeddedAsarIntegrityValidation: 4,
  OnlyLoadAppFromAsar: 5,
  LoadBrowserProcessSpecificV8Snapshot: 6,
  GrantFileProtocolExtraPrivileges: 7,
  // 8 = WasmTrapHandlers: exists in newer Electron, NOT in 33.4.11's wire.
  // Configuring position 8 against an 8-long wire makes @electron/fuses throw
  // ("fuse wire in this version of Electron is not long enough"), which is
  // why strictlyRequireAllFuses is paired with exactly the 8 values below.
};
const WIRE_LENGTH = 8; // Electron 33.4.11
const FUSE_VERSION = '1'; // FuseVersion.V1 (a string, per @electron/fuses)

// Raw wire bytes: '0' = disabled, '1' = enabled (ASCII, per the schema).
const WIRE_OFF = 48; // '0'
const WIRE_ON = 49; // '1'

const FUSE_NAMES = Object.fromEntries(
  Object.entries(FUSE).map(([name, index]) => [index, name]),
);

function loadFusesLib() {
  // Lazy on purpose — see the module comment. Desktop CI runs `npm test` with
  // no install step; a top-level require would break the whole suite there.
  // eslint-disable-next-line global-require
  return require('@electron/fuses');
}

/**
 * The exact fuse config for a target platform.
 *
 * @param {'win32'|'darwin'|'linux'} platform electronPlatformName
 * @param {string} [hostPlatform] process.platform of the build machine —
 *   passed explicitly so tests can exercise the darwin-on-darwin path.
 */
function buildConfig(platform, hostPlatform = process.platform) {
  if (platform !== 'win32' && platform !== 'darwin' && platform !== 'linux') {
    throw new Error(`afterPack: unknown electronPlatformName "${platform}"`);
  }
  const config = {
    version: FUSE_VERSION,
    strictlyRequireAllFuses: true,
    [FUSE.RunAsNode]: false,
    [FUSE.EnableCookieEncryption]: false,
    [FUSE.EnableNodeOptionsEnvironmentVariable]: false,
    [FUSE.EnableNodeCliInspectArguments]: false,
    [FUSE.EnableEmbeddedAsarIntegrityValidation]: platform === 'darwin',
    [FUSE.OnlyLoadAppFromAsar]: true,
    [FUSE.LoadBrowserProcessSpecificV8Snapshot]: false,
    [FUSE.GrantFileProtocolExtraPrivileges]: true,
  };
  // Flipping fuses invalidates the ad-hoc signature on arm64 macOS, after
  // which the app is killed at launch. @electron/fuses can re-apply an ad-hoc
  // signature immediately, but only `codesign` (macOS host) can do that —
  // skip the flag when cross-building so flipFuses does not spawn a missing
  // binary. If electron-builder signs for real afterwards, this is harmless.
  if (platform === 'darwin' && hostPlatform === 'darwin') {
    config.resetAdHocDarwinSignature = true;
  }
  return config;
}

/** Expected raw wire bytes for a config, keyed by fuse index. */
function expectedBytes(config) {
  const expected = {};
  for (let i = 0; i < WIRE_LENGTH; i++) {
    expected[i] = config[i] ? WIRE_ON : WIRE_OFF;
  }
  return expected;
}

/**
 * Path of the packaged executable/bundle for a platform, mirroring exactly
 * how electron-builder itself names them (winPackager.js: `${productFilename}
 * .exe`, ElectronFramework.js linux branch: `linuxPackager.executableName`,
 * mac: `${productFilename}.app`). by the time afterPack runs the rename has
 * already happened (beforeCopyExtraFiles runs first).
 */
function resolvePackagedBinary(context) {
  const { appOutDir, electronPlatformName, packager } = context;
  if (electronPlatformName === 'win32') {
    return path.join(appOutDir, `${packager.appInfo.productFilename}.exe`);
  }
  if (electronPlatformName === 'darwin') {
    return path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  }
  if (electronPlatformName === 'linux') {
    // LinuxPackager sets executableName in its constructor; fall back to the
    // same derivation it uses if a future context stops exposing it.
    const name =
      packager.executableName ||
      `${packager.appInfo.sanitizedName}`.toLowerCase();
    return path.join(appOutDir, name);
  }
  throw new Error(`afterPack: unknown electronPlatformName "${electronPlatformName}"`);
}

/**
 * Flip the fuses, then read the wire back and refuse to ship on any mismatch.
 * The read-back is the point: a silent failure here would produce an
 * installer that claims hardening it does not have.
 *
 * electron-builder calls this with just `context`; tests inject fakes via
 * `deps` ({ flipFuses, getCurrentFuseWire }).
 */
async function afterPack(context, deps) {
  const lib = deps || loadFusesLib();
  const target = resolvePackagedBinary(context);
  const config = buildConfig(context.electronPlatformName);

  const flipped = await lib.flipFuses(target, config);

  const wire = await lib.getCurrentFuseWire(target);
  const expected = expectedBytes(config);
  const mismatches = [];
  for (const index of Object.keys(expected)) {
    if (wire[index] !== expected[index]) {
      mismatches.push(
        `${FUSE_NAMES[index]}: expected ${expected[index] === WIRE_ON ? 'on' : 'off'}` +
          ` (${expected[index]}), read ${wire[index]}`,
      );
    }
  }
  if (mismatches.length > 0) {
    throw new Error(
      `afterPack: fuse read-back mismatch in ${target} — refusing to package.\n  ` +
        mismatches.join('\n  '),
    );
  }

  const summary = Object.keys(FUSE_NAMES)
    .sort((a, b) => Number(a) - Number(b))
    .map((i) => `${FUSE_NAMES[i]}=${expected[i] === WIRE_ON ? 'on' : 'off'}`)
    .join(' ');
  process.stdout.write(
    `[fuses] ${flipped} sentinel(s) in ${path.basename(target)}: ${summary}\n`,
  );
}

module.exports = afterPack;
// Named export too: electron-builder's resolveFunction prefers `m.afterPack`.
module.exports.afterPack = afterPack;
module.exports.buildConfig = buildConfig;
module.exports.expectedBytes = expectedBytes;
module.exports.resolvePackagedBinary = resolvePackagedBinary;
module.exports.FUSE = FUSE;
module.exports.WIRE_LENGTH = WIRE_LENGTH;
module.exports.FUSE_NAMES = FUSE_NAMES;
module.exports.WIRE_OFF = WIRE_OFF;
module.exports.WIRE_ON = WIRE_ON;
