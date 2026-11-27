// The parts of the multiplayer test (nettest.mjs) that need no browser: what a
// session reads in the emulator's GET /v1/net, loading and checking a session
// file (tools/web/net-sessions/<slug>.mjs), how far a game got, the verdict
// against its catalogue entry and the summary of a run over several games.
// Kept apart so they can be tested by themselves (netcheck.test.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkScript as checkCatalogueScript } from './gamecheck.mjs';

export const firstLine = (error) => String(error && error.message ? error.message : error).split('\n')[0];

// --- what a session reads in GET /v1/net ---------------------------------------------
//
// Each takes the answer of GET /v1/net ("state") or makes a test of one. They
// are what a session file's function is given (HELPERS below).

// An entry of the guest's last Bluetooth operations: event('listen', 'rfcomm', 0).
export const event = (op, protocol, result) => (state) => (state.events || []).some((e) => e.op === op && e.protocol === protocol && e.result === result);
// Port 1 of L2CAP is the phone's own service discovery server, not the game.
export const gamePort = (entry) => !(entry.protocol === 'l2cap' && entry.port === 1);
// The game listens: it hosts.
export const hosting = (state) => (state.listeners || []).some(gamePort);
// The connections that are open now.
export const open = (state) => (state.connections || []).filter((conn) => conn.state === 'open');
// An open connection that is the game's own.
export const connected = (state) => open(state).some(gamePort);
// The game looked for devices.
export const inquired = (state) => Boolean(state.totals && state.totals.inquiries > 0);
// Bytes sent and received on the game's open connections, since they opened.
export const carried = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.txBytes + conn.rxBytes, 0);
// Traffic now: at least `rate` bytes a second in each direction on the game's
// connections, over the last seconds. `state.flow` is not part of /v1/net: the
// test adds it to every answer it reads (flowOf below), and it is always
// current while a page runs, since the test reads /v1/net every
// FLOW_SAMPLE_MS by itself. It is null (unknown) only in a page's first two
// seconds, and a step's `until` that read it then is asked again (askUntil).
export const flowing = (rate) => (state) => Boolean(state.flow) && state.flow.sent >= rate && state.flow.received >= rate;

export const HELPERS = Object.freeze({ event, gamePort, hosting, open, connected, inquired, carried, flowing });

// Bytes this emulator sent and received on the game's connections, open or
// closed: a total that never goes down while connections come and go.
export function traffic(state) {
  const own = (state.connections || []).filter(gamePort);
  return { tx: own.reduce((sum, conn) => sum + (conn.txBytes || 0), 0), rx: own.reduce((sum, conn) => sum + (conn.rxBytes || 0), 0) };
}

// The traffic of the last seconds, from the samples { at, tx, rx } taken with
// every read of /v1/net (oldest first): bytes a second sent and received
// between the oldest sample that is at most FLOW_WINDOW_MS old and the newest.
// null while the two are less than FLOW_LEAST_MS apart: a rate over a moment
// says nothing.
export const FLOW_WINDOW_MS = 6000;
export const FLOW_LEAST_MS = 2000;
// How often the test reads /v1/net of a running page by itself: a test asked
// after a long wait (a step with `wait: 5000`, then `until: flowing(...)`)
// would otherwise find one fresh read and an old one, and no rate.
export const FLOW_SAMPLE_MS = 2000;

// A step's `until` asked of `state`: [whether it held, whether it did not
// and read a flow that was still unknown]. Only then is it worth asking
// again once there is a rate: a test of something else is answered at once.
export function askUntil(test, state) {
  if (state.flow) return [Boolean(test(state)), false];
  let read = false;
  const watched = { ...state };
  Object.defineProperty(watched, 'flow', { enumerable: true, get() { read = true; return state.flow; } });
  const held = Boolean(test(watched));
  return [held, !held && read];
}

// The samples with one more, those too old for the rate left out.
export function addSample(samples, sample) {
  return [...samples.filter((older) => sample.at - older.at <= FLOW_WINDOW_MS), sample];
}

export function flowOf(samples) {
  if (!samples.length) return null;
  const last = samples[samples.length - 1];
  const first = samples.find((sample) => last.at - sample.at <= FLOW_WINDOW_MS);
  const ms = last.at - first.at;
  if (ms < FLOW_LEAST_MS) return null;
  // A connection that closed and was forgotten makes a total fall: no rate then.
  const rate = (bytes) => Math.max(0, Math.round((bytes * 1000) / ms));
  return { seconds: Number((ms / 1000).toFixed(1)), sent: rate(last.tx - first.tx), received: rate(last.rx - first.rx) };
}

