// The start-time test's rules (starttime.mjs), kept apart from the browser so
// that they can be tested without one (startcheck.test.mjs, run by `npm test`).
//
// A run is watched from inside the page: every reading of GET /v1/web/diag the
// page got an answer to, with the page's clock at the answer (`at`, in
// milliseconds since the page was opened), and the page's own state at short
// intervals. From those this file works out what a start cost: when the game
// was launched and drew, when it first stopped being busy, how long the
// thread that runs the guest worked until then, and the stretches in which it
// ran flat out.

export const START_KIND = 'n-ga.ge-starttime';
export const START_VERSION = 1;

// A second in which the thread that runs the guest worked less than this
// share of the time: the game waits for the clock or for the player.
export const SETTLED_SHARE = 0.5;
export const SETTLED_WINDOW_MS = 1000;
// A stretch in which it worked at least this share, for at least this long:
// the game is loading, and its length is the emulator's speed.
export const FLAT_OUT_SHARE = 0.9;
export const FLAT_OUT_LEAST_MS = 1500;
const KEY_SLACK_MS = 300;

const number = (value) => (Number.isFinite(value) ? value : 0);

// One reading of GET /v1/web/diag as the page keeps it.
export function reading(at, diag) {
  const speed = (diag && diag.speed) || {};
  const recompiler = speed.recompiler || {};
  const cache = speed.cache || {};
  return {
    at,
    clockUs: number(speed.clockUs),
    idleUs: number(speed.idleUs),
    pausedUs: number(speed.pausedUs),
    slices: number(speed.slices),
    instructions: number(speed.instructions),
    calls: number(speed.calls),
    callUs: number(speed.callUs),
    compiled: number(recompiler.instructions),
    compileUs: number(recompiler.compileUs),
    regions: number(recompiler.regions),
    deferred: number(recompiler.deferred),
    flushes: number(recompiler.flushes),
    blocks: number(cache.blocks),
    cacheBytes: number(cache.bytes),
    // Times every translation was thrown away: because guest code changed
    // or a hook was placed (clears), and because the cache was full (fills).
    clears: number(cache.clears),
    fills: number(cache.flushes),
    frames: number(diag && diag.graphics && diag.graphics.frames),
  };
}

// The readings with the work of the thread that runs the guest added up:
// `busyMs` is what it worked from the first reading taken after its first
// time slice up to this one (the time on the emulator's own clock, less the
// time it waited for something to do and the time it was paused). The stretch
// before that reading is not counted: the thread did not exist for some of it.
export function withBusy(readings) {
  let busyUs = 0;
  let counting = false;
  return readings.map((now, index) => {
    const before = index ? readings[index - 1] : null;
    let stepUs = 0;
    let wallUs = 0;
    if (before && counting) {
      wallUs = Math.max(0, now.clockUs - before.clockUs);
      stepUs = Math.min(wallUs, Math.max(0, wallUs - (now.idleUs - before.idleUs) - (now.pausedUs - before.pausedUs)));
      busyUs += stepUs;
    }
    if (now.slices > 0) counting = true;
    return { ...now, busyMs: busyUs / 1000, stepMs: stepUs / 1000, wallMs: wallUs / 1000 };
  });
}

// The reading a moment falls into: the last one taken at or before `at`, or
// the first after it when there is none before.
export function readingAt(readings, at) {
  let found = null;
  for (const item of readings) {
    if (item.at <= at) found = item;
    else return found || item;
  }
  return found;
}

// When the game first stopped being busy after `from`: the first reading at
// or after it from which, for SETTLED_WINDOW_MS, the thread worked less than
// SETTLED_SHARE of the time. Null when it never did while it was watched.
export function settledAt(readings, from) {
  for (let i = 0; i < readings.length; i++) {
    if (readings[i].at < from) continue;
    let j = i + 1;
    while (j < readings.length && readings[j].at - readings[i].at < SETTLED_WINDOW_MS) j++;
    if (j >= readings.length) return null;
    const wall = readings[j].clockUs - readings[i].clockUs;
    const busy = (readings[j].busyMs - readings[i].busyMs) * 1000;
    if (wall > 0 && busy / wall < SETTLED_SHARE) return readings[i].at;
  }
  return null;
}

// The stretches after `from` in which the thread ran flat out: consecutive
// readings with at least FLAT_OUT_SHARE of the time worked, FLAT_OUT_LEAST_MS
// and longer. { fromMs, toMs, ms, instructionsM, mips, compiledShare, open };
// `open` says that the stretch was still going when the readings ended, so
// its length is not the whole of it.
export function flatOut(readings, from = 0) {
  const stretches = [];
  let first = null;
  const close = (last, open = false) => {
    if (first === null) return;
    const a = readings[first];
    const b = readings[last];
    const ms = b.at - a.at;
    if (ms >= FLAT_OUT_LEAST_MS) {
      const instructions = b.instructions - a.instructions;
      stretches.push({
        fromMs: Math.round(a.at),
        toMs: Math.round(b.at),
        ms: Math.round(ms),
        busyMs: Math.round(b.busyMs - a.busyMs),
        instructionsM: Math.round(instructions / 1e6),
        mips: Math.round(instructions / 1e6 / (ms / 1000)),
        compiledShare: instructions > 0 ? Math.round(((b.compiled - a.compiled) / instructions) * 100) / 100 : null,
        open,
      });
    }
    first = null;
  };
  for (let i = 1; i < readings.length; i++) {
    const flat = readings[i].at >= from && readings[i].wallMs > 0 && readings[i].stepMs / readings[i].wallMs >= FLAT_OUT_SHARE;
    if (flat && first === null) first = i - 1;
    if (!flat) close(i - 1);
  }
  close(readings.length - 1, true);
  return stretches;
}

