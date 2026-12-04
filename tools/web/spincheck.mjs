// The spin test's arithmetic (spintest.mjs), kept apart from the browser so
// that it can be tested without one (spincheck.test.mjs, run by `npm test`).
//
// A reading is what the page knows at one moment: GET /v1/web/diag, GET
// /v1/web/waits, the frames the page counted and the processor time the
// browser's processes have used. Two readings a few seconds apart give the
// rates of the stretch between them.

export const SPIN_KIND = 'n-ga.ge-spintest';
export const SPIN_VERSION = 1;

const number = (value) => (Number.isFinite(value) ? value : 0);
const round = (value, digits = 0) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

// The system calls made between two readings, most first: { number, name,
// perSecond }. `busiestCalls` lists the calls made most since the start, so a
// call that is not among them in both readings is left out.
export function callRates(before, after, seconds) {
  const earlier = new Map((before || []).map((call) => [call.number, call.count]));
  return (after || [])
    .filter((call) => earlier.has(call.number))
    .map((call) => ({ number: call.number, name: call.name || `0x${call.number.toString(16)}`, perSecond: round((call.count - earlier.get(call.number)) / seconds) }))
    .filter((call) => call.perSecond > 0)
    .sort((a, b) => b.perSecond - a.perSecond);
}

// What the stretch between two readings came to.
//
//   seconds        its length on the emulator's clock
//   fps            pictures shown a second
//   busy           the share of the time the thread that runs the guest
//                  worked (neither waited for a thread to run, nor rested in
//                  a loop on the clock, nor was paused)
//   own            the share of that work that was the emulator's own
//   mips           million guest instructions a second of the whole stretch
//   mipsCode       the same for a second of the guest's own code running
//                  (the stretch less the waits and the emulator's own work)
//   callsPerSecond system calls a second, and `calls` the busiest by name
//   cpu            processor time of the browser's processes, in cores
//   timers         timers fired a second, how many were more than 1 ms and
//                  more than 5 ms late, and the latest of the whole session
//   rests          rests of a spinning thread a second, the share of the time
//                  they were, why they ended (a second), those that ended
//                  after their step, and the proofs that came before them: a
//                  second begun and proven, and the others by reason
//   loopShare      the share of the guest's time that went into loops on a
//                  clock, by clock
//   underruns      audio buffers the worklet ran out of
export function rates(a, b) {
  const sa = a.diag.speed;
  const sb = b.diag.speed;
  const wallUs = number(sb.clockUs) - number(sa.clockUs);
  const seconds = wallUs / 1e6;
  if (!(seconds > 0)) return null;
  const waitedUs = (number(sb.idleUs) - number(sa.idleUs)) + (number(sb.pausedUs) - number(sa.pausedUs));
  const workedUs = Math.max(0, wallUs - waitedUs);
  const callUs = number(sb.callUs) - number(sa.callUs);
  const late = (reading, step) => number(reading.timers && reading.timers.lateOver && reading.timers.lateOver[step]);
  const spinA = (a.waits && a.waits.spinning) || {};
  const spinB = (b.waits && b.waits.spinning) || {};
  const ended = {};
  for (const [why, count] of Object.entries(spinB.ended || {})) ended[why] = round((count - number((spinA.ended || {})[why])) / seconds);
  const proofs = {};
  for (const [what, count] of Object.entries(spinB.proofs || {})) proofs[what] = round((count - number((spinA.proofs || {})[what])) / seconds);
  const loopShare = {};
  for (const [clock, value] of Object.entries(spinB.clocks || {})) {
    const share = (number(value.loopMs) - number(((spinA.clocks || {})[clock] || {}).loopMs)) / (seconds * 1000);
    if (share > 0.0005) loopShare[clock] = round(share, 3);
  }
  const underruns = (reading) => number(reading.diag.audio && reading.diag.audio.worklet && reading.diag.audio.worklet.underruns);
  return {
    seconds: round(seconds, 2),
    fps: round((number(b.diag.graphics.frames) - number(a.diag.graphics.frames)) / seconds, 1),
    busy: round(workedUs / wallUs, 3),
    own: workedUs > 0 ? round(Math.min(1, callUs / workedUs), 3) : 0,
    mips: round((number(sb.instructions) - number(sa.instructions)) / seconds / 1e6),
    mipsCode: workedUs - callUs > 0 ? round((number(sb.instructions) - number(sa.instructions)) / (workedUs - callUs)) : null,
    callsPerSecond: round((number(sb.calls) - number(sa.calls)) / seconds),
    calls: callRates(sa.busiestCalls, sb.busiestCalls, seconds).slice(0, 5),
    cpu: a.cpuSeconds !== null && b.cpuSeconds !== null ? round((b.cpuSeconds - a.cpuSeconds) / seconds, 2) : null,
    timers: {
      perSecond: round((number(sb.timers.fired) - number(sa.timers.fired)) / seconds),
      lateOver1ms: late(sb, '1ms') - late(sa, '1ms'),
      lateOver5ms: late(sb, '5ms') - late(sa, '5ms'),
      latestMs: round(number(sb.timers.maxLateUs) / 1000, 1),
    },
    rests: {
      perSecond: round((number(spinB.rests) - number(spinA.rests)) / seconds),
      share: round((number(spinB.restMs) - number(spinA.restMs)) / (seconds * 1000), 3),
      ended,
      late: number(spinB.late) - number(spinA.late),
      guardMs: number(spinB.guardMs),
      proofs,
    },
    loopShare,
    underruns: underruns(b) - underruns(a),
  };
}

