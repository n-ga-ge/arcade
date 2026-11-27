// The parts of the speed test (speedtest.mjs) that need no browser: what is
// kept of a diagnostics report, who sets the pace, the verdict and the
// headroom, the table and the comparison of two result files. Kept apart so
// they can be tested by themselves (speedcheck.test.mjs). docs/speed.md has
// what the numbers mean.

export const SPEED_KIND = 'n-ga.ge-speed';
export const SPEED_VERSION = 1;

// What decides. The first block is the rule of the player's diagnostics for
// "who sets the pace" (LIMITS in the fork's shell/diag/speed.js; the unit test
// holds the two together when the fork is checked out).
export const LIMITS = {
  busy: 0.65,
  busyWait: 2,
  spare: 0.5,
  spareWait: 1.5,
  atLimit: 0.9,
  refresh: 60,
  refreshUnlimited: 240,
  // Shortest stretch, in seconds of the emulator's clock, a verdict is made from.
  measured: 10,
  // A slowed game holds its pace when it draws at least this share of the
  // frames it drew at 1x.
  holds: 0.9,
  // Under this many frames a second the picture stands still (a board that
  // waits for a move, a menu): the frame rate then says nothing, and the
  // instructions run per second are compared in its place.
  still: 1,
  // The second stretch at 1x, after the slowed one, must come within this
  // share of the first one's frame rate, or the game was not in the same
  // situation for both and the comparison is not sound.
  steady: 0.15,
};

// Findings that are the test's own doing and say nothing about the game: it
// starts every game with `persist=0`, so that no run meets another's saves.
export const OWN_DOING = ['saves-not-kept'];

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const own = (value, key) => (value !== null && typeof value === 'object' && Object.hasOwn(value, key) ? value[key] : undefined);
const at = (value, path) => path.split('.').reduce(own, value);
const round = (value, digits) => (finite(value) === null ? null : Number(value.toFixed(digits)));

// The time between two refreshes of the emulated screen, in milliseconds.
export function refreshMs(data) {
  const limit = data && data.frameLimit;
  return 1000 / (limit > 0 ? limit : limit === 0 ? LIMITS.refreshUnlimited : LIMITS.refresh);
}

// Who sets the pace, as the player's diagnostics decide it: 'device' when the
// emulated processor is busy most of the time and the game waits little per
// frame, 'game' when it waits most of the time and long per frame or draws
// all the frames the emulator allows, null when neither is clear. `data` has
// { busy, waitMsPerFrame, frames, seconds, frameLimit }.
export function pace(data) {
  if (!data || finite(data.busy) === null || finite(data.waitMsPerFrame) === null) return null;
  const refresh = refreshMs(data);
  if (data.frameLimit > 0 && data.seconds > 0 && data.frames / data.seconds >= LIMITS.atLimit * data.frameLimit) return 'game';
  if (data.busy >= LIMITS.busy && data.waitMsPerFrame < LIMITS.busyWait * refresh) return 'device';
  if (data.busy <= LIMITS.spare && data.waitMsPerFrame > LIMITS.spareWait * refresh) return 'game';
  return null;
}

