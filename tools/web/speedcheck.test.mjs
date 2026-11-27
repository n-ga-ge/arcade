// The speed test's rules (speedcheck.mjs): what is kept of a report, who sets
// the pace, the verdict, the headroom, the requirement, the table and the
// comparison. The stretches have the numbers measured in real games
// (docs/speed.md).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  LIMITS, NOISE, SPEED_KIND, capAt, compare, comparisonText, deviceShare, headroom, holds, measurement, merged, missed, pace, parseRequirement, rankOf,
  recentFps, recordsOf, steady, still, table, tally, unreachable, verdict,
} from './speedcheck.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// A stretch as measurement() returns it. Defaults: King of Fighters, which
// keeps its own pace on the reference laptop.
const made = (over = {}) => {
  const stretch = {
    factor: 1, seconds: 30, fps: 21.3, fpsWorst: 20, frames: 639, mips: 28, mipsCode: 128, busy: 0.22, own: 0.03, code: 0.19,
    waitMsPerFrame: 37, graphicsMs: 0.4, timersLate: 0, frameLimit: 60, slowFactor: 1, findings: ['game-limited'], ...over,
  };
  return { ...stretch, pace: 'pace' in over ? over.pace : pace(stretch) };
};
// The same game under the switch, as a processor `factor` times slower gives
// it while the work still fits: the busy share grows by the factor, the
// frames stay, the wait per frame shrinks.
const slowed = (factor, over = {}) => made({
  factor, slowFactor: factor, busy: Math.min(1, 0.22 * factor), mipsCode: 128 / factor, waitMsPerFrame: Math.max(1, 47 * (1 - 0.22 * factor)), findings: [], ...over,
});
// Shadowkey turning in its first room: this laptop sets the pace.
const SHADOWKEY = made({ fps: 16.9, fpsWorst: 14, frames: 507, mips: 95, mipsCode: 138, busy: 0.71, code: 0.66, waitMsPerFrame: 17, findings: [] });

// A diagnostics report with the parts the test reads.
const report = (speed = {}, extra = {}) => ({
  kind: 'eka2l1-web-diagnostics',
  v: 1,
  // The third is the test's own doing (it starts the game with persist=0) and is not kept.
  findings: [{ code: 'game-limited', level: 'info' }, { code: 'no-sound', level: 'warn' }, { code: 'saves-not-kept', level: 'info' }, { code: 'game-limited', level: 'info' }],
  sections: {
    speed: {
      data: {
        measuredS: 30, seconds: 30.04, fps: { average: 21.33, minimum: 20.02, tenth: 21 }, emulator: true, busy: 0.2214, own: 0.031, code: 0.19,
        frames: 640, waitMsPerFrame: 36.96, mips: 28.04, mipsCode: 128.33, timers: { fired: 2000, over20ms: 10 }, frameLimit: 60, ...speed,
      },
    },
    graphics: { data: { busyMsPerFrame: 0.412 } },
  },
  series: { t: [], fps: [], running: [] },
  ...extra,
});