export const median = (values) => {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((x, y) => x - y);
  if (!sorted.length) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// One line of a game's rounds with the switch one way: every round's value
// and the median, for the columns that are compared.
export function summary(rows) {
  const column = (pick, digits) => {
    const values = rows.map(pick);
    const middle = median(values);
    return { values, median: middle === null ? null : round(middle, digits) };
  };
  const busiest = rows.length && rows[0].calls.length ? rows[0].calls.slice(0, 3).map((call) => `${call.name} ${call.perSecond}`).join(', ') : '';
  return {
    fps: column((row) => row.fps, 1),
    busy: column((row) => row.busy, 3),
    own: column((row) => row.own, 3),
    cpu: column((row) => row.cpu, 2),
    mips: column((row) => row.mips, 0),
    mipsCode: column((row) => row.mipsCode, 0),
    callsPerSecond: column((row) => row.callsPerSecond, 0),
    restShare: column((row) => row.rests.share, 3),
    lateOver1ms: rows.reduce((sum, row) => sum + row.timers.lateOver1ms, 0),
    lateOver5ms: rows.reduce((sum, row) => sum + row.timers.lateOver5ms, 0),
    underruns: rows.reduce((sum, row) => sum + row.underruns, 0),
    busiest,
  };
}

// The table of a result: for each game and browser the switch off and on.
export function table(records) {
  const lines = [
    '| Game | Browser | Rests | Frames a second | Busy | Own | Browser cores | Calls a second | Rest share | Timers late over 1 ms | Busiest calls |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const record of records) {
    for (const state of ['off', 'on']) {
      const rows = (record.rounds || []).filter((round) => round.spin === state).map((round) => round.rates);
      if (!rows.length) continue;
      const s = summary(rows);
      const cell = (c) => (c.median === null ? '–' : `${c.values.join(', ')}: **${c.median}**`);
      lines.push(`| ${record.slug} | ${record.browser} | ${state} | ${cell(s.fps)} | ${cell(s.busy)} | ${cell(s.own)} | ${cell(s.cpu)} | ${cell(s.callsPerSecond)} | ${cell(s.restShare)} | ${s.lateOver1ms} | ${s.busiest} |`);
    }
  }
  return lines.join('\n');
}