// What one stretch of play came to, from the diagnostics report read at its
// end (`eka2l1Page.diag.report()`): the numbers the test keeps, who set the
// pace, and the codes of the findings. `factor` is what the slowdown switch
// was set to. null when `report` is no diagnostics report or has no speed
// section (a player without diagnostics).
export function measurement(report, factor = 1) {
  if (own(report, 'kind') !== 'eka2l1-web-diagnostics') return null;
  const speed = at(report, 'sections.speed.data');
  if (!speed || typeof speed !== 'object') return null;
  const findings = Array.isArray(report.findings) ? report.findings : [];
  const timers = own(speed, 'timers');
  const fired = finite(own(timers, 'fired'));
  const made = {
    factor,
    // Seconds by the emulator's clock, pauses left out; 0 on a build whose
    // emulator does not say how busy it is.
    seconds: round(speed.seconds, 1) || 0,
    fps: round(at(speed, 'fps.average'), 1),
    fpsWorst: round(at(speed, 'fps.minimum'), 1),
    frames: finite(speed.frames),
    // Millions of instructions a second: as the game ran, and per second of
    // interpreting the game's code (how fast the device runs it).
    mips: round(speed.mips, 1),
    mipsCode: round(speed.mipsCode, 1),
    // Shares of the time: the emulated processor did not wait; of that, the
    // emulator's own work and the game's code.
    busy: round(speed.busy, 3),
    own: round(speed.own, 3),
    code: round(speed.code, 3),
    waitMsPerFrame: round(speed.waitMsPerFrame, 1),
    graphicsMs: round(at(report, 'sections.graphics.data.busyMsPerFrame'), 2),
    timersLate: fired ? round(finite(own(timers, 'over20ms')) / fired, 4) : null,
    frameLimit: finite(speed.frameLimit),
    // What the report itself says the switch was set to (null: a player
    // without the switch).
    slowFactor: finite(speed.slowFactor),
    // The codes of the findings, worst first, without the test's own doing.
    findings: [...new Set(findings.map((finding) => own(finding, 'code')).filter((code) => typeof code === 'string' && !OWN_DOING.includes(code)))],
  };
  // Who set the pace. A player that says so itself is believed (it decides
  // from the numbers before they were rounded); an older one is judged here,
  // by the same rule.
  made.pace = Object.hasOwn(speed, 'pace') ? (['device', 'game'].includes(speed.pace) ? speed.pace : null) : pace(made);
  return made;
}

// The mean of the last `seconds` whole-second frame rates of a report's
// series (what the page saw each second), or null. For the short second
// stretch at 1x, which is shorter than the half minute a report measures over.
export function recentFps(report, seconds) {
  const fps = at(report, 'series.fps');
  const running = at(report, 'series.running');
  if (!Array.isArray(fps) || !Array.isArray(running)) return null;
  const rates = [];
  for (let i = fps.length - 1; i >= 0 && rates.length < seconds; i--) {
    if (!running[i] || finite(fps[i]) === null) break;
    rates.push(fps[i]);
  }
  if (rates.length < Math.min(seconds, 5)) return null;
  return round(rates.reduce((sum, rate) => sum + rate, 0) / rates.length, 1);
}

const usable = (made) => Boolean(made) && made.seconds >= LIMITS.measured && finite(made.busy) !== null;

// Does the picture stand still in this stretch?
export const still = (made) => !(made.fps >= LIMITS.still);

// Does the slowed stretch hold the pace of the one at 1x? { holds, why }.
export function holds(base, slowed) {
  if (!usable(slowed)) return { holds: false, why: `the stretch at ${slowed ? slowed.factor : '?'}x could not be measured` };
  const at = `at ${slowed.factor}x`;
  if (slowed.pace === 'device') {
    return { holds: false, why: `${at} the device sets the pace (busy ${percent(slowed.busy)}, ${slowed.waitMsPerFrame} ms of waiting per frame)` };
  }
  if (still(base)) {
    // No frame rate to hold. The game must still have time to spare and do
    // the work it did: as many instructions a second.
    if (slowed.busy >= LIMITS.busy) return { holds: false, why: `${at} the emulated processor is busy ${percent(slowed.busy)} of the time` };
    if (finite(base.mips) !== null && finite(slowed.mips) !== null && slowed.mips < LIMITS.holds * base.mips) {
      return { holds: false, why: `${at} it ran ${slowed.mips} million instructions a second for ${base.mips} at 1x` };
    }
    return { holds: true, why: `${at} the picture stands still as at 1x and the processor is busy ${percent(slowed.busy)} of the time` };
  }
  if (!(slowed.fps >= LIMITS.holds * base.fps)) {
    return { holds: false, why: `${at} it drew ${slowed.fps} frames a second for ${base.fps} at 1x (${percent(slowed.fps / base.fps)})` };
  }
  return { holds: true, why: `${at} it drew ${slowed.fps} frames a second for ${base.fps} at 1x and the device does not set the pace` };
}