test('pace: the rule is the one the player\'s diagnostics use', async (t) => {
  assert.equal(pace({ busy: 0.71, waitMsPerFrame: 17, frames: 507, seconds: 30, frameLimit: 60 }), 'device');
  assert.equal(pace({ busy: 0.22, waitMsPerFrame: 37, frames: 639, seconds: 30, frameLimit: 60 }), 'game');
  assert.equal(pace({ busy: 0.55, waitMsPerFrame: 30, frames: 450, seconds: 30, frameLimit: 60 }), null);
  // Busy, but with long waits per frame (few frames): not the device.
  assert.equal(pace({ busy: 0.8, waitMsPerFrame: 70, frames: 90, seconds: 30, frameLimit: 60 }), null);
  // At the emulator's frame limit the game has what it asked for.
  assert.equal(pace({ busy: 0.9, waitMsPerFrame: 2, frames: 1700, seconds: 30, frameLimit: 60 }), 'game');
  assert.equal(pace({ busy: null, waitMsPerFrame: 17 }), null);
  assert.equal(pace(null), null);

  // The page's own section, when the fork is checked out: the same limits
  // and the same answers. In a worktree without the submodule this part is
  // skipped (unit-tests.mjs says so for the page's tests too).
  const page = path.resolve(here, '..', '..', 'eka2l1', 'src', 'emu', 'web', 'shell', 'diag', 'speed.js');
  if (!fs.existsSync(page)) {
    t.diagnostic('the eka2l1 submodule is not checked out: not compared with the page\'s speed section');
    return;
  }
  const theirs = await import(pathToFileURL(page).href);
  for (const name of ['busy', 'busyWait', 'spare', 'spareWait', 'atLimit', 'refresh', 'refreshUnlimited', 'measured']) {
    assert.equal(LIMITS[name], theirs.LIMITS[name], `LIMITS.${name}`);
  }
  for (const busy of [0.1, 0.5, 0.51, 0.64, 0.65, 0.9, 1]) {
    for (const waitMsPerFrame of [1, 24, 25.1, 33, 33.4, 60]) {
      for (const [frames, frameLimit] of [[450, 60], [1700, 60], [450, 0], [450, null]]) {
        const data = { busy, waitMsPerFrame, frames, seconds: 30, frameLimit };
        assert.equal(pace(data), theirs.pace(data), JSON.stringify(data));
      }
    }
  }
});

test('measurement: the numbers kept of a report, rounded, with who set the pace', () => {
  const kept = measurement(report(), 1);
  assert.deepEqual(kept, {
    factor: 1, seconds: 30, fps: 21.3, fpsWorst: 20, frames: 640, mips: 28, mipsCode: 128.3, busy: 0.221, own: 0.031, code: 0.19, waitMsPerFrame: 37,
    graphicsMs: 0.41, timersLate: 0.005, frameLimit: 60, slowFactor: null, findings: ['game-limited', 'no-sound'], pace: 'game',
  });
  assert.equal(measurement(report({ slowFactor: 4 }), 4).slowFactor, 4);
  assert.equal(measurement(report(), 4).factor, 4);
});

test('measurement: a player that says who set the pace is believed', () => {
  // By the rule here these numbers are the game's pace; the page decided
  // before rounding, and its word counts.
  assert.equal(measurement(report({ pace: 'device' })).pace, 'device');
  assert.equal(measurement(report({ pace: null })).pace, null);
  assert.equal(measurement(report({ pace: 'something' })).pace, null);
  assert.equal(measurement(report()).pace, 'game', 'an older player is judged here');
});

test('measurement: what is no report gives nothing, and a report with parts missing gives what it has', () => {
  assert.equal(measurement(null), null);
  assert.equal(measurement({ kind: 'something-else' }), null);
  assert.equal(measurement({ kind: 'eka2l1-web-diagnostics', sections: {} }), null);
  // A build whose emulator does not answer: the frame rates only.
  const bare = measurement({ kind: 'eka2l1-web-diagnostics', sections: { speed: { data: { measuredS: 30, seconds: 0, fps: { average: 12, minimum: 10 }, emulator: false } } } });
  assert.equal(bare.fps, 12);
  assert.equal(bare.busy, null);
  assert.equal(bare.pace, null);
  assert.deepEqual(bare.findings, []);
  assert.equal(verdict(bare).verdict, 'unmeasured');
});

test('recentFps: the mean of the last seconds the game ran', () => {
  const series = (fps, running = fps.map(() => 1)) => ({ series: { fps, running } });
  assert.equal(recentFps(series([null, 5, 5, 20, 20, 20, 20, 21, 19, 20, 20, 20, 20]), 10), 20);
  // A pause ends the run of seconds; too few of them say nothing.
  assert.equal(recentFps(series([20, 20, 20, 20, 20, 20, 20, 20], [1, 1, 1, 1, 0, 1, 1, 1]), 10), null);
  assert.equal(recentFps(series([20, 20, 20, 20, 20, 20, 20, 20], [0, 0, 1, 1, 1, 1, 1, 1]), 10), 20);
  assert.equal(recentFps({}, 10), null);
});

