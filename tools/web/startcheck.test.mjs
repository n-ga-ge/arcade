// The start-time test's rules (startcheck.mjs), without a browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { flatOut, median, reading, readingAt, settledAt, stepsTable, summarize, table, withBusy } from './startcheck.mjs';

// Readings every 100 ms of the page's clock; `busy` is the share of each
// step the thread worked, `mips` what it ran meanwhile.
function readings(steps, { from = 1000, stepMs = 100 } = {}) {
  const list = [];
  let clockUs = 5e9;
  let idleUs = 0;
  let instructions = 0;
  let compiled = 0;
  list.push({ at: from, clockUs, idleUs, pausedUs: 0, slices: 0, instructions, compiled, compileUs: 0, regions: 0, deferred: 0, blocks: 0, cacheBytes: 0, clears: 0, fills: 0, frames: 0 });
  steps.forEach((step, index) => {
    clockUs += stepMs * 1000;
    idleUs += (1 - step.busy) * stepMs * 1000;
    instructions += (step.mips || 0) * 1e6 * (stepMs / 1000);
    compiled += (step.mips || 0) * 1e6 * (stepMs / 1000) * (step.compiled ?? 1);
    list.push({
      at: from + (index + 1) * stepMs, clockUs, idleUs, pausedUs: 0, slices: index + 1, instructions, compiled, compileUs: (index + 1) * 1000, regions: index + 1,
      deferred: 0, blocks: 10 * (index + 1), cacheBytes: 1048576, clears: 0, fills: 0, frames: index,
    });
  });
  return list;
}

test('a reading takes what the diagnostics give and nothing else', () => {
  const made = reading(1234, {
    speed: { clockUs: 10, idleUs: 4, pausedUs: 1, slices: 3, instructions: 99, calls: 5, callUs: 2, recompiler: { instructions: 90, compileUs: 7, regions: 2, deferred: 1, flushes: 0 }, cache: { blocks: 12, bytes: 2097152, clears: 1, flushes: 2 } },
    graphics: { frames: 8 },
  });
  assert.deepEqual(made, { at: 1234, clockUs: 10, idleUs: 4, pausedUs: 1, slices: 3, instructions: 99, calls: 5, callUs: 2, compiled: 90, compileUs: 7, regions: 2, deferred: 1, flushes: 0, blocks: 12, cacheBytes: 2097152, clears: 1, fills: 2, frames: 8 });
  assert.equal(reading(1, {}).instructions, 0);
});

test('work is counted from the first reading after the first time slice', () => {
  const timeline = withBusy(readings([{ busy: 1 }, { busy: 1 }, { busy: 0.5 }, { busy: 0 }]));
  // The step that ends at the first reading with a slice is not counted.
  assert.deepEqual(timeline.map((item) => Math.round(item.busyMs)), [0, 0, 100, 150, 150]);
  assert.equal(readingAt(timeline, 1250).at, 1200);
  assert.equal(readingAt(timeline, 10).at, 1000);
});

test('a paused stretch is neither work nor waiting', () => {
  const list = readings([{ busy: 1 }, { busy: 1 }, { busy: 1 }]);
  list[3].pausedUs = 100000;
  assert.equal(Math.round(withBusy(list)[3].busyMs), 100);
});

test('settled is the first moment with under half of the next second worked', () => {
  const busy = Array.from({ length: 20 }, () => ({ busy: 1, mips: 100 }));
  const calm = Array.from({ length: 20 }, () => ({ busy: 0.2, mips: 20 }));
  const timeline = withBusy(readings([...busy, ...calm]));
  // Twenty busy steps end at 3000; the second from 2600 on is 0.4 busy and 0.6 calm: 0.52. From 2700: 0.44.
  assert.equal(settledAt(timeline, 1000), 2700);
  assert.equal(settledAt(timeline, 3500), 3500);
  assert.equal(settledAt(withBusy(readings(busy)), 1000), null);
  // Not enough readings after a moment to say.
  assert.equal(settledAt(timeline, 4800), null);
});