// The verdicts, worst first. `cap@<F>x` ranks by its factor.
export function rankOf(verdict) {
  if (verdict === 'device-bound@1x') return 0;
  const cap = /^cap@(\d+(?:\.\d+)?)x$/.exec(verdict || '');
  return cap ? Number(cap[1]) : -1;
}

export const capAt = (factor) => `cap@${Number(factor)}x`;

// The verdict for one game in one browser.
//   base     the stretch at 1x
//   slowed   the stretches under the slowdown switch, any order (none on a
//            player without the switch)
// Returns { verdict, headroom, held, why }:
//   verdict  'unmeasured' (nothing to judge: `why` says what is missing),
//            'device-bound@1x' (even this machine sets the pace, so the
//            game's own cap is not known), 'cap@1x' (at 1x the device does
//            not set the pace), 'cap@<F>x' (at factor F it still holds: at
//            least nine tenths of the frames of 1x, and the device still
//            does not set the pace). A factor counts only when every lower
//            one measured holds too.
//   headroom how many times slower the processor may be before the device
//            sets the pace: an estimate, see headroom(). null when unknown.
//   held     the highest factor that holds (1 when none)
//   why      one sentence per decision, for a person
export function verdict(base, slowed = []) {
  if (!usable(base)) {
    const why = !base ? 'the player gave no diagnostics report'
      : !(base.seconds >= LIMITS.measured) ? `only ${base.seconds} s of play were measured at 1x (${LIMITS.measured} are needed)`
        : 'this build of the emulator does not say how busy its processor is';
    return { verdict: 'unmeasured', headroom: null, held: null, why: [why] };
  }
  if (base.pace === 'device') {
    return {
      verdict: 'device-bound@1x',
      headroom: null,
      held: null,
      why: [`at 1x the emulated processor was busy ${percent(base.busy)} of the time and the game waited ${base.waitMsPerFrame} ms per frame: this machine sets the pace, so the game's own cap is not known`],
    };
  }
  const why = [`at 1x the device does not set the pace (busy ${percent(base.busy)}, ${base.waitMsPerFrame} ms of waiting per frame, ${base.fps} frames a second)`];
  let held = base;
  let failed = null;
  for (const stretch of [...slowed].filter(Boolean).sort((p, q) => p.factor - q.factor)) {
    const result = holds(base, stretch);
    why.push(result.why);
    if (!result.holds) {
      failed = stretch;
      break;
    }
    held = stretch;
  }
  return { verdict: capAt(held.factor), headroom: headroom(held, failed, base), held: held.factor, why };
}

// The busy share from which the device sets the pace of this stretch, by the
// rule of pace(): busy at least LIMITS.busy of the time, and less than
// LIMITS.busyWait refreshes of waiting per frame. For a game that draws few
// frames the second condition is the later one: at 5 frames a second a frame
// has 200 ms, and 33 ms of waiting are left only when the processor is busy
// five sixths of the time. A picture that stands still has no frames to go
// by and gets the first.
export function deviceShare(made) {
  if (still(made) || !(made.frames > 0) || !(made.seconds > 0)) return LIMITS.busy;
  const frameMs = (1000 * made.seconds) / made.frames;
  return Math.max(LIMITS.busy, 1 - (LIMITS.busyWait * refreshMs(made)) / frameMs);
}