// --- session files -------------------------------------------------------------------

// The key scripts of a session, in the order the test replays them, and the
// page each starts on.
// `afterLeave` comes last, and only when the host's screen is still once the
// joiner left: the keys that make it draw again (the default is Down, then Up).
export const PARTS = { host: 'host', join: 'joiner', start: 'host', play: 'host', playJoiner: 'joiner', afterLeave: 'host' };
// The parts replayed with the other page gone, so no step may name it.
const ALONE = ['afterLeave'];
const TESTS = ['joined', 'playing'];
// The pages a session may give files to.
export const PAGES = ['host', 'joiner'];

// Throws when `files` is not what a session may ask to be put on the pages'
// drives before its scripts: { host: { 'C:/…': bytes }, joiner: { … } }, a
// page being left out when it needs none. A path is one of the guest's own
// drive C: (where a game keeps its saves), in the control API's form.
export function checkFiles(files, where) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error(`${where}: files is not an object`);
  const pages = Object.keys(files);
  if (!pages.length) throw new Error(`${where}: files names no page (${PAGES.join(', ')})`);
  for (const page of pages) {
    if (!PAGES.includes(page)) throw new Error(`${where}: files: unknown page "${page}" (${PAGES.join(', ')})`);
    const own = files[page];
    if (!own || typeof own !== 'object' || Array.isArray(own) || !Object.keys(own).length) throw new Error(`${where}: files.${page} must map a path on the guest's drive to the file's bytes`);
    for (const [guestPath, bytes] of Object.entries(own)) {
      if (!/^C:(\/[^\\/?#]+)+$/.test(guestPath) || guestPath.split('/').includes('..')) throw new Error(`${where}: files.${page}: "${guestPath}" is not a path on the guest's drive C: (as "C:/System/Apps/NAME/FILE")`);
      if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error(`${where}: files.${page}: "${guestPath}" must be the file's bytes (a Buffer or Uint8Array that is not empty)`);
    }
  }
}

// The files of a session, checked: `files` itself, or what it returns when it
// is a function. A function is for a file kept outside this repository (a
// save from the private one, tests/net/): it is read only when a test puts
// the files on the pages, so that the session loads, and its other parts are
// checked, where the private repository is not checked out. Null when the
// session has none; throws when they cannot be read or are not files.
export function sessionFiles(session, where = 'the session') {
  if (session.files === undefined) return null;
  const files = typeof session.files === 'function' ? session.files() : session.files;
  checkFiles(files, where);
  return files;
}

// Throws with the place and the reason when a script is not one the test can
// replay: a script of the catalogue's form (gamecheck.mjs has those rules),
// whose steps may also have `until` and `page`. `keys` is the list of key
// names (the catalogue's); `pages` is false for a script that has one page
// only (tier 1).
export function checkScript(script, keys, where, pages = true) {
  if (!Array.isArray(script)) throw new Error(`${where} is not a list of steps`);
  script.forEach((step, index) => {
    const at = `${where}[${index}]`;
    if (!step || typeof step !== 'object' || Array.isArray(step)) throw new Error(`${at} is not an object`);
    const { until, page, ...plain } = step;
    try {
      checkCatalogueScript([plain], keys);
    } catch (error) {
      throw new Error(firstLine(error).replace('test.script[0]', at));
    }
    if (step.until !== undefined && typeof step.until !== 'function') throw new Error(`${at}: "until" must be a function of the /v1/net state`);
    if (step.page !== undefined && !(pages && ['host', 'joiner'].includes(step.page))) {
      throw new Error(pages ? `${at}: "page" is "host" or "joiner"` : `${at}: "page" has no meaning here, there is one page`);
    }
  });
}

// Throws when `session` is not what a session file must return. A session has
// the scripts and tests of a hosted and joined game (host, join, joined and
// the optional rest), or `solo` (tier 1), or both.
export function checkSession(session, keys, where = 'the session') {
  if (!session || typeof session !== 'object' || Array.isArray(session)) throw new Error(`${where}: the function did not return an object`);
  const known = [...Object.keys(PARTS), ...TESTS, 'files', 'solo'];
  for (const name of Object.keys(session)) {
    if (!known.includes(name)) throw new Error(`${where}: unknown part "${name}" (known: ${known.join(', ')})`);
  }
  const game = ['host', 'join', 'joined'].filter((name) => session[name] !== undefined);
  if (!game.length && session.solo === undefined) throw new Error(`${where}: needs host, join and joined (or solo)`);
  if (game.length && game.length < 3) throw new Error(`${where}: host, join and joined go together; it has only ${game.join(' and ')}`);
  if (!game.length) {
    const extra = Object.keys(session).filter((name) => name !== 'solo');
    if (extra.length) throw new Error(`${where}: ${extra.join(', ')} without host, join and joined`);
  }
  for (const name of Object.keys(PARTS)) {
    if (session[name] !== undefined) checkScript(session[name], keys, `${where}: ${name}`, !ALONE.includes(name));
  }
  for (const name of TESTS) {
    if (session[name] !== undefined && typeof session[name] !== 'function') throw new Error(`${where}: "${name}" must be a function of the /v1/net state`);
  }
  if (session.files !== undefined && typeof session.files !== 'function') checkFiles(session.files, where);
  if (session.solo !== undefined) {
    const solo = session.solo;
    if (!solo || typeof solo !== 'object') throw new Error(`${where}: solo is not an object`);
    for (const name of Object.keys(solo)) {
      if (!['script', 'expect', 'what'].includes(name)) throw new Error(`${where}: solo: unknown field "${name}"`);
    }
    checkScript(solo.script, keys, `${where}: solo.script`, false);
    if (typeof solo.expect !== 'function') throw new Error(`${where}: solo.expect must be a function of the /v1/net state`);
    if (typeof solo.what !== 'string' || !solo.what) throw new Error(`${where}: solo.what must say what solo.expect looks for`);
  }
  return session;
}

// Does the session host and join a game (tiers 2 and 3)?
export const hasGame = (session) => Boolean(session && session.host);

export const sessionFile = (dir, slug) => path.join(dir, `${slug}.mjs`);

// The games with a session file in `dir`, sorted. A file whose name starts
// with "_" is a module that session files share, not a session.
export function sessionSlugs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => /^[a-z0-9][a-z0-9-]*\.mjs$/.test(name)).map((name) => name.slice(0, -4)).sort();
}