test('verdict: this machine sets the pace, so the cap is not known', () => {
  const result = verdict(SHADOWKEY, [slowed(4, { fps: 4.5, busy: 0.9, waitMsPerFrame: 20 })]);
  assert.equal(result.verdict, 'device-bound@1x');
  assert.equal(result.headroom, null);
  assert.match(result.why[0], /busy 71% .* 17 ms per frame/);
});

test('verdict: a game that holds its pace at 4x', () => {
  // Busy 0.12 at 1x: four times that is still time to spare.
  const base = made({ busy: 0.12, waitMsPerFrame: 41 });
  const result = verdict(base, [slowed(4, { busy: 0.48, waitMsPerFrame: 24, fps: 21.1 })]);
  assert.equal(result.verdict, 'cap@4x');
  assert.equal(result.held, 4);
  // 4 * 0.65 / 0.48
  assert.equal(result.headroom, 5.4);
  assert.equal(result.why.length, 2);
});

test('verdict: the frames are there at 4x, but the device sets the pace: not held', () => {
  // King of Fighters: 0.22 busy, so at 4x the processor is busy 0.88 of the time.
  const result = verdict(made(), [slowed(4, { fps: 21.2 })]);
  assert.equal(result.verdict, 'cap@1x');
  assert.match(result.why[1], /at 4x the device sets the pace/);
  // 0.65 / 0.22 = 2.95 times slower is where the device takes over.
  assert.equal(result.headroom, 3);
});

test('verdict: fewer than nine tenths of the frames is not held, whoever sets the pace', () => {
  const at = (fps) => verdict(made({ fps: 20 }), [slowed(4, { fps, busy: 0.5, waitMsPerFrame: 40, pace: null })]).verdict;
  assert.equal(at(18), 'cap@4x');
  assert.equal(at(17.9), 'cap@1x');
});

test('verdict: a factor counts only when every lower one holds', () => {
  const base = made({ busy: 0.2 });
  const two = slowed(2, { busy: 0.4, waitMsPerFrame: 30 });
  const four = slowed(4, { busy: 0.8, waitMsPerFrame: 10 });
  assert.equal(verdict(base, [four, two]).verdict, 'cap@2x');
  // The estimate from 2x is 3.25; it lies between what held and what did not.
  assert.equal(verdict(base, [four, two]).headroom, 3.3);
  // 2x lost its pace (a hiccup, or not the same scene): 4x is not looked at.
  const lost = slowed(2, { fps: 12, busy: 0.4, waitMsPerFrame: 30 });
  const fine = slowed(4, { busy: 0.5, waitMsPerFrame: 30, pace: null });
  assert.equal(verdict(base, [fine, lost]).verdict, 'cap@1x');
  assert.equal(verdict(base, [fine, lost]).why.length, 2);
});

test('verdict: no slowed stretch (a player without the switch) is cap@1x with the estimate from 1x', () => {
  const result = verdict(made());
  assert.equal(result.verdict, 'cap@1x');
  assert.equal(result.held, 1);
  assert.equal(result.headroom, 3);
});

test('verdict: a picture that stands still is judged by the processor\'s time to spare and the work done', () => {
  const board = made({ fps: 0.2, fpsWorst: 0, frames: 6, busy: 0.05, mips: 6, waitMsPerFrame: 4750, findings: [] });
  assert.equal(still(board), true);
  assert.equal(still(made()), false);
  const spare = { ...board, factor: 4, busy: 0.2, mips: 5.9, fps: 0.1 };
  assert.equal(verdict(board, [spare]).verdict, 'cap@4x');
  // The waits per frame are long whatever the processor does, so the busy
  // share alone has to say that the device is flat out.
  assert.equal(holds(board, { ...spare, busy: 0.7 }).holds, false);
  // It ran a fifth of the instructions: the game did not get its work done.
  assert.equal(holds(board, { ...spare, mips: 1.2 }).holds, false);
  assert.match(holds(board, spare).why, /stands still/);
});

test('verdict: nothing to judge says what is missing', () => {
  assert.match(verdict(null).why[0], /no diagnostics report/);
  assert.match(verdict(made({ seconds: 4 })).why[0], /only 4 s of play/);
  assert.match(verdict(made({ busy: null })).why[0], /does not say how busy/);
  for (const nothing of [null, made({ seconds: 4 }), made({ busy: null })]) assert.equal(verdict(nothing).verdict, 'unmeasured');
  // A slowed stretch that could not be measured does not hold.
  assert.equal(verdict(made(), [made({ factor: 4, seconds: 3 })]).verdict, 'cap@1x');
});

