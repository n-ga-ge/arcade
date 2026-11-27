// The parts of enhancespeed.mjs that need no browser: what a mode is, what
// two readings of the emulator's counters differ by, and the row and the
// table made of them. Kept apart so they can be tested by themselves
// (enhancespeedcheck.test.mjs). The header of enhancespeed.mjs says what the
// numbers mean.

export const KIND = 'n-ga.ge-enhance-speed';

// A mode as --modes names it: { name, profile, scale, flat }, or null.
//   none    no profile loaded
//   hooks   the profile loaded, nothing drawn or skipped
//   N       the layer at N times the game's size (N:sharp, N:smooth, N:scaler
//           say how the flat picture is enlarged)
export function parseMode(text) {
  if (text === 'none') return { name: text, profile: false, scale: 0, flat: null };
  if (text === 'hooks') return { name: text, profile: true, scale: 0, flat: null };
  const match = /^([1-8])(?::(scaler|smooth|sharp))?$/.exec(String(text));
  if (!match) return null;
  return { name: `${match[1]}x${match[2] ? `-${match[2]}` : ''}`, profile: true, scale: Number(match[1]), flat: match[2] || null };
}

// What two readings of the emulator's counters differ by. A reading is
// { speed, graphics, begin, hits, presentsPage }.
export function difference(first, second) {
  const d = (pick) => pick(second) - pick(first);
  return {
    us: d((r) => r.speed.clockUs) - d((r) => r.speed.pausedUs),
    idleUs: d((r) => r.speed.idleUs),
    callUs: d((r) => r.speed.callUs),
    instructions: d((r) => r.speed.instructions),
    presents: d((r) => r.graphics.frames),
    graphicsMs: d((r) => r.graphics.busyMs),
    begin: first.begin === null || second.begin === null ? null : second.begin - first.begin,
    hits: first.hits === null || second.hits === null ? null : second.hits - first.hits,
  };
}

export const sum = (list, pick) => list.reduce((total, one) => total + (pick(one) || 0), 0);
const round = (value, digits) => (typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(digits)) : null);

// The row of a mode at a factor, from the differences of its stretches.
// `perPresent` is how many 3D frames a present had where they could be
// counted (the `hooks` mode): the estimate for a mode without hooks.
export function row(stretches, perPresent = null) {
  const us = sum(stretches, (s) => s.us);
  const presents = sum(stretches, (s) => s.presents);
  const counted = stretches.every((s) => s.begin !== null);
  const begin = counted ? sum(stretches, (s) => s.begin) : null;
  const frames = counted ? begin : (perPresent === null ? null : presents * perPresent);
  const busyUs = us - sum(stretches, (s) => s.idleUs);
  const per = (value, scale = 1) => (frames > 0 ? value / frames / scale : null);
  return {
    seconds: round(us / 1e6, 1),
    presents: round(presents / (us / 1e6), 1),
    frames: frames === null ? null : round(frames / (us / 1e6), 1),
    framesCounted: counted,
    instrPerFrame: round(per(sum(stretches, (s) => s.instructions), 1000), 0),
    busy: round(busyUs / us, 3),
    busyMs: round(per(busyUs, 1000), 2),
    callMs: round(per(sum(stretches, (s) => s.callUs), 1000), 2),
    hookHits: counted ? round(per(sum(stretches, (s) => s.hits)), 0) : null,
    graphicsMs: presents > 0 ? round(sum(stretches, (s) => s.graphicsMs) / presents, 2) : null,
    mips: round(sum(stretches, (s) => s.instructions) / us, 1),
  };
}

export function table(record) {
  const lines = ['| Mode | Slowdown | 3D frames/s | Presents/s | Instructions per frame (thousands) | Busy | Busy ms per frame | Of that the emulator, ms | Hook hits per frame | Graphics thread ms per present |',
    '|---|---|---|---|---|---|---|---|---|---|'];
  const show = (value) => (value === null || value === undefined ? '–' : String(value));
  for (const one of record.rows) {
    lines.push(`| ${one.mode} | ${one.factor}× | ${show(one.frames)}${one.framesCounted ? '' : ' (est.)'} | ${show(one.presents)} | ${show(one.instrPerFrame)} | ${show(one.busy)} | ${show(one.busyMs)} | ${show(one.callMs)} | ${show(one.hookHits)} | ${show(one.graphicsMs)} |`);
  }
  return lines.join('\n');
}