// How many times slower the processor may be before the device sets the pace.
// An estimate: the emulated processor's busy share grows in step with the
// slowdown, so from the highest factor that held (`held`, the stretch at 1x
// when none did) it is factor * deviceShare / busy there. It is bounded by
// what was measured. At least the factor that held. And when a factor did
// not hold (`failed`), at most that factor times the share of its pace the
// game kept there (frames a second, or instructions for a picture that
// stands still, against `base`, the stretch at 1x): a game that kept four
// fifths of its frames at 4x was at its limit near 3.2.
export function headroom(held, failed = null, base = held) {
  if (!held || !(held.busy > 0)) return null;
  let estimate = (held.factor * deviceShare(held)) / held.busy;
  if (failed) {
    const [was, is] = still(base) ? [base.mips, failed.mips] : [base.fps, failed.fps];
    const kept = was > 0 && finite(is) !== null ? Math.min(1, is / was) : 1;
    estimate = Math.min(estimate, failed.factor * kept);
  }
  return round(Math.max(estimate, held.factor), 1);
}

// Was the game in the same situation after the slowed stretch as before it?
// `again` is the frame rate of the second stretch at 1x. null when it was not
// measured or the picture stood still.
export function steady(base, again) {
  if (!base || finite(again) === null || still(base)) return null;
  return Math.abs(again - base.fps) <= LIMITS.steady * base.fps;
}

function percent(share) {
  return finite(share) === null ? '?' : `${Math.round(share * 100)}%`;
}

// --- requirements -------------------------------------------------------------------

// The verdict a record must reach, from `--require`: 'cap@1x' or 'cap@<F>x'.
export function parseRequirement(text) {
  if (text === 'cap@1x' || /^cap@\d+(\.\d+)?x$/.test(text || '')) return text;
  return null;
}

// Why no run with these factors can reach `required`, or null when one can:
// for the command line, before anything is measured.
export function unreachable(required, factors) {
  const factor = rankOf(required);
  if (factor <= 1 || factors.includes(factor)) return null;
  return `--require ${required} needs a stretch at ${factor}x, and --factor is ${factors.join(',')}`;
}

// Why a record misses `required`, as lines a person can act on; [] when it
// reaches it.
export function missed(record, required) {
  const name = `${record.slug} (${record.browser})`;
  if (record.error) return [`${name}: required ${required}, but the game could not be measured: ${record.error}`];
  if (rankOf(record.verdict) >= rankOf(required)) return [];
  const lines = [`${name}: required ${required}, got ${record.verdict}`];
  for (const reason of record.why || []) lines.push(`  ${reason}`);
  const factor = rankOf(required);
  if (factor > 1 && record.switch === false) {
    lines.push('  this player has no slowdown switch (PATCH /v1/web/slow), so nothing was measured above 1x: test a build that has it (--bin)');
  } else if (factor > 1 && !(record.measurements || []).some((made) => made.factor === factor)) {
    lines.push(`  nothing was measured at ${factor}x: run with --factor ${factor}`);
  }
  if (record.steady === false) lines.push('  the game was not in the same situation before and after the slowed stretch (see the screenshots): the comparison may be off');
  lines.push(`  look at the screenshots (${(record.shots || []).join(', ') || 'none kept'}) and docs/speed.md ("Reading a verdict")`);
  return lines;
}

// --- the table ----------------------------------------------------------------------

const cell = (value, unit = '') => (value === null || value === undefined ? '–' : `${value}${unit}`);
const stretchAt = (record, factor) => (record.measurements || []).find((made) => made.factor === factor) || null;
const slowedOf = (record) => (record.measurements || []).filter((made) => made.factor > 1).sort((p, q) => q.factor - p.factor)[0] || null;

export const bySlugAndBrowser = (p, q) => p.slug.localeCompare(q.slug) || p.browser.localeCompare(q.browser);