// Loads a session file: its default export is called with HELPERS and must
// return a session. Read again when the file changed since the last load;
// a module it imports is not (Node keeps it), so a change there needs a new
// process.
//
// With `cache` (a Map) the session is made once per version of the file and
// kept: what its functions keep between parts (a count noted by one step and
// read by a later test, as Catan's `mark`) then lasts from one part to the
// next, as in a tier. Without, every load makes a new session.
export async function loadSession(file, keys, cache = null) {
  // Named as the reader would type it: from here, or in full when it is elsewhere.
  const near = path.relative(process.cwd(), file);
  const where = near && !near.startsWith('..') ? near : path.resolve(file);
  let stamp;
  try {
    stamp = fs.statSync(file).mtimeMs;
  } catch {
    throw new Error(`there is no session file ${where} (tools/web/net-sessions/README.md says how to write one)`);
  }
  const full = path.resolve(file);
  const kept = cache && cache.get(full);
  if (kept && kept.stamp === stamp) return kept.session;
  let module;
  try {
    module = await import(`${pathToFileURL(full).href}?v=${stamp}`);
  } catch (error) {
    throw new Error(`${where} does not load: ${firstLine(error)}`);
  }
  if (typeof module.default !== 'function') throw new Error(`${where}: the default export must be a function that returns the session`);
  let session;
  try {
    session = module.default(HELPERS);
  } catch (error) {
    throw new Error(`${where}: its function threw: ${firstLine(error)}`);
  }
  checkSession(session, keys, where);
  if (cache) cache.set(full, { stamp, session });
  return session;
}

// --- the script's relay (tier 2) ----------------------------------------------------------
//
// The frames one emulator sent to one other page, in order, handed to that
// page by `deliver(frames)`, a single call for everything that waited: a game
// that sends a hundred messages a second each way (Operation Shadow) outran a
// relay that made one call per frame, and its backlog grew until the other
// game gave up. A frame stays a frame: `deliver` gets a list and gives the
// emulator each one by itself. One call at a time, so the order holds.
export const RELAY_BATCH_FRAMES = 1024;
export const RELAY_BATCH_CHARS = 1 << 20; // of base64, so that one call stays small

export class FrameQueue {
  constructor(deliver, { now = Date.now, failed = () => {} } = {}) {
    this.deliver = deliver;
    this.now = now;
    this.failed = failed; // told of a call that did not deliver, with the error
    this.waiting = []; // { frame, at }
    this.busy = null; // the delivery under way
    // frames and calls so far; the most frames that waited at once, and the
    // longest a frame waited before its call began.
    this.stats = { frames: 0, calls: 0, lost: 0, maxBacklog: 0, maxWaitMs: 0 };
  }

