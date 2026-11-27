// The numbers of enhancespeed.mjs (enhancespeedcheck.mjs): modes, the
// difference of two readings, a mode's row, and the table.
import assert from 'node:assert/strict';
import test from 'node:test';

import { KIND, difference, parseMode, row, table } from './enhancespeedcheck.mjs';

// A reading of the emulator's counters `seconds` into a run in which every
// second has `fps` presents, `frames` 3D frames, `idle` of it idle, `callMs`
// in the emulator's own work and `mips` million instructions.
function reading(seconds, { fps = 20, frames = 10, idle = 0.25, callMs = 100, mips = 40, graphicsMs = 2, hits = 150, hooks = true, pausedS = 0 } = {}) {
  return {
    speed: { clockUs: 5e6 + (seconds + pausedS) * 1e6, pausedUs: pausedS * 1e6, idleUs: seconds * idle * 1e6, callUs: seconds * callMs * 1000, instructions: seconds * mips * 1e6 },
    graphics: { frames: seconds * fps, busyMs: seconds * fps * graphicsMs },
    begin: hooks ? seconds * frames : null,
    hits: hooks ? seconds * frames * hits : null,
  };
}

test('a mode is none, hooks, or a scale with an optional way to enlarge the flat picture', () => {
  assert.deepEqual(parseMode('none'), { name: 'none', profile: false, scale: 0, flat: null });
  assert.deepEqual(parseMode('hooks'), { name: 'hooks', profile: true, scale: 0, flat: null });
  assert.deepEqual(parseMode('1'), { name: '1x', profile: true, scale: 1, flat: null });
  assert.deepEqual(parseMode('4:sharp'), { name: '4x-sharp', profile: true, scale: 4, flat: 'sharp' });
  for (const bad of ['', '0', '9', '2x', '2:blurry', 'off', undefined]) assert.equal(parseMode(bad), null);
  assert.equal(KIND, 'n-ga.ge-enhance-speed');
});

test('two readings give what happened between them, pauses left out', () => {
  const made = difference(reading(2), reading(12));
  assert.deepEqual(made, { us: 10e6, idleUs: 2.5e6, callUs: 1e6, instructions: 400e6, presents: 200, graphicsMs: 400, begin: 100, hits: 15000 });
  // A pause in between is not time the game had.
  assert.equal(difference(reading(2), reading(12, { pausedS: 3 })).us, 10e6);
  // Without the profile there are no hooks to count.
  const plain = difference(reading(2, { hooks: false }), reading(12, { hooks: false }));
  assert.equal(plain.begin, null);
  assert.equal(plain.hits, null);
});

test('a row is per second and per 3D frame, over all its stretches', () => {
  const stretches = [difference(reading(0), reading(10)), difference(reading(20), reading(30))];
  assert.deepEqual(row(stretches), {
    seconds: 20, presents: 20, frames: 10, framesCounted: true, instrPerFrame: 4000, busy: 0.75, busyMs: 75, callMs: 10, hookHits: 150, graphicsMs: 2, mips: 40,
  });
});

test('without hooks the 3D frames are estimated from the presents', () => {
  const plain = [difference(reading(0, { hooks: false }), reading(10, { hooks: false }))];
  const estimated = row(plain, 0.5);
  assert.equal(estimated.framesCounted, false);
  assert.equal(estimated.frames, 10);
  assert.equal(estimated.instrPerFrame, 4000);
  assert.equal(estimated.hookHits, null);
  // Nothing to estimate from: the frame columns stay empty, the rest stands.
  const unknown = row(plain);
  assert.equal(unknown.frames, null);
  assert.equal(unknown.instrPerFrame, null);
  assert.equal(unknown.busyMs, null);
  assert.equal(unknown.presents, 20);
  assert.equal(unknown.busy, 0.75);
});

test('a stretch without frames gives no numbers per frame, and no error', () => {
  const still = [difference(reading(0, { fps: 0, frames: 0 }), reading(10, { fps: 0, frames: 0 }))];
  const made = row(still);
  assert.equal(made.frames, 0);
  assert.equal(made.instrPerFrame, null);
  assert.equal(made.graphicsMs, null);
});

test('the table marks estimates and shows what is not known as a dash', () => {
  const stretches = [difference(reading(0), reading(10))];
  const plain = [difference(reading(0, { hooks: false }), reading(10, { hooks: false }))];
  const text = table({ rows: [{ mode: 'none', factor: 1, ...row(plain, 0.5) }, { mode: '1x', factor: 4, ...row(stretches) }] });
  const lines = text.split('\n');
  assert.equal(lines.length, 4);
  assert.match(lines[2], /^\| none \| 1× \| 10 \(est\.\) \| 20 \| 4000 \| 0\.75 \| 75 \| 10 \| – \| 2 \|$/);
  assert.match(lines[3], /^\| 1x \| 4× \| 10 \| 20 \| 4000 \| 0\.75 \| 75 \| 10 \| 150 \| 2 \|$/);
});
