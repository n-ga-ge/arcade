// The spin test's arithmetic (spincheck.mjs), without a browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { callRates, median, rates, summary, table } from './spincheck.mjs';

// A reading `seconds` into a session of a game that reads the time a million
// times a second, draws 30 pictures a second and, when `resting`, rests for
// six tenths of the time.
function reading(seconds, { resting = false, cpu = 1 } = {}) {
  const idle = resting ? 0.7 : 0.1;
  return {
    diag: {
      speed: {
        clockUs: 5e9 + seconds * 1e6, idleUs: seconds * 1e6 * idle, pausedUs: 0, calls: seconds * 2e6, callUs: seconds * 1e6 * (resting ? 0.1 : 0.6),
        instructions: seconds * 3e8,
        busiestCalls: [{ number: 0x44, name: 'time_now', count: seconds * 1e6 }, { number: 0x4d, name: 'dll_tls', count: seconds * 1e6 }, { number: 3, count: 7 }],
        timers: { fired: seconds * 40, lateUs: 0, maxLateUs: 2500, lateOver: { '1ms': seconds, '5ms': 0 } },
      },
      graphics: { frames: seconds * 30 },
      audio: { worklet: { underruns: 2 } },
    },
    waits: {
      spin: resting,
      spinning: {
        rests: resting ? seconds * 600 : 0, restMs: resting ? seconds * 600 : 0, ended: { time: resting ? seconds * 590 : 0, touched: resting ? seconds * 10 : 0, skipped: 0 },
        late: 0, guardMs: 0.1, proofs: { begun: resting ? seconds * 610 : 0, proven: resting ? seconds * 600 : 0, readings: resting ? seconds * 600 : 0, stored: 0, clockMoved: resting ? seconds * 10 : 0 },
        clocks: { time: { readings: seconds * 9e5, loopMs: seconds * 700 }, tick: { readings: 0, loopMs: 0 } },
      },
    },
    cpuSeconds: seconds * cpu,
  };
}

test('calls between two readings, most first, by name', () => {
  const made = callRates([{ number: 1, name: 'a', count: 100 }, { number: 2, count: 50 }], [{ number: 2, count: 250 }, { number: 1, name: 'a', count: 150 }, { number: 9, name: 'new', count: 1e6 }], 10);
  assert.deepEqual(made, [{ number: 2, name: '0x2', perSecond: 20 }, { number: 1, name: 'a', perSecond: 5 }]);
  assert.deepEqual(callRates(null, null, 1), []);
});

test('the rates of a stretch with the thread spinning', () => {
  const made = rates(reading(10), reading(20));
  assert.equal(made.seconds, 10);
  assert.equal(made.fps, 30);
  assert.equal(made.busy, 0.9);
  assert.equal(made.own, 0.667);
  assert.equal(made.mips, 300);
  assert.equal(made.mipsCode, 1000);
  assert.equal(made.callsPerSecond, 2e6);
  assert.equal(made.cpu, 1);
  assert.deepEqual(made.calls.map((call) => call.name), ['time_now', 'dll_tls']);
  assert.deepEqual(made.timers, { perSecond: 40, lateOver1ms: 10, lateOver5ms: 0, latestMs: 2.5 });
  assert.equal(made.rests.share, 0);
  assert.deepEqual(made.loopShare, { time: 0.7 });
  assert.equal(made.underruns, 0);
});

test('and with it resting', () => {
  const made = rates(reading(10, { resting: true, cpu: 0.4 }), reading(20, { resting: true, cpu: 0.4 }));
  assert.equal(made.busy, 0.3);
  assert.equal(made.cpu, 0.4);
  assert.equal(made.rests.perSecond, 600);
  assert.equal(made.rests.share, 0.6);
  assert.deepEqual(made.rests.ended, { time: 590, touched: 10, skipped: 0 });
  assert.deepEqual(made.rests.proofs, { begun: 610, proven: 600, readings: 600, stored: 0, clockMoved: 10 });
});

test('a clock that stood still gives nothing, and a build without the switch no rests', () => {
  assert.equal(rates(reading(10), reading(10)), null);
  const a = reading(10);
  const b = reading(20);
  a.waits = null;
  b.waits = null;
  a.cpuSeconds = null;
  const made = rates(a, b);
  assert.equal(made.rests.perSecond, 0);
  assert.deepEqual(made.rests.proofs, {});
  assert.equal(made.cpu, null);
});

test('rounds are summed up and tabled', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([]), null);
  const off = [rates(reading(10), reading(20)), rates(reading(30), reading(40))];
  const on = [rates(reading(10, { resting: true, cpu: 0.4 }), reading(20, { resting: true, cpu: 0.4 }))];
  const made = summary(off);
  assert.deepEqual(made.fps, { values: [30, 30], median: 30 });
  assert.equal(made.busy.median, 0.9);
  assert.equal(made.lateOver1ms, 20);
  assert.match(made.busiest, /^time_now 1000000, dll_tls 1000000$/);
  const text = table([{ slug: 'game', browser: 'chrome', rounds: [{ spin: 'off', rates: off[0] }, { spin: 'on', rates: on[0] }, { spin: 'off', rates: off[1] }] }]);
  assert.match(text, /\| game \| chrome \| off \| 30, 30: \*\*30\*\* \| 0\.9, 0\.9: \*\*0\.9\*\* \|/);
  assert.match(text, /\| game \| chrome \| on \| 30: \*\*30\*\* \| 0\.3: \*\*0\.3\*\* \|/);
});