test('headroom: bounded by what held and what did not', () => {
  assert.equal(headroom(made({ busy: 0.13 })), 5);
  assert.equal(headroom(made({ factor: 4, busy: 0.8 })), 4, 'it held at 4x, so at least 4');
  assert.equal(headroom(made({ busy: 0.1 }), made({ factor: 4 })), 4, 'it did not hold at 4x, so at most 4');
  // It kept four fifths of its frames at 4x: the limit was near 3.2, whatever 1x promised.
  assert.equal(headroom(made({ busy: 0.1 }), made({ factor: 4, fps: 17 })), 3.2);
  // ... but never under the factor that held.
  assert.equal(headroom(made({ factor: 2, busy: 0.2 }), made({ factor: 4, fps: 8 }), made()), 2);
  // A picture that stands still: the instructions run are what was kept.
  const board = made({ fps: 0.2, frames: 6, busy: 0.05, mips: 6 });
  assert.equal(headroom(board, { ...board, factor: 4, mips: 3 }), 2);
  assert.equal(headroom(made({ busy: 0 })), null);
  assert.equal(headroom(null), null);
});

test('deviceShare: a game that draws few frames is the device\'s only when it is busy nearly all the time', () => {
  assert.equal(deviceShare(made()), LIMITS.busy, '21 frames a second: 47 ms per frame');
  // 5 frames a second: 200 ms per frame, of which 33 ms may be waiting.
  const slow = made({ fps: 5, frames: 150, busy: 0.2, waitMsPerFrame: 160 });
  assert.equal(deviceShare(slow).toFixed(3), '0.833');
  assert.equal(deviceShare(made({ fps: 0.2, frames: 6 })), LIMITS.busy, 'a still picture has no frames to go by');
  // At 4x it is busy 0.8 of the time and still waits 40 ms per frame: by
  // the diagnostics' rule the device does not set the pace, and the headroom
  // agrees with the verdict.
  const result = verdict(slow, [{ ...slow, factor: 4, busy: 0.8, waitMsPerFrame: 40, pace: null }]);
  assert.equal(result.verdict, 'cap@4x');
  assert.equal(result.headroom, 4.2);
});

test('unreachable: a requirement no stretch is measured for', () => {
  assert.equal(unreachable('cap@4x', [4]), null);
  assert.equal(unreachable('cap@2x', [2, 4]), null);
  assert.equal(unreachable('cap@1x', [4]), null);
  assert.match(unreachable('cap@4x', [2]), /needs a stretch at 4x, and --factor is 2/);
});

test('steady: the second stretch at 1x must be near the first', () => {
  assert.equal(steady(made({ fps: 20 }), 19), true);
  assert.equal(steady(made({ fps: 20 }), 23), true);
  assert.equal(steady(made({ fps: 20 }), 16.9), false);
  assert.equal(steady(made({ fps: 20 }), null), null);
  assert.equal(steady(made({ fps: 0.2 }), 0.5), null, 'a still picture has no rate to compare');
});

test('rankOf and parseRequirement: the verdicts in order', () => {
  const order = ['unmeasured', 'device-bound@1x', 'cap@1x', 'cap@2x', 'cap@4x'];
  for (let i = 1; i < order.length; i++) assert.ok(rankOf(order[i]) > rankOf(order[i - 1]), `${order[i]} > ${order[i - 1]}`);
  assert.equal(capAt(4), 'cap@4x');
  assert.equal(capAt(2.5), 'cap@2.5x');
  assert.equal(parseRequirement('cap@4x'), 'cap@4x');
  assert.equal(parseRequirement('cap@1x'), 'cap@1x');
  for (const wrong of ['cap@4', '4x', 'device-bound@1x', '', undefined]) assert.equal(parseRequirement(wrong), null);
});

// A record as speedtest.mjs writes it.
const record = (slug, base, more = [], over = {}) => ({
  slug, browser: 'chrome', error: null, switch: true, moves: 'by itself', steady: true, measurements: [base, ...more], notes: [],
  shots: [`${slug}-chrome-1x.png`], ...verdict(base, more), ...over,
});

