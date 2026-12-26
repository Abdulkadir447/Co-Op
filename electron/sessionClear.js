'use strict';
/**
 * Ensure a fresh sign-in every time the app starts.
 *
 * The requirement is simple — close Co-op, open it again, sign in again — but
 * the platform makes it subtle. Clerk keeps its session in storage that
 * outlives the window (the session cookie and its persisted storage), and
 * Electron keeps that under the user's profile. Quitting the app does not
 * clear it, so a shared till reopens straight into the last person's account.
 *
 * This runs once, before the window exists:
 *
 *   `session.clearStorageData()`  — cookies, localStorage, IndexedDB,
 *                                   service workers. This is where Clerk's
 *                                   token and device state live.
 *   `session.clearCache()`        — a separate store; not a credential, but
 *                                   clearing it costs one page load and means
 *                                   an upgrade can never serve a stale bundle.
 *
 * Kept in its own module, with `electron` injected, so it can be tested
 * without launching a browser: `test/session-clear.test.js` asserts the order
 * (storage before the window) and that a failure never blocks startup.
 */

/**
 * @param {object} ses        An Electron `session` object.
 * @param {object} [log]      Optional logger (defaults to console).
 * @returns {Promise<boolean>} true when the clear succeeded.
 */
async function clearSessionOnStart(ses, log = console) {
  if (!ses || typeof ses.clearStorageData !== 'function') {
    // Never throw: a missing session must not stop the app from opening. The
    // window will simply show whatever was there, and the renderer's own guards
    // still apply.
    log.warn && log.warn('[session] no session object to clear; skipping');
    return false;
  }
  try {
    await ses.clearStorageData();
    if (typeof ses.clearCache === 'function') await ses.clearCache();
    return true;
  } catch (error) {
    // A failed clear is a security problem worth knowing about, but refusing to
    // start is worse than starting signed-out-or-in: the app is how someone
    // records a sale. Log loudly and continue.
    log.warn && log.warn(`[session] could not clear stored session: ${error && error.message}`);
    return false;
  }
}

module.exports = { clearSessionOnStart };