  push(frame) {
    this.pushAll([frame]);
  }

  // Several frames that arrived together: they go in one call if nothing is
  // under way (pushing them one by one would start a call with the first).
  pushAll(frames) {
    if (!frames.length) return;
    const at = this.now();
    for (const frame of frames) this.waiting.push({ frame, at });
    this.stats.maxBacklog = Math.max(this.stats.maxBacklog, this.waiting.length);
    if (!this.busy) this.busy = this.pump();
  }

  // The next call's frames: as many as wait, up to the limits, at least one.
  take() {
    let count = 0;
    let chars = 0;
    while (count < this.waiting.length && count < RELAY_BATCH_FRAMES) {
      chars += String(this.waiting[count].frame).length;
      if (count && chars > RELAY_BATCH_CHARS) break;
      count++;
    }
    return this.waiting.splice(0, count);
  }

  async pump() {
    while (this.waiting.length) {
      const batch = this.take();
      this.stats.maxWaitMs = Math.max(this.stats.maxWaitMs, this.now() - batch[0].at);
      try {
        await this.deliver(batch.map((entry) => entry.frame));
        this.stats.frames += batch.length;
        this.stats.calls++;
      } catch (error) {
        this.stats.lost += batch.length;
        this.failed(error, batch.length);
      }
    }
    this.busy = null;
  }

  // Resolves when every frame pushed so far has been handed over (or lost).
  drained() {
    return this.busy ? this.busy.then(() => this.drained()) : Promise.resolve();
  }
}

// The stats of several queues as one: sums, and the largest of the maxima.
export function relayStats(queues) {
  const out = { frames: 0, calls: 0, lost: 0, maxBacklog: 0, maxWaitMs: 0 };
  for (const queue of queues) {
    for (const name of ['frames', 'calls', 'lost']) out[name] += queue.stats[name];
    for (const name of ['maxBacklog', 'maxWaitMs']) out[name] = Math.max(out[name], queue.stats[name]);
  }
  out.framesPerCall = out.calls ? Number((out.frames / out.calls).toFixed(1)) : 0;
  return out;
}

// --- the socket trace ---------------------------------------------------------------------

// GET /v1/net/trace, all of it: `get(after, max)` resolves to the text of one
// piece (lines "<n> ...", oldest first) or null when the build has no trace.
// A piece is asked for after the last line of the one before until a piece
// is short. A trace that started again (a restarted guest) and has fewer
// lines than were read answers from its start: what came before is kept and
// the reading stops. One that started again and already has more lines than
// were read cannot be told from the same trace going on: keep a trace while
// the guest runs.
export const TRACE_PIECE = 2000;

export async function wholeTrace(get, max = TRACE_PIECE) {
  const lines = [];
  let after = 0;
  for (;;) {
    const text = await get(after, max);
    if (text === null || text === undefined) return lines.length ? `${lines.join('\n')}\n` : null;
    const piece = String(text).split('\n').filter(Boolean);
    const last = piece.length ? Number(piece[piece.length - 1].split(' ')[0]) : NaN;
    const fresh = piece.filter((line) => Number(line.split(' ')[0]) > after);
    lines.push(...fresh);
    if (piece.length < max || !(last > after) || fresh.length < piece.length) break;
    after = last;
  }
  return lines.length ? `${lines.join('\n')}\n` : '';
}

// The last events of a /v1/net answer, short, for a message.
export function eventNames(state, count = 10) {
  return JSON.stringify(((state && state.events) || []).slice(-count).map((e) => `${e.op}${e.protocol ? ` ${e.protocol} ${e.port}` : ''} ${e.result}`));
}

// --- how far a game got -----------------------------------------------------------------

// Worst first. The same names as "multiplayer.status" in the catalogue, which
// has "untested" besides.
//   broken    the host did not listen, or the joiner did not reach it
//   connects  the host saw the joiner (the session's `joined`)
//   plays     both hold an open connection of the game, the session's
//             `playing` held, and every check of the tier passed
export const LEVELS = ['broken', 'connects', 'plays'];
export const rank = (level) => LEVELS.indexOf(level);

// The level one tier (2 or 3) reached.
//   joined    the host saw the joiner
//   playing   the session's `playing` held (false too when it has none: a
//             connection alone does not show a game)
//   clean     the tier found no problem
export function tierLevel({ joined, playing, clean }) {
  if (!joined) return 'broken';
  return playing && clean ? 'plays' : 'connects';
}