// The table of a result file's records, as Markdown.
export function table(records) {
  const lines = [
    '| Game | Browser | Verdict | Headroom | Frames/s at 1x (worst second) | Slowed (worst second) | `mipsCode` 1x → slowed | Busy 1x → slowed | Wait per frame 1x → slowed | Graphics ms per frame | Findings 1x / slowed | Picture |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const record of [...records].sort(bySlugAndBrowser)) {
    const base = stretchAt(record, 1);
    const slowed = slowedOf(record);
    if (record.error || !base) {
      lines.push(`| ${record.slug} | ${record.browser} | not measured | – | – | – | – | – | – | – | – | ${record.error || 'no stretch at 1x'} |`);
      continue;
    }
    const pair = (name, unit = '') => `${cell(base[name], unit)} → ${slowed ? cell(slowed[name], unit) : '–'}`;
    const codes = (made) => (made ? made.findings.join(', ') || 'none' : '–');
    const marks = [record.moves || 'stands still', record.steady === false ? 'not steady' : null].filter(Boolean).join('; ');
    lines.push(`| ${record.slug} | ${record.browser} | ${record.verdict} | ${record.headroom === null ? '–' : `${record.headroom}×`}`
      + ` | ${cell(base.fps)} (${cell(base.fpsWorst)}) | ${slowed ? `${slowed.factor}×: ${cell(slowed.fps)} (${cell(slowed.fpsWorst)})` : '–'}`
      + ` | ${pair('mipsCode')} | ${pair('busy')} | ${pair('waitMsPerFrame', ' ms')} | ${pair('graphicsMs')}`
      + ` | ${codes(base)} / ${codes(slowed)} | ${marks} |`);
  }
  return lines.join('\n');
}

// How many records have each verdict, worst first: [[verdict, count], ...].
export function tally(records) {
  const counts = new Map();
  for (const record of records) {
    const name = record.error ? 'not measured' : record.verdict;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts].sort((p, q) => rankOf(p[0]) - rankOf(q[0]) || p[0].localeCompare(q[0]));
}

// --- a result file --------------------------------------------------------------------

// The records of a result file, or an error that says what is wrong with it.
export function recordsOf(file, name = 'the file') {
  if (own(file, 'kind') !== SPEED_KIND) throw new Error(`${name} is not a result of the speed test (kind is not "${SPEED_KIND}")`);
  if (!Array.isArray(file.records)) throw new Error(`${name} has no records`);
  return file.records;
}

// The records of `old` with those of `fresh` put in their places: one record
// per game and browser, so that a table can be made one game at a time.
export function merged(old, fresh) {
  const key = (record) => `${record.slug} ${record.browser}`;
  const replaced = new Set(fresh.map(key));
  return [...old.filter((record) => !replaced.has(key(record))), ...fresh].sort(bySlugAndBrowser);
}

// --- comparing two result files -----------------------------------------------------------

// A change smaller than this share is noise: two runs of one build on a quiet
// machine differ by about that (docs/speed.md, "How steady the numbers are").
export const NOISE = 0.1;

const NUMBERS = [
  { name: 'fps', label: 'frames/s', better: 1 },
  { name: 'mipsCode', label: 'mipsCode', better: 1 },
  { name: 'busy', label: 'busy', better: -1 },
  // Shown for what it says about who sets the pace; neither direction is better.
  { name: 'waitMsPerFrame', label: 'wait per frame (ms)', better: 0 },
];