// What one run comes to. `marks` are the page's performance marks by name
// (milliseconds since the page was opened; the last of a name counts),
// `states` the page's own state [{ at, frames, app }], `startup` the data of
// the diagnostics' start-up section, `readings` what reading() made.
export function summarize({ marks = {}, states = [], startup = null, readings = [], keys = [] }) {
  const timeline = withBusy(readings);
  const round = (value) => (value === null || value === undefined ? null : Math.round(value));
  const installed = marks['game-installed'] ?? null;
  const launched = marks.launched ?? null;
  const before = states.filter((state) => installed !== null && state.at <= installed).pop();
  const framesBefore = before ? before.frames : 0;
  const drew = installed === null ? null : states.find((state) => state.at > installed && state.frames > framesBefore);
  const settled = launched === null ? null : settledAt(timeline, launched);
  const at = (moment) => (moment === null || moment === undefined ? null : readingAt(timeline, moment));
  const point = (moment) => {
    const found = at(moment);
    if (!found) return null;
    return {
      busyMs: round(found.busyMs),
      instructionsM: round(found.instructions / 1e6),
      compiledShare: found.instructions > 0 ? Math.round((found.compiled / found.instructions) * 100) / 100 : null,
      compileMs: round(found.compileUs / 1000),
      regions: found.regions,
      deferred: found.deferred,
      blocks: found.blocks,
      cacheMB: Math.round(found.cacheBytes / 104857.6) / 10,
      clears: found.clears,
      fills: found.fills,
    };
  };
  const steps = {};
  for (const step of (startup && startup.steps) || []) steps[step.id] = step.ms;
  const stretches = flatOut(timeline, launched ?? 0);
  // The stretch the script's last key press set off: the first that begins
  // once that key went down (or within KEY_SLACK_MS before: the readings
  // are a tenth of a second apart).
  const lastKey = keys.length ? keys[keys.length - 1].at : null;
  const afterKey = lastKey === null ? null : stretches.find((stretch) => stretch.fromMs >= lastKey - KEY_SLACK_MS) || null;
  return {
    steps,
    totalMs: startup && Number.isFinite(startup.totalMs) ? startup.totalMs : null,
    installedMs: round(installed),
    launchedMs: round(launched),
    firstFrameMs: drew ? round(drew.at) : null,
    settledMs: round(settled),
    atLaunch: point(launched),
    atSettled: point(settled),
    atEnd: timeline.length ? point(timeline[timeline.length - 1].at) : null,
    frames: states.length ? states[states.length - 1].frames : null,
    stretches,
    afterLastKey: afterKey,
  };
}

export const median = (values) => {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
};

// The columns of the table: a name and how a run's value is found.
export const COLUMNS = [
  ['install', (run) => (run.installedMs === null ? null : run.installedMs)],
  ['launched', (run) => run.launchedMs],
  ['first frame', (run) => run.firstFrameMs],
  ['settled', (run) => run.settledMs],
  ['busy at launch', (run) => (run.atLaunch ? run.atLaunch.busyMs : null)],
  ['busy at settled', (run) => (run.atSettled ? run.atSettled.busyMs : null)],
  ['compiling by then', (run) => (run.atSettled ? run.atSettled.compileMs : run.atLaunch ? run.atLaunch.compileMs : null)],
  ['load after last key', (run) => (run.afterLastKey && !run.afterLastKey.open ? run.afterLastKey.ms : null)],
];

// The table of a result: for each game, browser and side every run's value
// and their median, in milliseconds.
export function table(records) {
  const groups = new Map();
  for (const record of records) {
    const key = `${record.slug}\u0000${record.browser}\u0000${record.label}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  const used = COLUMNS.filter(([, value]) => records.some((record) => !record.error && value(record) !== null));
  const lines = [
    `| Game | Browser | Build | ${used.map(([name]) => name).join(' | ')} |`,
    `|---|---|---|${used.map(() => '---').join('|')}|`,
  ];
  for (const runs of groups.values()) {
    const good = runs.filter((run) => !run.error);
    const failed = runs.length - good.length;
    const cells = used.map(([, value]) => {
      const values = good.map(value);
      const shown = values.map((item) => (item === null ? '–' : String(item))).join(', ');
      const middle = median(values);
      return middle === null ? shown || '–' : `${shown}: **${middle}**`;
    });
    const first = runs[0];
    lines.push(`| ${first.slug} | ${first.browser} | ${first.label}${failed ? ` (${failed} failed)` : ''} | ${cells.join(' | ')} |`);
  }
  return lines.join('\n');
}

// The steps of the page's own start-up section, every run and the median.
export function stepsTable(records) {
  const groups = new Map();
  const names = [];
  for (const record of records) {
    if (record.error) continue;
    const key = `${record.slug}\u0000${record.browser}\u0000${record.label}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
    for (const name of Object.keys(record.steps || {})) if (!names.includes(name)) names.push(name);
  }
  if (!names.length) return '';
  const lines = [`| Game | Browser | Build | ${names.join(' | ')} |`, `|---|---|---|${names.map(() => '---').join('|')}|`];
  for (const runs of groups.values()) {
    const cells = names.map((name) => {
      const values = runs.map((run) => (run.steps && Number.isFinite(run.steps[name]) ? run.steps[name] : null));
      const middle = median(values);
      return middle === null ? '–' : `${values.map((item) => (item === null ? '–' : item)).join(', ')}: **${middle}**`;
    });
    lines.push(`| ${runs[0].slug} | ${runs[0].browser} | ${runs[0].label} | ${cells.join(' | ')} |`);
  }
  return lines.join('\n');
}