test('flat-out stretches are found with what ran in them', () => {
  const steps = [
    ...Array.from({ length: 5 }, () => ({ busy: 0.2, mips: 10 })),
    ...Array.from({ length: 30 }, () => ({ busy: 1, mips: 800, compiled: 0.5 })),
    ...Array.from({ length: 5 }, () => ({ busy: 0.1, mips: 10 })),
    ...Array.from({ length: 10 }, () => ({ busy: 1, mips: 100 })), // one second: too short
    ...Array.from({ length: 5 }, () => ({ busy: 0.1, mips: 10 })),
  ];
  const found = flatOut(withBusy(readings(steps)));
  assert.equal(found.length, 1);
  assert.deepEqual(found[0], { fromMs: 1500, toMs: 4500, ms: 3000, busyMs: 3000, instructionsM: 2400, mips: 800, compiledShare: 0.5, open: false });
  // A stretch that is still going when the readings end counts.
  const open = flatOut(withBusy(readings([...steps, ...Array.from({ length: 20 }, () => ({ busy: 1, mips: 50 }))])));
  assert.equal(open.length, 2);
  assert.equal(open[1].ms, 2000);
  assert.equal(open[1].open, true);
  assert.equal(flatOut(withBusy(readings(steps)), 2000)[0].fromMs, 1900);
});

test('a run is summed up from marks, states and readings', () => {
  const steps = [
    ...Array.from({ length: 10 }, () => ({ busy: 1, mips: 50, compiled: 0.5 })), // 1000..2000
    ...Array.from({ length: 30 }, () => ({ busy: 0.1, mips: 5 })), // ..5000
    ...Array.from({ length: 20 }, () => ({ busy: 1, mips: 600 })), // ..7000: a load
    ...Array.from({ length: 15 }, () => ({ busy: 0.1, mips: 5 })),
  ];
  const states = [{ at: 900, frames: 0, app: false }, { at: 1400, frames: 3, app: false }, { at: 1500, frames: 3, app: true }, { at: 1650, frames: 4, app: true }, { at: 8000, frames: 90, app: true }];
  const run = summarize({
    marks: { 'game-installed': 1450, launched: 1500 },
    states,
    startup: { totalMs: 1700, steps: [{ id: 'page', ms: 100 }, { id: 'game-install', ms: 300 }] },
    readings: readings(steps),
    keys: [{ key: 'ok', at: 3000 }, { key: 'a', at: 4900 }],
  });
  assert.equal(run.installedMs, 1450);
  assert.equal(run.launchedMs, 1500);
  assert.equal(run.firstFrameMs, 1650);
  assert.equal(run.settledMs, 1600);
  assert.equal(run.atLaunch.busyMs, 400);
  assert.equal(run.atLaunch.regions, 5);
  assert.equal(run.atLaunch.compiledShare, 0.5);
  assert.deepEqual(run.steps, { page: 100, 'game-install': 300 });
  assert.equal(run.totalMs, 1700);
  assert.equal(run.stretches.length, 1);
  assert.equal(run.afterLastKey.ms, 2000);
  assert.equal(run.afterLastKey.instructionsM, 1200);
  // A stretch that was under way when the last key went down is not that key's.
  const early = summarize({ marks: { 'game-installed': 1450, launched: 1500 }, states, readings: readings(steps), keys: [{ key: 'a', at: 6000 }] });
  assert.equal(early.afterLastKey, null);
  assert.equal(run.frames, 90);
  // Nothing launched: nothing to say but the frames.
  const none = summarize({ marks: {}, states, readings: readings(steps) });
  assert.equal(none.launchedMs, null);
  assert.equal(none.settledMs, null);
  assert.equal(none.atLaunch, null);
});

test('the tables give every run and the median', () => {
  assert.equal(median([5, 1, 9]), 5);
  assert.equal(median([4, 2]), 3);
  assert.equal(median([null, undefined]), null);
  const record = (side, label, n, launched, error = null) => ({
    slug: 'game', browser: 'chrome', side, label, n, error, installedMs: 10, launchedMs: launched, firstFrameMs: launched + 5, settledMs: null,
    atLaunch: { busyMs: launched - 100, compileMs: 3 }, atSettled: null, afterLastKey: null, steps: { page: 100 + n, emulator: 300 },
  });
  // Grouped by label, not by side: another run's records with other labels stay apart.
  const records = [record('a', 'old', 1, 900), record('b', 'new', 1, 700), record('b', 'new', 2, 800), record('a', 'old', 2, 1000), record('a', 'old', 3, 0, 'the page reported: no'),
    record('a', 'base', 1, 5000)];
  const text = table(records);
  assert.match(text, /\| game \| chrome \| old \(1 failed\) \| 10, 10: \*\*10\*\* \| 900, 1000: \*\*950\*\* \|/);
  assert.match(text, /\| game \| chrome \| new \| 10, 10: \*\*10\*\* \| 700, 800: \*\*750\*\* \|/);
  assert.doesNotMatch(text, /\| settled \|/);
  assert.match(text, /\| game \| chrome \| base \| 10: \*\*10\*\* \| 5000: \*\*5000\*\* \|/);
  assert.match(stepsTable(records), /\| game \| chrome \| old \| 101, 102: \*\*102\*\* \| 300, 300: \*\*300\*\* \|/);
});