test('missed: a requirement that is not reached says why and what to do', () => {
  const fine = record('fine', made({ busy: 0.12 }), [slowed(4, { busy: 0.48, waitMsPerFrame: 24 })]);
  assert.deepEqual(missed(fine, 'cap@4x'), []);
  assert.deepEqual(missed(fine, 'cap@1x'), []);

  const lines = missed(record('king-of-fighters', made(), [slowed(4)]), 'cap@4x');
  assert.equal(lines[0], 'king-of-fighters (chrome): required cap@4x, got cap@1x');
  assert.ok(lines.some((line) => /at 4x the device sets the pace/.test(line)));
  assert.ok(lines.some((line) => /king-of-fighters-chrome-1x\.png/.test(line) && /docs\/speed\.md/.test(line)));

  const bound = missed(record('shadowkey', SHADOWKEY), 'cap@1x');
  assert.equal(bound[0], 'shadowkey (chrome): required cap@1x, got device-bound@1x');

  // A player without the switch cannot reach a slowed requirement, and is told so.
  const old = missed(record('fine', made(), [], { switch: false }), 'cap@4x');
  assert.ok(old.some((line) => /no slowdown switch/.test(line)));
  // Measured at 2x only.
  const two = missed(record('fine', made({ busy: 0.1 }), [slowed(2, { busy: 0.2, waitMsPerFrame: 38 })]), 'cap@4x');
  assert.ok(two.some((line) => /--factor 4/.test(line)));
  // Not measured at all.
  const none = missed({ slug: 'gone', browser: 'firefox', error: 'the game did not start within 90 s', verdict: 'unmeasured' }, 'cap@1x');
  assert.deepEqual(none, ['gone (firefox): required cap@1x, but the game could not be measured: the game did not start within 90 s']);
  // Not the same situation before and after.
  assert.ok(missed(record('fine', made(), [slowed(4)], { steady: false }), 'cap@4x').some((line) => /not in the same situation/.test(line)));
});

test('table: one row per record, worst news included', () => {
  const text = table([
    record('shadowkey', SHADOWKEY, [slowed(4, { fps: 4.5, fpsWorst: 4, busy: 0.9, waitMsPerFrame: 20, mipsCode: 34, findings: ['cpu-bound'] })]),
    record('king-of-fighters', made(), [slowed(4)], { steady: false }),
    { slug: 'gone', browser: 'chrome', error: 'the game did not start within 90 s', measurements: [] },
  ]);
  const rows = text.split('\n');
  assert.equal(rows.length, 5);
  // Sorted by game.
  assert.match(rows[2], /^\| gone \| chrome \| not measured .* the game did not start within 90 s \|$/);
  assert.match(rows[3], /^\| king-of-fighters \| chrome \| cap@1x \| 3× \| 21\.3 \(20\) \| 4×: 21\.3 \(20\) .* game-limited \/ none \| by itself; not steady \|$/);
  assert.match(rows[4], /^\| shadowkey \| chrome \| device-bound@1x \| – \| 16\.9 \(14\) \| 4×: 4\.5 \(4\) \| 138 → 34 \| 0\.71 → 0\.9 .* none \/ cpu-bound \| by itself \|$/);
  assert.deepEqual(tally([record('a', SHADOWKEY), record('b', made()), record('c', made()), { slug: 'gone', browser: 'chrome', error: 'x' }]),
    [['not measured', 1], ['device-bound@1x', 1], ['cap@1x', 2]]);
});

test('recordsOf and merged: a result file is added to, one record per game and browser', () => {
  assert.throws(() => recordsOf({ kind: 'eka2l1-web-diagnostics' }, 'old.json'), /old\.json is not a result of the speed test/);
  assert.throws(() => recordsOf({ kind: SPEED_KIND }), /no records/);
  const old = [record('a', made()), record('b', made()), record('a', made(), [], { browser: 'firefox' })];
  const fresh = [record('a', SHADOWKEY), record('c', made())];
  const all = merged(old, fresh);
  assert.deepEqual(all.map((entry) => `${entry.slug} ${entry.browser} ${entry.verdict}`),
    ['a chrome device-bound@1x', 'a firefox cap@1x', 'b chrome cap@1x', 'c chrome cap@1x']);
  assert.deepEqual(recordsOf({ kind: SPEED_KIND, records: all }), all);
});

