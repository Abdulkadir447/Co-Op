# Farm Centre pilot — airplane-mode drill (run before EVERY handover)

**Where:** the shop's actual machine, on the shop's actual UPS. Not your laptop.
**How long:** ~40 minutes (plus one optional 30-minute idle check).
**Pass rule:** every step must pass. Any FAIL = do not hand over; fix it and
re-run the whole drill from B1.

## 0. Preconditions (day before / morning of)

- [ ] Backend `GET /healthcheck` returns OK **from the shop's network**.
      Backend URL: ______________________
- [ ] UPS carries the PC + monitor through a 30-second simulated cut.
- [ ] Version freeze: ONE installer on the USB stick; version recorded on the
      pass sheet; quiet-hours install agreed with the shop.
- [ ] Licence key minted for 60 days (`tools/generate_license.py --days 60`)
      and activated under **Settings → Licence** —
      "Activate the key the Co-op team sent you. Nothing is charged here."
      The section shows a fingerprint only; the app never stores the key.
- [ ] Owner signed in online; team invited (**Settings → Team** — every
      invite needs an email address: "Invitation sent to <email>").
- [ ] 30–50 real items seeded with final prices/stock. The importer is
      insert-only: re-importing skips existing SKUs, so prices must be right
      BEFORE this drill.
- [ ] Tax left OFF unless the shop is registered (default is off —
      Settings → Company).
- [ ] Real support number printed on the card you hand over:
      ______________________ (a placeholder is not acceptable).
- [ ] Automated harness green on your dev machine in the last 24 h (section A).

## A. Automated harness — your dev machine, the day before

Not wired into CI or `npm run` — run it by hand every time:

```
node electron/e2e/run-e2e.js
```

- Builds the renderer automatically, spawns a real uvicorn backend on a free
  port with **temp** databases — it never touches real data.
- Expected final line: `=== OFFLINE 6 E2E: <N> passed, 0 failed ===`
  and exit code 0.
- What S1–S6 prove: mirror on launch; operate fully offline; reconnect
  auto-syncs and the queue empties; repeated syncs create no duplicates;
  SIGKILL with pending ops → queue survives → syncs exactly once; offline
  conflict parks in Sync Center for resolution; cold start offline on an
  initialized device trusts the mirror.
- Honest gaps: the harness is **not** in CI (it can rot silently), and there
  is still no automated end-to-end test of the full owner journey
  (`docs/APP_GRADE_2026-10-23.md:134`, "B8").
- Paste result: ______ passes / 0 fails, date ____________

## B. Manual drill on the shop machine

### B1. Online baseline

1. Sign in online.
   - **Expected:** the sync pill (top bar, status dot + text) reads
     `Synced`.
   - **FAIL if:** pill never reaches Synced or throws errors.

### B2. Airplane mode

2. Turn Wi-Fi off (airplane mode).
   - **Expected:** pill text flips to `Offline — saved on this device`
     (desktop build). Clicking the pill opens Sync Center.
   - **FAIL if:** you see `Offline — reconnect to continue` (that is the
     browser build — you are not on the desktop app), or the app blocks you
     from working.

### B3. The five-item test (offline)

3. Still offline, sell five orders (mix: cash sale, credit sale to an
   existing customer, one low-stock product). Create one new customer.
   Adjust stock on one product.
   - **Expected:** everything saves instantly; dashboard/briefing numbers
     still show (the deterministic layer works offline); pill counts
     `5 to sync`.
   - **Known limitation, not a FAIL:** AI chat needs the internet — sending
     a message offline errors (the dashboard numbers around it still work).
   - **FAIL if:** any save is rejected, data disappears on navigation, or
     the pill does not count pending work.

### B4. SIGKILL with pending work (queue survival)

4. Task Manager → select Co-op → **End task** (not the window's X — we want
   the hard kill).
5. Reopen the app **while still offline**.
   - **Expected:** the sign-in wall with the red banner
     `Offline / network error` — "You appear to be offline. Reconnecting to
     Co-op…" and a `Retry Now` button. **This is correct behaviour**: every
     launch clears the previous session on purpose (shared till), and signing
     in needs the internet. The five sales are safe in the local database.
   - **FAIL if:** the app crashes, shows a blank window, or reports lost data.

### B5. Reconnect → exactly-once

6. Wi-Fi back on → `Retry Now` (or relaunch) → sign in.
   - **Expected:** pill shows `5 to sync` → `Syncing…` → `Synced`.
7. Open Orders: **exactly five** new orders — not four, not six, no
   duplicated lines. The low-stock product's stock was deducted exactly
   once. The new customer appears exactly once.
   - **FAIL if:** any count is off or stock was double-deducted. STOP — this
     is the data-loss class of bug the harness exists to catch.

### B6. Cold start offline (the sign-in wall)

