/**
 * Idle sign-out.
 *
 * A shop counter is not a desk. The till is left open while someone serves a
 * customer, and the next person to touch the keyboard should not inherit the
 * owner's session. So the app signs out after 30 minutes with no input, and
 * *also* keeps counting while the tab is hidden — a backgrounded tab where
 * every timer is throttled is exactly the case this is for.
 *
 * Two details make this honest rather than decorative:
 *
 *   1. **Wall-clock, not timer ticks.** A `setTimeout(30 min)` does not fire
 *      reliably in a throttled tab or after a laptop lid closes, and it can
 *      fire *late*. Every check re-reads `Date.now()`, so waking up after an
 *      hour signs out immediately instead of starting a fresh 30 minutes.
 *
 *   2. **Activity includes scroll and touch**, not just mouse and keys. A
 *      cashier working a touchscreen would otherwise be signed out mid-sale.
 *
 * The timeouts are deliberately exported and injectable so the tests can drive
 * a fake clock instead of waiting half an hour.
 */

/** No input for this long signs the user out. */
export const IDLE_LIMIT_MS = 30 * 60 * 1000;

/**
 * How often the idle clock is compared against the wall clock. 15s is fine:
 * the cost of noticing 15s late is 15s, and a 1s interval in a tab that stays
 * open all day is 86,000 pointless wake-ups.
 */
export const IDLE_POLL_MS = 15 * 1000;

/** Events that count as "this person is still here". */
export const ACTIVITY_EVENTS = [
  'pointerdown',
  'pointermove',
  'keydown',
  'wheel',
  'scroll',
  'touchstart',
  'visibilitychange',
] as const;

export interface IdleOptions {
  /** Called once, when the limit is passed. */
  onIdle: () => void;
  limitMs?: number;
  pollMs?: number;
  now?: () => number;
}

/**
 * Start watching. Returns a stop function; calling it twice is safe.
 *
 * `onIdle` fires at most once — after sign-out there is nothing left to
 * protect, and a repeated call would fight Clerk's own redirect.
 */
export function startIdleWatch(options: IdleOptions): () => void {
  const { onIdle, limitMs = IDLE_LIMIT_MS, pollMs = IDLE_POLL_MS } = options;
  const now = options.now ?? (() => Date.now());

  let last = now();
  let fired = false;
  let stopped = false;

  const markActive = () => {
    last = now();
  };

  const check = () => {
    if (stopped || fired) return;
    // `>=`, not `>`: at exactly 30 minutes the session is over. The boundary
    // is the one thing a test can assert without a fake clock advance.
    if (now() - last >= limitMs) {
      fired = true;
      onIdle();
    }
  };

  // A visibility change is not activity by itself, but returning to a tab
  // after a long absence must be judged on the wall clock immediately rather
  // than at the next poll — otherwise the first thing the user sees is their
  // own dashboard, for up to 15 seconds, after the session expired.
  const onVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') check();
    else markActive();
  };

  if (typeof window !== 'undefined') {
    for (const event of ACTIVITY_EVENTS) {
      if (event === 'visibilitychange') {
        document.addEventListener(event, onVisibility);
      } else {
        // Passive: these only stamp a timestamp, and `scroll`/`touchstart` must
        // never wait on a listener that does not preventDefault.
        window.addEventListener(event, markActive, { passive: true });
      }
    }
  }

  const timer = setInterval(check, pollMs);

  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    if (typeof window !== 'undefined') {
      for (const event of ACTIVITY_EVENTS) {
        if (event === 'visibilitychange') document.removeEventListener(event, onVisibility);
        else window.removeEventListener(event, markActive);
      }
    }
  };
}