test('compare: what changed, by how much, and in which sense', () => {
  const before = [
    record('shadowkey', SHADOWKEY, [slowed(4, { fps: 4.5, busy: 0.9, waitMsPerFrame: 20, mipsCode: 34 })]),
    record('king-of-fighters', made(), [slowed(4)]),
    record('same', made(), [slowed(4)]),
    record('left', made()),
  ];
  const after = [
    // Twice as fast an interpreter: the cap shows at 1x, and 4x draws twice the frames.
    record('shadowkey', made({ fps: 20.4, mipsCode: 280, busy: 0.4, waitMsPerFrame: 29 }), [slowed(4, { fps: 9.1, busy: 0.9, waitMsPerFrame: 9, mipsCode: 70 })]),
    record('king-of-fighters', made({ busy: 0.11, mipsCode: 256 }), [slowed(4, { busy: 0.44, waitMsPerFrame: 26, mipsCode: 64 })]),
    // Within the noise.
    record('same', made({ fps: 21.9, mipsCode: 133 }), [slowed(4, { fps: 20.6, mipsCode: 31 })]),
    record('new', made()),
  ];
  const result = compare(before, after);
  assert.deepEqual(result.rows.map((row) => `${row.slug} ${row.change}`), ['king-of-fighters better', 'same same', 'shadowkey better']);
  assert.deepEqual(result.onlyOld, ['left chrome']);
  assert.deepEqual(result.onlyNew, ['new chrome']);
  assert.deepEqual([result.better, result.worse, result.same], [2, 0, 1]);

  const shadowkey = result.rows[2];
  assert.deepEqual(shadowkey.verdict, { old: 'device-bound@1x', new: 'cap@1x', change: 'better' });
  const fps4 = shadowkey.numbers.find((number) => number.factor === 4 && number.name === 'fps');
  assert.deepEqual(fps4, { factor: 4, name: 'fps', label: 'frames/s', old: 4.5, new: 9.1, change: 1.022, sense: 'better' });
  // Less busy is better.
  assert.equal(result.rows[0].numbers.find((number) => number.factor === 1 && number.name === 'busy').sense, 'better');
  assert.deepEqual(result.rows[0].headroom, { old: 3, new: 5.9, times: 1.97 });

  // The other way round it is worse.
  const back = compare(after, before);
  assert.deepEqual(back.rows.map((row) => row.change), ['worse', 'same', 'worse']);

  // Same verdict, slower at the highest factor both measured: worse.
  const slower = compare([record('x', made(), [slowed(4)])], [record('x', made(), [slowed(4, { mipsCode: 128 / 4 * (1 - NOISE - 0.05) })])]);
  assert.equal(slower.rows[0].change, 'worse');

  const text = comparisonText(result);
  assert.match(text, /^BETTER king-of-fighters \(chrome\): cap@1x → cap@4x, headroom 3× → 5\.9× \(1\.97 times\)$/m);
  assert.match(text, /^BETTER shadowkey \(chrome\): device-bound@1x → cap@1x, headroom – → 1\.6×$/m);
  assert.match(text, /at 4x: frames\/s 4\.5 → 9\.1 \(\+102%, better\); mipsCode 34 → 70 \(\+106%, better\)/);
  assert.match(text, /^only in the old file: left chrome$/m);
  assert.match(text, /^3 compared: 2 better, 0 worse, 1 the same/m);
});

test('compare: a game that could not be measured in one of the files', () => {
  const gone = { slug: 'a', browser: 'chrome', error: 'the game crashed', verdict: 'unmeasured', headroom: null, measurements: [] };
  const result = compare([record('a', made())], [gone]);
  assert.deepEqual(result.rows[0].verdict, { old: 'cap@1x', new: 'not measured', change: 'worse' });
  assert.equal(compare([gone], [record('a', made())]).rows[0].change, 'better');
});