// What changed between two result files, per game and browser both have:
//   { rows: [{ slug, browser, verdict: { old, new, change }, headroom: { old, new, times },
//              numbers: [{ factor, name, label, old, new, change (share), sense }] }],
//     onlyOld: [...], onlyNew: [...], better, worse, same }
// `sense` is 'better', 'worse' or 'same' (within NOISE); `change` of a
// verdict the same three words by its rank. A row counts as better when its
// verdict is, or else when the frame rate or mipsCode at the highest factor
// both files measured is better and none of the two is worse.
export function compare(oldRecords, newRecords) {
  const key = (record) => `${record.slug} ${record.browser}`;
  const before = new Map(oldRecords.map((record) => [key(record), record]));
  const after = new Map(newRecords.map((record) => [key(record), record]));
  const rows = [];
  const tallies = { better: 0, worse: 0, same: 0 };
  for (const [name, fresh] of [...after].sort((p, q) => p[0].localeCompare(q[0]))) {
    const old = before.get(name);
    if (!old) continue;
    const row = { slug: fresh.slug, browser: fresh.browser, verdict: { old: old.error ? 'not measured' : old.verdict, new: fresh.error ? 'not measured' : fresh.verdict }, numbers: [] };
    const ranks = [old.error ? -1 : rankOf(old.verdict), fresh.error ? -1 : rankOf(fresh.verdict)];
    row.verdict.change = ranks[1] > ranks[0] ? 'better' : ranks[1] < ranks[0] ? 'worse' : 'same';
    row.headroom = { old: finite(old.headroom), new: finite(fresh.headroom), times: old.headroom > 0 && finite(fresh.headroom) !== null ? round(fresh.headroom / old.headroom, 2) : null };
    const factors = [...new Set((fresh.measurements || []).map((made) => made.factor))].sort((p, q) => p - q);
    for (const factor of factors) {
      const p = stretchAt(old, factor);
      const q = stretchAt(fresh, factor);
      if (!p || !q) continue;
      for (const { name: field, label, better } of NUMBERS) {
        if (finite(p[field]) === null || finite(q[field]) === null) continue;
        const change = p[field] ? (q[field] - p[field]) / Math.abs(p[field]) : (q[field] ? Infinity : 0);
        const sense = !better || Math.abs(change) <= NOISE ? 'same' : (change > 0) === (better > 0) ? 'better' : 'worse';
        row.numbers.push({ factor, name: field, label, old: p[field], new: q[field], change: Number.isFinite(change) ? round(change, 3) : null, sense });
      }
    }
    // The row's own sense: the verdict first, then how fast it ran at the
    // highest factor both measured.
    const top = Math.max(0, ...row.numbers.map((number) => number.factor));
    const decisive = row.numbers.filter((number) => number.factor === top && (number.name === 'fps' || number.name === 'mipsCode'));
    row.change = row.verdict.change !== 'same' ? row.verdict.change
      : decisive.some((number) => number.sense === 'worse') ? 'worse'
        : decisive.some((number) => number.sense === 'better') ? 'better' : 'same';
    tallies[row.change]++;
    rows.push(row);
  }
  return {
    rows,
    onlyOld: [...before.keys()].filter((name) => !after.has(name)).sort(),
    onlyNew: [...after.keys()].filter((name) => !before.has(name)).sort(),
    ...tallies,
  };
}

const signed = (share) => (share === null ? 'new' : `${share > 0 ? '+' : ''}${Math.round(share * 100)}%`);

// The comparison as text: one block per game and browser, then the count.
export function comparisonText(result) {
  const lines = [];
  for (const row of result.rows) {
    const verdictPart = row.verdict.old === row.verdict.new ? row.verdict.new : `${row.verdict.old} → ${row.verdict.new}`;
    const room = row.headroom.old === null && row.headroom.new === null ? ''
      : `, headroom ${cell(row.headroom.old, '×')} → ${cell(row.headroom.new, '×')}${row.headroom.times === null ? '' : ` (${row.headroom.times} times)`}`;
    lines.push(`${row.change.toUpperCase().padEnd(6)} ${row.slug} (${row.browser}): ${verdictPart}${room}`);
    const factors = [...new Set(row.numbers.map((number) => number.factor))];
    for (const factor of factors) {
      const parts = row.numbers.filter((number) => number.factor === factor)
        .map((number) => `${number.label} ${number.old} → ${number.new} (${signed(number.change)}${number.sense === 'same' ? '' : `, ${number.sense}`})`);
      lines.push(`         at ${factor}x: ${parts.join('; ')}`);
    }
  }
  for (const name of result.onlyOld) lines.push(`only in the old file: ${name}`);
  for (const name of result.onlyNew) lines.push(`only in the new file: ${name}`);
  lines.push(`${result.rows.length} compared: ${result.better} better, ${result.worse} worse, ${result.same} the same (a change within ${Math.round(NOISE * 100)}% counts as the same)`);
  return lines.join('\n');
}