// The level of a game from its tiers: the worst of them. null when one could
// not be carried out, or when none ran.
export function gameLevel(tiers) {
  const levels = tiers.map((tier) => tier.reached);
  if (!levels.length || levels.some((level) => level === null || rank(level) < 0)) return null;
  return levels.reduce((worst, level) => (rank(level) < rank(worst) ? level : worst));
}

// Pass or fail for the level a run reached, against the catalogue entry.
//   listed   the entry's multiplayer.status, or null when it has none
//   expect   the level the game must reach: the listed one; null when it is
//            "untested" or not there, and then nothing is expected
//   better   true when the game did better than the entry says, so the entry
//            can be updated
// A game listed as broken passes while it stays broken. `reached` is null when
// the test could not be carried out (no browser, missing files, a game that
// did not start, the time limit): that never passes, whatever the entry says.
export function verdict(entry, reached) {
  const listed = entry && entry.multiplayer && typeof entry.multiplayer.status === 'string' ? entry.multiplayer.status : null;
  const expect = rank(listed) >= 0 ? listed : null;
  if (reached === null || rank(reached) < 0) return { listed, expect, pass: false, better: false };
  const least = expect === null ? 0 : rank(expect);
  return { listed, expect, pass: rank(reached) >= least, better: rank(reached) > least };
}

// --- a run over several games --------------------------------------------------------------

// --games a,b: the names, in the order given, each once.
export function parseGames(text) {
  const names = String(text).split(',').map((name) => name.trim()).filter(Boolean);
  if (!names.length) throw new Error('--games needs at least one game');
  for (const name of names) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`not a game name: ${name}`);
  }
  return [...new Set(names)];
}

// `count` lists of games of nearly equal length, in order, none empty: the
// jobs of the workflow.
export function groups(slugs, count) {
  const jobs = Math.max(1, Math.min(Math.floor(count) || 1, slugs.length));
  const out = [];
  for (let i = 0; i < jobs; i++) {
    const from = Math.floor((i * slugs.length) / jobs);
    const to = Math.floor(((i + 1) * slugs.length) / jobs);
    if (to > from) out.push(slugs.slice(from, to));
  }
  return out;
}

const word = (game) => (game.pass ? (game.better ? 'BETTER' : 'PASS') : 'FAIL');
const level = (value) => (value === null || value === undefined ? '-' : value);

// One line per game, for the terminal.
export function summaryLines(games) {
  const width = Math.max(4, ...games.map((game) => game.slug.length));
  const lines = [`${'game'.padEnd(width)}  ${'listed'.padEnd(8)}  ${'reached'.padEnd(8)}  ${'result'.padEnd(6)}  time   what`];
  for (const game of games) {
    lines.push(`${game.slug.padEnd(width)}  ${level(game.listed).padEnd(8)}  ${level(game.reached).padEnd(8)}  ${word(game).padEnd(6)}  ${String(game.seconds).padStart(4)} s  ${game.detail || ''}`);
  }
  const failed = games.filter((game) => !game.pass).length;
  const better = games.filter((game) => game.better).length;
  lines.push(`${games.length - failed} of ${games.length} passed${failed ? `, ${failed} failed` : ''}${better ? `; ${better} did better than listed: update multiplayer.status in the catalogue` : ''}`);
  return lines;
}

// The same as a Markdown table, for a job summary.
export function summaryMarkdown(games, heading = 'Multiplayer between two pages') {
  const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  const rows = games.map((game) => `| ${cell(game.title || game.slug)} (\`${game.slug}\`) | ${level(game.listed)} | ${level(game.reached)} | ${word(game)} | ${game.seconds} s | ${cell(game.detail || '')} |`);
  return [`### ${heading}`, '', '| Game | Listed | Reached | Result | Time | What |', '|---|---|---|---|---|---|', ...rows, '', summaryLines(games).pop(), ''].join('\n');
}

export const exitCode = (games) => (games.length && games.every((game) => game.pass) ? 0 : 1);

// What the table says about a game: why it could not be tried, or each tier's
// level, and for a tier that failed what it found.
export function gameDetail(game, most = 240) {
  const cut = (text) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
  if (game.error) return cut(game.error);
  return game.tiers.map((tier) => `tier ${tier.tier}: ${tier.pass ? tier.reached : cut(`${tier.reached === null || tier.reached === undefined ? 'not carried out' : tier.reached}, ${tier.detail}`)}`).join('; ');
}