8. Quit, airplane mode ON, reopen.
   - **Expected:** sign-in wall + the same offline banner — **not** the
     dashboard. Production clears the Clerk session on every launch, so a
     cold offline start stops at sign-in. (The harness's S6 offline
     cold-start passes only because it uses a non-production sign-in seam;
     do not expect that behaviour here.)
9. One network moment: Wi-Fi on → `Retry Now` → sign in → dashboard shows
   the mirror's data immediately; pending work from before syncs.
   - **Teach the shop explicitly:** *offline works mid-session; after any
     restart, close, or 30-minute idle logout you need ~10 seconds of
     internet to sign back in.* Keep a phone hotspot next to the till for
     that moment.
   - **FAIL if:** after signing in, data or pending sales are missing.

### B7. Backup & restore (the UPS story)

10. **Settings → Backup & Restore** → download a backup.
    - **Expected toast:** `Backup downloaded — keep the file somewhere safe.`
11. Negative check (optional): restore a file that is not a backup →
    `That file is not valid JSON — it is not a Co-op backup.`
12. Attempt to restore **into the live business** (it has data).
    - **Expected REFUSAL — this is a PASS** (the safety rail works):
      HTTP 409, `Restore is only available while the business is empty.
      Your current data is untouched — download the backup file to keep it.`
13. Sign into a **scratch account** (fresh, empty business) → Backup &
    Restore → choose the file from step 10 → restore.
    - **Expected:** the shop's products/customers/orders appear in the
      scratch business with matching counts.
    - **FAIL if:** the file will not restore anywhere, or counts differ. A
      backup that cannot be restored is not a backup.

### B8. Power-cut variant (PHCN test — recommended)

14. With two sales pending offline, cut mains power to the PC (or hold the
    power button ~4 seconds).
15. Power up → Wi-Fi on → sign in.
    - **Expected:** both sales present exactly once, stock correct, pill
      returns to `Synced`. No corruption, no half-written orders.

### B9. Idle logout (optional — run while filling paperwork)

16. Leave the app open and untouched for 30 minutes, then touch it.
    - **Expected:** back at the sign-in wall (30-minute idle logout,
      wall-clock). Signing back in needs internet — same teaching as B6.
    - **FAIL if:** it silently keeps working past 30 minutes (a missed idle
      limit is a real regression).

## C. Witnessed owner run (the shop does this part themselves)

The tester does **not** perform this section — the owner (or their manager)
does, with the tester watching:

1. Airplane mode on → sell two orders → watch the pill count up.
2. End task from Task Manager → reopen offline → see the banner →
   reconnect → sign in → watch it sync back to `Synced`.
3. Say out loud, in their own words, when offline works and when internet
   is needed (expected: *"offline while I'm working; internet to open the
   app and sign in"*).

Owner confirms: ______________________
Tester confirms: ______________________

## D. Pass sheet

| Step | Result (PASS/FAIL) | Notes |
|---|---|---|
| A — harness (0 failed) | | |
| B1–B3 — baseline + 5 offline sales | | |
| B4–B5 — SIGKILL + exactly-once | | |
| B6 — cold-offline sign-in wall | | |
| B7 — backup → refusal → scratch restore | | |
| B8 — power cut | | |
| B9 — idle logout (if run) | | |
| C — witnessed owner run | | |

Shop: ______________________  Machine/serial: ______________________
App version: ______________________  Date: ______________________
Owner (sign): ______________________  Tester (sign): ______________________
Overall: ☐ ALL PASS — hand over   ☐ ANY FAIL — do not hand over

## E. Honest gaps (read before you promise anything)

1. **Harness not CI-wired** — S1–S6 is manual only and can rot silently.
   Run it the day before every handover.
2. **No automated owner-journey E2E** yet (`APP_GRADE_2026-10-23.md:134`).
3. **Sign-in needs the internet on every launch/close/idle-logout** — the
   session is cleared on purpose (`electron/main.js`,
   `clearSessionOnStart`). Offline = mid-session only. The harness's S6
   offline cold start uses a test sign-in seam and does **not** reproduce
   production behaviour; B6 is the real test.
4. **AI chat needs internet**; dashboard/briefing numbers do not.
5. **Every customer record and every team invite requires an email
   address** — agree a convention with the shop BEFORE seeding if their
   buyers have no email.
6. **Clerk free-plan sessions last 7 days** → upgrade to Pro ($25/mo)
   before day one (`docs/LAUNCH_READINESS.md:75-82`) or the team re-logs-in
   weekly.
7. **Licence expiry is displayed but core selling routes are not
   licence-gated** — day 60 is a commercial boundary (we agree next steps
   together), not a technical shutdown. Do not test for a day-60 lockout.
8. **Import is insert-only** (existing SKUs skipped) — no bulk price
   changes after seeding; set prices at seed time.
9. **Backend host not chosen yet** — fill the healthcheck URL in section 0
   only after it exists.
