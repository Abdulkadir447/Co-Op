/**
 * Summary periods.
 *
 * The bug these are written against is the one nobody notices until a number
 * is wrong: `toISOString()` converts to UTC first, so a date at 23:30 in
 * Lagos (UTC+1) becomes tomorrow. "Today's summary" then included a day it
 * should not have, and the shopkeeper's till count did not match the app.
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

const outfile = join(mkdtempSync(join(tmpdir(), 'coop-presets-')), 'presets.mjs');
await require('esbuild').build({
  entryPoints: [join(SITE, 'src/pages/Reports/reportConfig.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  outfile,
  logLevel: 'silent',
});
const cfg = await import(pathToFileURL(outfile).href);

const D = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 0, 0);

test('the four summaries the shop asks for are offered, in order', () => {
  const keys = cfg.PERIOD_PRESETS.map((p) => p.key);
  assert.deepEqual(keys.slice(0, 3), ['today', 'week', 'month']);
  // Custom is rendered by the filter bar as a chip rather than living in the
  // preset list, because it is not a period — it hands over to two date inputs.
  assert.ok(cfg.PERIOD_PRESETS.every((p) => p.key !== 'custom'));
});

test('today is a single day, and it is today', () => {
  const today = D(2026, 11, 22);
  assert.deepEqual(cfg.presetDates('today', today), { from: '2026-11-22', to: '2026-11-22' });
});

test('this month starts on the 1st and ends today', () => {
  assert.deepEqual(cfg.presetDates('month', D(2026, 11, 22)), { from: '2026-11-01', to: '2026-11-22' });
  // And in a month with 31 days.
  assert.deepEqual(cfg.presetDates('month', D(2026, 12, 31)), { from: '2026-12-01', to: '2026-12-31' });
});

test('this week starts on Monday, for every day of a week', () => {
  // 2026-11-16 is a Monday.
  for (let day = 16; day <= 22; day++) {
    const { from } = cfg.presetDates('week', D(2026, 11, day));
    assert.equal(from, '2026-11-16', `day ${day} should share the week starting Monday the 16th`);
  }
  // The 23rd is the next Monday: a new week.
  assert.equal(cfg.presetDates('week', D(2026, 11, 23)).from, '2026-11-23');
});

test('a week that straddles a month boundary is still one week', () => {
  // 2026-12-01 is a Tuesday; its Monday is 2026-11-30.
  assert.equal(cfg.presetDates('week', D(2026, 12, 1)).from, '2026-11-30');
});

test('last month is the whole previous calendar month, not "30 days ago"', () => {
  assert.deepEqual(cfg.presetDates('last_month', D(2026, 11, 22)), {
    from: '2026-10-01',
    to: '2026-10-31',
  });
  // January is the case that breaks naive month arithmetic.
  assert.deepEqual(cfg.presetDates('last_month', D(2026, 1, 15)), {
    from: '2025-12-01',
    to: '2025-12-31',
  });
  // And March in a non-leap year.
  assert.deepEqual(cfg.presetDates('last_month', D(2026, 3, 5)), {
    from: '2026-02-01',
    to: '2026-02-28',
  });
});

test('late at night, "today" is still today — this is the UTC bug', () => {
  // 23:30 local. toISOString() would say tomorrow in any positive-offset zone.
  const late = new Date(2026, 10, 22, 23, 30);
  const { from, to } = cfg.presetDates('today', late);
  assert.equal(to, '2026-11-22', 'a 23:30 sale belongs to the 22nd, not the 23rd');
  assert.equal(from, to);
});

test('the rolling presets are inclusive of today, so 30 days is 30 days', () => {
  const { from, to } = cfg.presetDates('30d', D(2026, 11, 22));
  assert.equal(to, '2026-11-22');
  assert.equal(from, '2026-10-24');
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  assert.equal(days, 30, 'a "last 30 days" range must contain 30 days');
});

test('from never comes after to, for any preset', () => {
  for (const preset of ['today', 'week', 'month', 'last_month', '30d', '90d', 'all']) {
    const { from, to } = cfg.presetDates(preset, D(2026, 11, 22));
    assert.ok(from <= to, `${preset}: from ${from} > to ${to}`);
  }
});
