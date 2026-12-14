// The test one CI job runs for one game: start the game in a browser, replay
// the key script from its catalogue entry and say how far it got.
//
//   node tools/web/gametest.mjs --game <slug> --out <dir> [options]
//
//   --game SLUG        catalog/games/<SLUG>.json and <assets>/games/<SLUG>.zip
//   --out DIR          where <SLUG>.json (the result) and <SLUG>.png (the
//                      emulator's last screenshot) are written
//   --browser NAME     chrome-software (default): Playwright's own Chromium with
//                      software rendering, which is what a CI container has;
//                      chrome: the toolchain's Chrome on this machine's GPU;
//                      firefox: Playwright's Firefox, drawing with what the
//                      machine has (Mesa's software renderer in a CI container)
//   --port N           port for the dev server this tool starts (default: a free one)
//   --bin DIR          web build to test (default: eka2l1/build/web/bin of this
//                      checkout, else of $ARCADE_MAIN)
//   --shell DIR        page sources (eka2l1/src/emu/web/shell of a checkout) laid
//                      over that build's own, to test a change to the page
//                      against a player that was built before it
//   --assets DIR       folder with NGAGE.ROM and games/<slug>.zip (default:
//                      testdata/ of this checkout, else of $ARCADE_MAIN); an
//                      N-Gage 2.0 game ("platform": "ngage2") needs
//                      devices/rm-409.zip and ngage2/ngage-1.40.1557.sis
//                      there instead of NGAGE.ROM
//   --entry FILE       read the catalogue entry from FILE instead (to try a
//                      changed script without editing the catalogue)
//   --time-limit SEC   give up after this long, in each attempt (default:
//                      start-up timeout + script length + a margin)
//   --verbose          print the page console while it runs
//   --enhance FILE     load this enhancement profile (catalog/enhance/<engine>.json)
//                      as soon as the game runs, with replacing off, and record
//                      in the result what it captured: shows that the hooks do
//                      not disturb the game (docs/enhancements.md)
//   --enhance-scale N  with --enhance: once the script has run, have the
//                      graphics card draw the game's 3D at N times its size (1
//                      to 8; 1 is the speed mode), the game's own rasteriser
//                      skipped. The checks that follow (the game runs, draws,
//                      is shown, and changes) then hold for the game played
//                      that way
//   --take-turns       a key press and a screenshot of the test's own wait for
//                      each other. Only for a player built before keys were
//                      queued (it froze in Firefox when the two met); the test
//                      lets them overlap otherwise, as they do for a visitor
//
// Levels, from what a machine can check:
//   broken   the game did not install or launch, the page reported an error,
//            the wasm aborted, the game exited, or it never drew a picture
//   boots    it launched, frames advance, the emulator's own screenshot is
//            not blank, and the page's canvas shows that same picture (a game
//            that runs behind a canvas of one colour is broken for the visitor)
//   menu, ingame   the level its script expects ("test.expect"), when after
//            the whole script the game still runs, frames still advance (by
//            themselves or when a key is pressed) and the screen is not
//            blank; for ingame the picture must also change by itself or when
//            a direction key is pressed
// This shows that the game is alive on a real screen after its script. It
// cannot tell which screen that is: a script that stops short of play, on an
// animated title screen, still reaches the level it names.
// An entry with a test passes when it reaches at least "test.expect". An entry
// without one gets a boot check and always passes. An entry listed as broken
// passes while it stays broken, and the result says when it did better. A run
// that could not be carried out (no browser, missing files, the emulator or
// the firmware did not come up, the browser or its page process died) has
// "reached": null and fails whatever the entry says.
//
// A game that quits by itself now and then can be given more than one try
// ("test.attempts", at most 5): when an attempt ends because the game exited
// or crashed before it reached its level, or because the page started the
// game again itself (its copy protection refused its files: Pro Series Golf,
// the page's `refusals`), the test starts again in a new browser context,
// with a fresh page and emulator. No other failure is tried again. A restart
// by the page ends the attempt at once: the script's keys are timed for the
// start that was refused, and while the game starts again the N-Gage
// application is in front and takes them (OK there opened its Store). The result says how many attempts there were ("attempts") and why the
// earlier ones failed ("earlierAttempts"); the screenshot and the console are
// those of the last one. To try this path without waiting for a game to quit,
// GAMETEST_END_ATTEMPTS=N ends each of the first N attempts as if the game had
// exited, as soon as it runs (for testing this script only). A later attempt is
// started only when it fits, with its whole time limit, in 14 minutes from the
// start (ATTEMPTS_WITHIN_MS), so that a run never takes more than 20 minutes:
// a CI job runs the game twice, in Chromium and in Firefox, and has 45.
//
// GAMETEST_INPUT_DIRECT=1 has the player deliver keys on the page's thread, as
// it did before it queued them: in Firefox the test then ends with "the page's
// thread stopped answering during a key press" for a game that reads pixels
// when a key arrives (Civilization), which is the fault the overlap of keys
// and screenshots is there to catch (for testing this script only).
//
// Exit code 0 on pass, 1 on fail, 2 when the command line is wrong. It always
// ends: every wait has a limit and the browser and the server are stopped.
//
// Beside the verdict the result keeps what the player's diagnostics said about
// the run ("perf": frame rates and the codes of its findings; perfFrom() in
// gamecheck.mjs, docs/diagnostics.md). That is a record only: it never changes
// pass or fail, and a player without diagnostics has no such block. So is
// "keys": how many key events of the script the guest was given and how long
// each took to get there (askKeys()).
import { chromium, firefox } from 'playwright';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER_NAMES, FIREFOX_PREFS, PLATFORM_FILES, SHOWN_AT, checkScript, difference, gameQuery, likeness, perfFrom, picture, platformOf, scriptMs, stepTiming, targetLevel, verdict, rank } from './gamecheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OPTIONS = { game: 'value', out: 'value', browser: 'value', port: 'value', bin: 'value', shell: 'value', assets: 'value', entry: 'value', 'time-limit': 'value', verbose: 'flag', enhance: 'value', 'enhance-scale': 'value', 'take-turns': 'flag' };

function usage(message) {
  console.error(`${message}\nusage: node tools/web/gametest.mjs --game <slug> --out <dir> [--browser chrome-software|chrome|firefox] [--port N] [--bin DIR] [--shell DIR] [--assets DIR] [--entry FILE] [--time-limit SEC] [--verbose] [--enhance FILE [--enhance-scale N]] [--take-turns]`);
  process.exit(2);
}

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const name = process.argv[i].replace(/^--/, '');
  if (!process.argv[i].startsWith('--') || !OPTIONS[name]) usage(`unknown argument: ${process.argv[i]}`);
  if (OPTIONS[name] === 'flag') { args[name] = true; continue; }
  if (i + 1 >= process.argv.length) usage(`--${name} needs a value`);
  args[name] = process.argv[++i];
}
if (!args.out) usage('--out is required');
if (!args.game && args.entry) {
  // The game is the one the entry names. Read now: without a name there is
  // nowhere to write a result.
  try {
    args.game = JSON.parse(fs.readFileSync(args.entry, 'utf8')).slug;
  } catch (error) {
    usage(`cannot read ${args.entry}: ${error.message}`);
  }
}
if (!args.game) usage('--game is required');
// The name becomes part of file names and of a URL.
if (typeof args.game !== 'string' || !/^[a-z0-9-]+$/.test(args.game)) usage(`not a game name: ${args.game}`);
if (args.browser && !BROWSER_NAMES.includes(args.browser)) usage(`unknown browser: ${args.browser}`);
if (args['enhance-scale'] !== undefined && (!args.enhance || !/^[1-8]$/.test(args['enhance-scale']))) usage('--enhance-scale takes 1 to 8 and needs --enhance FILE');
for (const name of ['port', 'time-limit']) {
  if (args[name] !== undefined && !(Number(args[name]) > 0)) usage(`--${name} must be a positive number`);
}

// Set by tools/env.sh. A worktree has neither the web build nor testdata/; the
// main checkout does.
const MAIN = process.env.ARCADE_MAIN || ROOT;
const firstWith = (file, ...folders) => folders.find((folder) => fs.existsSync(path.join(folder, file))) || folders[0];
const binDir = path.resolve(args.bin || firstWith('eka2l1_web.wasm', path.join(ROOT, 'eka2l1', 'build', 'web', 'bin'), path.join(MAIN, 'eka2l1', 'build', 'web', 'bin')));
const shellDir = args.shell ? path.resolve(args.shell) : null;
const assetsDir = path.resolve(args.assets || firstWith('NGAGE.ROM', path.join(ROOT, 'testdata'), path.join(MAIN, 'testdata')));
const outDir = path.resolve(args.out);
const browserName = args.browser || 'chrome-software';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// How long a game with no script is watched: at least BOOT_MIN_MS, so a crash
// shortly after launch is seen, and up to BOOT_MAX_MS for its first picture.
const BOOT_MIN_MS = 15000;
const BOOT_MAX_MS = 45000;
// One question to the page, and the page's script starting after the load.
// Generous: the CI machine is slow and shared.
const ANSWER_MS = 30000;
const PAGE_MS = 30000;
// The diagnostics report is a record, not a check: it gets this long and is
// done without when it takes longer.
const PERF_MS = 2000;
// A picture counts as changed when more than this share of its pixels differ.
const CHANGED_SHARE = 0.001;
const CONSOLE_KEPT = 200;
const CONSOLE_TAIL = 40;

// --- the result ----------------------------------------------------------------

const started = Date.now();
// What one attempt finds out; a new attempt starts from this again.
const attemptState = () => ({
  gameLoaded: false, // the page has downloaded the game: from here on, failures are the game's
  reached: null,
  error: null,
  ended: false, // the game exited or crashed by itself: the one failure tried again
  startMs: null,
  readyMs: null,
  frames: null,
  renderer: null,
  checks: {},
  perf: null, // what the player's diagnostics said, when it has them
  perfAsked: false, // at the end of the script
  shot: null, // the last screenshot worth keeping
  shotBlank: true,
  console: [],
  enhance: null, // with --enhance: the capture machine's counters after the script
  keys: null, // how the script's keys reached the guest, when the player can say
});
const run = {
  slug: args.game,
  entry: null,
  phase: 'reading the catalogue entry',
  version: null,
  attempt: 0, // the attempt under way, from 1
  attemptStarted: started,
  earlier: [], // why the attempts before this one failed: { reached, error, seconds }
  ...attemptState(),
};
// Attempts of this run that end as if the game had exited (see the header).
const FORCED_ENDS = Number(process.env.GAMETEST_END_ATTEMPTS) || 0;
const MAX_ATTEMPTS = 5;
// A later attempt is only started when it fits in this much time from the
// start of the run, with its whole time limit: a CI job has 45 minutes for
// two runs, one per browser, and one stopped at its timeout writes no result.
const ATTEMPTS_WITHIN_MS = 14 * 60000;
let browser = null;
let server = null;
let finished = false;

// A failure with its consequence: 'setup' means the test could not be carried
// out, 'broken' means the game is.
class Problem extends Error {
  constructor(message, level, cause = null) {
    super(message);
    this.level = level;
    this.cause = cause; // the page's own error, when a question to it failed
  }
}
const problem = (message, cause = null) => new Problem(message, run.gameLoaded ? 'broken' : 'setup', cause);
const setupProblem = (message) => new Problem(message, 'setup');
const firstLine = (error) => String(error && error.message ? error.message : error).split('\n')[0];
// A question that failed for a reason that may pass (the page was mid-load),
// as opposed to one that got no answer at all.
const passing = (error) => error instanceof Problem && Boolean(error.cause) && !error.cause.timedOut;

// Rejects as soon as something fatal happens (page crash, reported error,
// game exit, ...), so that no wait outlives the game. See guard(). Each
// attempt has its own: arm() makes a new one.
let failNow;
let fatal;
function arm() {
  fatal = new Promise((_, reject) => { failNow = reject; });
  fatal.catch(() => {});
}
arm();
const guard = (promise) => Promise.race([promise, fatal]);
const pause = (ms) => guard(sleep(ms));

function withTimeout(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`), { timedOut: true })), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function commit() {
  // Forgejo and GitHub Actions both set GITHUB_SHA.
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null;
  } catch {
    return null;
  }
}

async function finish() {
  if (finished) return;
  finished = true;

  const entry = run.entry || { status: 'untested', test: null };
  const { expect, pass, better } = verdict(entry, run.reached);
  let error = run.error;
  if (!pass && !error) error = `expected ${expect}, reached ${run.reached}`;

  const result = {
    slug: run.slug,
    title: run.entry ? run.entry.title : null,
    expect,
    reached: run.reached,
    pass,
    seconds: Math.round((Date.now() - started) / 1000),
    startMs: run.startMs,
    readyMs: run.readyMs,
    frames: run.frames,
    browser: browserName,
    browserVersion: run.version,
    renderer: run.renderer,
    commit: commit(),
    checks: run.checks,
    attempts: run.attempt,
  };
  if (run.earlier.length) result.earlierAttempts = run.earlier;
  if (run.enhance) result.enhance = run.enhance;
  if (run.perf) result.perf = run.perf;
  if (run.keys) result.keys = run.keys;
  if (better) {
    result.better = true;
    result.note = `listed as ${expect}, reached ${run.reached}: the catalogue entry can be updated`;
  }
  if (error) {
    result.error = error;
    result.console = run.console.slice(-CONSOLE_TAIL);
  }

  try {
    fs.mkdirSync(outDir, { recursive: true });
    const shotFile = path.join(outDir, `${run.slug}.png`);
    // Never leave an older run's picture next to this result.
    fs.rmSync(shotFile, { force: true });
    if (run.shot) fs.writeFileSync(shotFile, run.shot);
    fs.writeFileSync(path.join(outDir, `${run.slug}.json`), JSON.stringify(result, null, 2) + '\n');
  } catch (writeError) {
    console.error(`could not write the result to ${outDir}: ${writeError.message}`);
    result.pass = false;
  }

  const level = run.reached === null ? 'not run' : `reached ${run.reached}`;
  if (run.perf) {
    const { findings, ...numbers } = run.perf;
    console.log(`diagnostics  ${run.slug}  ${Object.entries(numbers).map(([name, value]) => `${name} ${value}`).join(', ')}; findings: ${findings.join(', ') || 'none'}`);
  }
  if (run.keys) console.log(`keys  ${run.slug}  ${Object.entries(run.keys).map(([name, value]) => `${name} ${value}`).join(', ')}`);
  console.log(`${result.pass ? 'PASS' : 'FAIL'}  ${run.slug}  ${level}${expect ? ` (expected ${expect})` : ''} in ${result.seconds} s${run.attempt > 1 ? ` after ${run.attempt} attempts` : ''}${better ? '  BETTER than listed' : ''}${error ? `  ${error}` : ''}`);

  // Closing can hang when the browser is stuck; exiting kills what is left
  // (Playwright ends its browsers when this process exits).
  if (browser) await Promise.race([browser.close().catch(() => {}), sleep(5000)]);
  if (server) server.kill('SIGKILL');
  dropBrowserTemp();
  process.exit(result.pass ? 0 : 1);
}

function failed(error) {
  if (finished) return;
  const level = error instanceof Problem ? error.level : 'setup';
  run.error = firstLine(error);
  run.reached = level === 'broken' ? 'broken' : null;
  run.ended = level === 'broken' && error instanceof Problem && error.ended === true;
}

process.on('exit', () => { if (server) server.kill('SIGKILL'); dropBrowserTemp(); });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    failed(setupProblem(`interrupted by ${signal} while ${run.phase}`));
    finish();
  });
}

// --- server and browser --------------------------------------------------------

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// Starts tools/web/devserver.py and resolves to its port once it serves.
async function startServer() {
  // A port this tool picked can be taken by someone else before the server
  // binds it, so that is tried again; a port the caller asked for is not.
  for (let attempt = 1; ; attempt++) {
    const port = args.port ? Number(args.port) : await freePort();
    const child = spawn('python3', ['-I', path.join(ROOT, 'tools', 'web', 'devserver.py'), '--bin', binDir, ...(shellDir ? ['--shell', shellDir] : []), '--assets', assetsDir, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let exited = false;
    child.stdout.on('data', (chunk) => { output = (output + chunk).slice(-2000); });
    child.stderr.on('data', (chunk) => { output = (output + chunk).slice(-2000); });
    child.on('error', (error) => { exited = true; output += String(error.message); });
    child.on('exit', () => { exited = true; });
    server = child;

    // The server says "serving ..." once it has the port. Waiting for that line
    // rather than for an answer on the port matters: an answer could come from
    // someone else's server that was already there, with another build.
    const until = Date.now() + 30000;
    while (Date.now() < until && !exited && !/^serving /m.test(output)) await sleep(50);
    if (!exited && /^serving /m.test(output)) return port;

    child.kill('SIGKILL');
    server = null;
    const reason = output.trim().split('\n').pop() || 'it said nothing';
    if (args.port || attempt >= 3) throw setupProblem(`the dev server did not start on port ${port}: ${reason}`);
  }
}

function toolchainChrome() {
  const root = path.join(process.env.EKA2L1_TOOLCHAIN || '', 'chrome', 'chrome');
  // Newest version last: "linux-131" after "linux-99".
  const versions = process.env.EKA2L1_TOOLCHAIN && fs.existsSync(root) ? fs.readdirSync(root).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : [];
  const chrome = versions.length ? path.join(root, versions.pop(), 'chrome-linux64', 'chrome') : null;
  if (!chrome || !fs.existsSync(chrome)) throw new Error('the toolchain has no Chrome (source tools/env.sh, or use --browser chrome-software)');
  return chrome;
}

// Signals are handled here (see above), so that an interrupted run still
// writes its result; Playwright still ends the browser when this process exits.
const LAUNCH = { headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };

const BROWSERS = {
  // Playwright's Chromium drawing WebGL2 on the CPU (SwiftShader). Asked for by
  // name, so a run on a laptop with a GPU renders the same way CI does, and so
  // a Chromium that no longer falls back to software by itself still gets it.
  'chrome-software': () => chromium.launch({ ...LAUNCH, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }),
  // The toolchain's Chrome for Testing on the machine's GPU, as in suite.mjs.
  chrome: async () => chromium.launch({ ...LAUNCH, executablePath: toolchainChrome(), args: ['--use-gl=angle', '--use-angle=gl-egl', '--enable-gpu', '--ignore-gpu-blocklist'] }),
  // Playwright's Firefox (its preferences are in gamecheck.mjs). It draws
  // WebGL2 with what the machine has: the GPU on a laptop, Mesa's software
  // renderer (llvmpipe) in a CI container. There it needs a display, which
  // may be Xvfb (tools/ci/with-display.sh), because headless Firefox makes no
  // GL context without one; without it, or without Mesa, the page says that
  // the browser lacks WebGL2, and FIREFOX_WEBGL below is what the test adds.
  // Firefox keeps what a page holds as large blobs (the firmware and the game
  // it downloaded) in files of the temporary folder, mozilla-temp-<number>,
  // and leaves them there when it is stopped the hard way, as it is at the
  // end of a run: some 40 MB a run, 3.8 GB after the 65 games of the
  // catalogue, on a /tmp that is memory. So it gets a temporary folder of its
  // own, which this tool removes (dropBrowserTemp).
  firefox: () => {
    browserTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'gametest-firefox-'));
    return firefox.launch({ ...LAUNCH, firefoxUserPrefs: FIREFOX_PREFS, env: { ...process.env, TMPDIR: browserTemp } });
  },
};
let browserTemp = null;
function dropBrowserTemp() {
  if (!browserTemp) return;
  try {
    fs.rmSync(browserTemp, { recursive: true, force: true });
  } catch {
    // Not worth a failed run; the next start of the machine clears it.
  }
  browserTemp = null;
}
// For the page's message that the browser has no WebGL2, in Firefox.
const FIREFOX_WEBGL = 'headless Firefox draws WebGL2 only with a display and a GL library: in a container run this under tools/ci/with-display.sh, which starts Xvfb, and install Mesa (libegl1, libgl1-mesa-dri)';

// --- the page --------------------------------------------------------------------

let page = null;

const ask = (fn, arg, what = 'the page') => guard(withTimeout(page.evaluate(fn, arg), ANSWER_MS, what).catch((error) => {
  throw problem(`${what} failed while ${run.phase}: ${firstLine(error)}`, error);
}));

// What the page says about itself. With `session`, also what the emulator says
// about the launched game (only once the game runs: before that the emulator
// is busy installing and would answer late).
const probe = (session = false) => ask(async (wantSession) => {
  const p = window.eka2l1Page || null;
  const status = document.getElementById('status');
  const up = Boolean(p && p.emu && p.emu.module);
  const out = {
    loaded: Boolean(p),
    status: status ? status.textContent : '',
    error: Boolean(status && status.classList.contains('error')),
    app: p && p.app ? p.app.name : null,
    frames: up ? p.emu.frames() : -1,
    // The game the page launched has closed or crashed by itself (the page's
    // own record; an emulator that stopped is not counted here).
    gameEnded: Boolean(p && p.launched && p.ended && !p.ended.stopped),
    // Times the page started the game again because its copy protection
    // refused its files (shell/app.js, event `app-refused`).
    refused: p && Array.isArray(p.refusals) ? p.refusals.length : 0,
    session: null,
  };
  if (wantSession && up) {
    const res = await p.emu.request('GET', '/v1/session');
    if (res.ok) out.session = res.json();
  }
  return out;
}, session);

// What draws the game's picture, for the result: the numbers of a run say
// little without it. The page knows (support.js). Firefox tells a page only a
// family of graphics cards ("Intel(R) HD Graphics, or similar", and a name of
// that kind for a software renderer too), so there the test asks a WebGL
// context of its own for the driver's name, which the launch preferences let
// it have. It asks once, in a page of its own that is closed before the
// player is opened: a second WebGL context made on the player's page while a
// game runs made the hang described at turn() below all but certain, in a
// player that still delivered keys on the page's thread.
// null when nobody can say.
let firefoxRenderer = null;
async function askFirefoxRenderer() {
  let asking = null;
  try {
    asking = await browser.newPage();
    firefoxRenderer = await withTimeout(asking.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
      return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) || '') || null : null;
    }), ANSWER_MS, 'the renderer');
  } catch {
    firefoxRenderer = null;
  }
  if (asking) await Promise.race([asking.context().close().catch(() => {}), sleep(5000)]);
}
const rendererName = async () => firefoxRenderer || ask(() => {
  const support = window.eka2l1Page.support;
  return support && support.webgl ? support.webgl.renderer : null;
}, null, 'the renderer').catch(() => null);

// A key press and a screenshot of the emulator overlap, as a visitor's keys
// overlap with whatever reads pixels: the watcher's screenshots come while the
// script presses its keys. That is on purpose. A player that delivered a key
// on the page's thread froze for good in Firefox when the key came during a
// pixel read (the page's thread waited in a loop for the emulator's lock, the
// game's thread held the lock and waited for the read, and in Firefox a
// worker's gl.readPixels() does not return while the page's thread is busy:
// docs/emulator-port.md, "Keys and touches"). Civilization, whose first key
// comes with the watcher's first screenshot, did in five runs of six. The
// player now queues its keys for a thread of their own; were that undone, this
// test would say KEY_HANG again.
// With --take-turns a key press and a screenshot wait for each other, which
// is how the test had to run against a player from before that queue.
let turns = Promise.resolve();
const turn = (work) => {
  if (!args['take-turns']) return work();
  const mine = turns.then(work, work);
  turns = mine.catch(() => {});
  return mine;
};
const KEY_HANG = ': the page\'s thread stopped answering during a key press';
const FIREFOX_KEY_HANG = ' (a player that delivers keys on the page\'s thread does this in Firefox: it waits for the emulator\'s lock while the game thread, which holds the lock, waits for a pixel read that Firefox does not finish while the page\'s thread is busy. docs/emulator-port.md, "Keys and touches"; --take-turns is the way round it for a player built before the input queue)';

// With --enhance: what the capture machine counted, for every hook of the
// profile's images that are loaded (those of other games are left out).
let enhanceLoaded = false;
async function readEnhance() {
  const status = await ask(async () => (await window.eka2l1.request('GET', '/v1/enhance')).json(), null, 'enhancement status');
  const loaded = new Set(status.hooks.filter((hook) => (hook.addresses || []).length).map((hook) => hook.image));
  run.enhance = {
    active: status.active, replace: status.replace, frames: status.frames, triangles: status.triangles,
    hooks: status.hooks.filter((hook) => loaded.has(hook.image))
      .map((hook) => ({ image: hook.image, at: hook.at, do: hook.do, hits: hook.hits, faults: hook.faults })),
  };
  return status;
}

// The emulator's own screenshot: the guest's screen, whatever the page shows.
async function guestShot(keep = true) {
  const bytes = await turn(() => ask(async () => {
    const res = await window.eka2l1.request('GET', '/v1/screenshot');
    return res.status === 200 ? Array.from(res.body) : null;
  }, null, 'screenshot'));
  if (!bytes) return null;
  const png = Buffer.from(bytes);
  const seen = picture(png);
  // Keep the newest real picture; a blank one only while there is nothing better.
  if (keep && (!seen.blank || run.shotBlank)) {
    run.shot = png;
    run.shotBlank = seen.blank;
  }
  return { png, ...seen };
}

// What the visitor sees: the page's canvas as the browser composites it. The
// emulator's screenshot above comes from inside the guest and stays right even
// when presenting the frame to the page fails.
// The page's own overlays (the "click for sound" hint) are hidden for the
// picture, so that only the canvas is compared.
// Chromium takes this picture from its compositor. Firefox has the page's own
// process paint it again, from what each element holds, and a canvas that a
// worker draws holds a picture there only while the browser still ties the two
// together. A player that let Firefox cut that tie (the canvas handed to the
// graphics thread by way of another worker: shell/canvas.js of the fork has
// the story) gives a transparent canvas here and fails the check, and where
// Firefox composites in software, as in a CI container, the visitor's screen
// stood still as well.
async function pageShot() {
  const overlays = (hidden) => page.evaluate((hide) => {
    for (const id of ['overlay', 'setup']) {
      const element = document.getElementById(id);
      if (!element) continue;
      if (hide) { element.dataset.wasHidden = String(element.hidden); element.hidden = true; }
      else if (element.dataset.wasHidden !== undefined) { element.hidden = element.dataset.wasHidden === 'true'; delete element.dataset.wasHidden; }
    }
  }, hidden);
  try {
    await overlays(true);
    return await withTimeout(page.locator('#canvas').screenshot({ timeout: 15000 }), 20000, 'the page screenshot');
  } catch {
    return null; // the test goes on without it rather than fail on the camera
  } finally {
    await overlays(false).catch(() => {});
  }
}

// How alike the page and the emulator's screenshot are, at the best of a few
// moments. The emulator is paused for the two pictures: a game that plays a
// video or scrolls changes between one screenshot and the next, most of all
// on a slow machine, and would look unlike itself. `best` is null when it
// could not be measured; `uncaptured` says that the emulator's screenshot was
// there every time and the page's canvas never could be photographed (hidden,
// or of no size), which is a page that shows nothing, not a missing camera.
async function shownOnPage() {
  const emulator = (verb) => ask(async (what) => {
    const response = await window.eka2l1.request('POST', `/v1/emulator/${what}`);
    return response.status;
  }, verb, verb).catch(() => null);
  let best = null;
  let uncaptured = 0;
  const attempts = 3;
  for (let attempt = 0; attempt < attempts; attempt++) {
    await emulator('pause');
    let alike = null;
    try {
      await pause(400); // the last frame the game drew reaches the page
      const guest = await guestShot(false);
      const shown = await pageShot();
      if (guest && !shown) uncaptured++;
      alike = guest && shown ? likeness(shown, guest.png) : null;
    } finally {
      await emulator('resume');
    }
    if (alike !== null && (best === null || alike > best)) best = alike;
    if (best !== null && best >= SHOWN_AT) break;
    await pause(1500);
  }
  return { best, uncaptured: uncaptured === attempts };
}

const watchState = () => ({ running: false, sawFrames: false, sawPicture: false, lastFrames: -1 });
let watch = watchState();

// Runs for the whole test, beside the script: notices when the page reports an
// error or the game exits, and whether the game ever drew a picture.
// One watcher per attempt: it stops when its attempt is over. A game that
// ended by itself is told apart from other errors (it is marked `ended`, the
// one failure tried again), so that is looked at first: the page then also
// reports an error when the game crashed.
async function watcher() {
  const mine = run.attempt;
  const fail = failNow;
  let lastShotAt = 0;
  let misses = 0;
  while (!finished && run.attempt === mine) {
    try {
      const state = await probe(watch.running);
      if (run.attempt !== mine) return;
      misses = 0;
      const ended = (message) => Object.assign(problem(message), { ended: true });
      const session = state.session;
      if (watch.running && run.attempt <= FORCED_ENDS) throw ended(`the game ended (exited, forced by GAMETEST_END_ATTEMPTS) while ${run.phase}`);
      if (session && session.state && !['running', 'launching'].includes(session.state)) {
        const exit = session.lastExit && session.lastExit.fatal ? ` (${session.lastExit.fatal})` : '';
        throw ended(`the game ${session.state === 'crashed' ? 'crashed' : `ended (${session.state})`}${exit} while ${run.phase}`);
      }
      // Before the game runs the session is not asked: the page's record says it.
      if (state.gameEnded) throw ended(`the game ended by itself while ${run.phase}${state.status ? `: ${state.status}` : ''}`);
      // The page restarts a game whose copy protection refused its files: a
      // new start, which the script has to begin again from its first step.
      if (state.refused > 0) throw ended(`the game's copy protection refused its files and the page started it again, while ${run.phase}`);
      if (state.error) throw problem(`the page reported: ${state.status}${browserName === 'firefox' && /WebGL2/.test(state.status) ? ` (${FIREFOX_WEBGL})` : ''}`);
      if (watch.running) {
        if (watch.lastFrames >= 0 && state.frames > watch.lastFrames) watch.sawFrames = true;
        watch.lastFrames = state.frames;
        run.frames = state.frames;
        if (!watch.sawPicture && Date.now() - lastShotAt >= 3000) {
          lastShotAt = Date.now();
          const shot = await guestShot();
          if (shot && !shot.blank) watch.sawPicture = true;
        }
      }
    } catch (error) {
      // The page can fail to answer once (mid-load); it must not stay silent.
      if (!passing(error) || ++misses >= 5) {
        fail(error instanceof Problem ? error : setupProblem(firstLine(error)));
        return;
      }
    }
    await sleep(watch.running ? 1000 : 250);
  }
}

async function waitRunning(timeoutMs) {
  const opened = Date.now();
  let state = { status: '', frames: -1, app: null, loaded: false };
  for (;;) {
    state = await probe().catch((error) => { if (passing(error)) return state; throw error; });
    if (run.readyMs === null && state.frames >= 0) run.readyMs = Date.now() - opened;
    if (state.app && state.frames > 0) {
      run.startMs = Date.now() - opened;
      return;
    }
    const waited = Date.now() - opened;
    // The page's own script runs within moments of the load; without it there
    // is no player here to wait for.
    if (!state.loaded && waited > Math.min(timeoutMs, PAGE_MS)) throw problem(`the player page did not load within ${Math.round(waited / 1000)} s`);
    if (waited > timeoutMs) {
      const what = state.app ? `${state.app} was launched but drew no frame` : `the game did not start (status: "${state.status}")`;
      throw problem(`${what} within ${Math.round(timeoutMs / 1000)} s`);
    }
    await pause(100);
  }
}

// Frames presented since the counter read `first`, waiting up to `windowMs`;
// returns as soon as there are two.
async function framesSince(first, windowMs) {
  const until = Date.now() + windowMs;
  let now = (await probe()).frames;
  while (Date.now() < until && now - first < 2) {
    await pause(250);
    now = (await probe()).frames;
  }
  return now - first;
}

// A screenshot that is not blank, trying for a while: a fade between two
// screens is black for a moment.
async function steadyShot(tries, gapMs) {
  let shot = null;
  for (let i = 0; i < tries; i++) {
    if (i) await pause(gapMs);
    shot = await guestShot();
    if (shot && !shot.blank) return shot;
  }
  return shot;
}

// Does the picture change by itself, or when a direction key is pressed? A
// game in play does one or the other; a screen that is stuck does neither.
// Does the picture change, by itself or when a key is pressed? The direction
// keys are tried first; then the keys the entry says do something in this
// game, because some games stand still until one of their own keys is used
// (a golfer at the tee, a board waiting for a move).
async function pictureChanges(before, press, actionKeys = []) {
  // These pictures are evidence only: the one kept as the game's thumbnail is
  // from before the keys were pressed.
  await pause(2000);
  let after = await guestShot(false);
  if (after && difference(before.png, after.png) > CHANGED_SHARE) return 'by itself';
  const directions = ['left', 'right', 'up', 'down'];
  for (const key of [...directions, ...actionKeys.filter((key) => !directions.includes(key))]) {
    await press(key, 300);
    await pause(directions.includes(key) ? 700 : 1500);
    after = await guestShot(false);
    if (after && difference(before.png, after.png) > CHANGED_SHARE) return `after ${key}`;
  }
  return null;
}

// How the keys of the script reached the guest, as the result's "keys" block:
// how many key events the player was handed, how many its input thread gave
// the guest and how many it dropped, and the delay from the call on the page
// to the event being in the guest's queue (GET /v1/web/input of the web
// frontend: mean, longest, and the shares under 1 ms and under 16 ms). A
// record only, like "perf". null for a player without that route.
async function askKeys() {
  try {
    const input = await withTimeout(page.evaluate(async () => {
      const res = await window.eka2l1.request('GET', '/v1/web/input');
      return res.status === 200 ? res.json() : null;
    }), PERF_MS, 'the input queue');
    // No key, no record: a game without a script has none to speak of.
    if (!input || !input.delay || !input.posted) return null;
    const under = (us) => Number((input.delay.classes.filter((c) => c.underUs !== null && c.underUs <= us).reduce((sum, c) => sum + c.count, 0) / Math.max(1, input.delay.count)).toFixed(3));
    return {
      events: input.posted, delivered: input.delivered, dropped: input.dropped.full + input.dropped.detached + input.dropped.stale,
      meanMs: Number((input.delay.meanUs / 1000).toFixed(2)), maxMs: Number((input.delay.maxUs / 1000).toFixed(1)), under1Ms: under(1000), under16Ms: under(16000),
    };
  } catch {
    return null;
  }
}

// What the player's diagnostics say about the run so far, as the result's
// "perf" block, or null. Never in the way: it does not go through ask(), so a
// game that has just failed can still be asked what it found, and a player
// without diagnostics, a page that is gone or one that does not answer in
// time gives null and no error. Why a player that has diagnostics gave no
// block is printed, because the result does not say.
async function askPerf() {
  if (!page) return null;
  const asked = Date.now();
  let perf = null;
  try {
    const report = await withTimeout(page.evaluate(() => {
      const diag = window.eka2l1Page && window.eka2l1Page.diag;
      return diag && typeof diag.report === 'function' ? diag.report() : null;
    }), PERF_MS, 'the report');
    perf = perfFrom(report);
    if (report !== null && !perf) console.log(`diagnostics  ${run.slug}  not kept: what the page answered is not a report`);
  } catch (error) {
    console.log(`diagnostics  ${run.slug}  not read: ${firstLine(error)}`);
  }
  if (args.verbose) console.log(`  the diagnostics report took ${Date.now() - asked} ms`);
  return perf;
}

// The read at the end of the run. A run that got to the end of its script has
// its numbers from there (see attempt()); when it then ended with an error, it is
// asked again for what was found since: the crash, the lost picture. A run
// that never got that far is asked here for the first time.
async function lastPerf() {
  if (run.perfAsked && !run.error) return;
  const later = await askPerf();
  if (run.perf && later) run.perf.findings = [...new Set([...later.findings, ...run.perf.findings])];
  else run.perf = run.perf || later;
}

// --- the test --------------------------------------------------------------------

// What every attempt shares: the entry, the files, the dev server and the
// browser. Returns what an attempt needs.
async function prepare() {
  // The catalogue entry.
  const entryFile = path.resolve(args.entry || path.join(ROOT, 'catalog', 'games', `${args.game}.json`));
  let entry;
  try {
    entry = JSON.parse(fs.readFileSync(entryFile, 'utf8'));
  } catch (error) {
    throw setupProblem(`cannot read the catalogue entry ${entryFile}: ${error.message}`);
  }
  if (!entry || typeof entry !== 'object' || typeof entry.slug !== 'string') throw setupProblem(`${entryFile} is not a catalogue entry`);
  run.entry = entry;

  const script = entry.test ? entry.test.script : null;
  if (entry.test) {
    const keys = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalog', 'schema.json'), 'utf8')).$defs.key.enum;
    try {
      checkScript(script, keys);
      if (rank(entry.test.expect) < 0) throw new Error(`test.expect is "${entry.test.expect}"`);
      const tries = entry.test.attempts;
      if (tries !== undefined && !(Number.isInteger(tries) && tries >= 1 && tries <= MAX_ATTEMPTS)) {
        throw new Error(`test.attempts must be a whole number from 1 to ${MAX_ATTEMPTS}`);
      }
    } catch (error) {
      throw setupProblem(`${entryFile}: ${error.message}`);
    }
  }
  const startTimeout = entry.test && entry.test.timeoutMs > 0 ? entry.test.timeoutMs : 90000;
  const attempts = entry.test && entry.test.attempts ? entry.test.attempts : 1;

  // The backstop behind every other limit, armed again for each attempt
  // (attempt() does). A run that reaches it ends there: it is not tried again.
  const limitMs = args['time-limit'] ? Number(args['time-limit']) * 1000 : startTimeout + (script ? Math.round(scriptMs(script) * 1.5) : BOOT_MAX_MS) + 150000;

  for (const [file, hint] of [[path.join(binDir, 'eka2l1_web.wasm'), 'build it with tools/ci/build-web.sh or pass --bin'],
    ...(shellDir ? [[path.join(shellDir, 'eka2l1-client.js'), '--shell takes the folder with the page\'s sources, eka2l1/src/emu/web/shell of a checkout']] : []),
    ...Object.values(PLATFORM_FILES[platformOf(entry)]).map((firmware) => [path.join(assetsDir, ...firmware.split('/')), 'fetch it with tools/assets/fetch.py --fw <slug> or pass --assets']),
    [path.join(assetsDir, 'games', `${run.slug}.zip`), 'fetch it with tools/assets/fetch.py, pack it with tools/games/pack.py, or pass --assets']]) {
    if (!fs.existsSync(file)) throw setupProblem(`missing ${file}: ${hint}`);
  }

  run.phase = 'starting the dev server';
  const port = await startServer();

  run.phase = 'starting the browser';
  try {
    browser = await withTimeout(BROWSERS[browserName](), 60000, 'browser launch');
  } catch (error) {
    throw setupProblem(`could not start ${browserName}: ${firstLine(error)}`);
  }
  run.version = browser.version();
  if (browserName === 'firefox') await askFirefoxRenderer();
  // A browser that goes away is not the game's doing.
  browser.on('disconnected', () => { if (!finished) failNow(setupProblem(`the browser went away while ${run.phase}`)); });
  return { entry, script, startTimeout, attempts, limitMs, port };
}

// The backstop of the attempt under way.
let limitTimer = null;

// One try at the game, in a browser context of its own: nothing the page or
// the emulator kept from an earlier attempt is there.
async function attempt({ entry, script, startTimeout, limitMs, port }) {
  clearTimeout(limitTimer);
  limitTimer = setTimeout(() => {
    failed(new Problem(`time limit of ${Math.round(limitMs / 1000)} s reached while ${run.phase}`, 'setup'));
    finish();
  }, limitMs);
  limitTimer.unref();

  // The page's events belong to this attempt only.
  const mine = run.attempt;
  const fail = failNow;
  run.phase = 'opening a page';
  page = await guard(withTimeout(browser.newPage({ viewport: { width: 1280, height: 800 } }), 60000, 'a new page')).catch((error) => {
    throw error instanceof Problem ? error : setupProblem(`could not open a page: ${firstLine(error)}`);
  });
  // The page console, for the result of a failed run. A line that repeats the
  // one before it except for its numbers (a periodic status line) replaces it,
  // so that the last lines kept are not all the same message.
  let lastShape = null;
  let repeats = 0;
  const record = (line) => {
    if (run.attempt !== mine) return;
    if (args.verbose) console.log(`  ${line.slice(0, 400)}`);
    const text = line.length > 400 ? `${line.slice(0, 400)}…` : line;
    const shape = text.replace(/\d+/g, '#');
    if (shape === lastShape) {
      repeats++;
      run.console[run.console.length - 1] = `${text}  (${repeats} lines like this)`;
      return;
    }
    lastShape = shape;
    repeats = 1;
    run.console.push(text);
    if (run.console.length > CONSOLE_KEPT) run.console.shift();
  };
  // A thread of the emulator that dies is reported twice: Emscripten prints
  // "worker sent an error! <file>:<line>: <message>" and then throws the
  // ErrorEvent, which reaches here as "[object ErrorEvent]". The printed
  // line is what says what happened.
  let workerError = null;
  page.on('console', (message) => {
    const text = message.text();
    const worker = /worker sent an error!\s*\S+:\s*(.*)/.exec(text);
    if (worker) workerError = worker[1];
    record(`[${message.type()}] ${text}`);
  });
  page.on('pageerror', (error) => {
    record(`[pageerror] ${error.message}`);
    const text = /^\[object \w*Event\]$/.test(firstLine(error)) && workerError ? `a thread of the emulator died: ${workerError}` : firstLine(error);
    if (run.attempt === mine) fail(problem(`uncaught error in the page while ${run.phase}: ${text}`));
  });
  // Nor is a page whose process dies: a game that fails traps inside the wasm
  // (an uncaught error, above). A dead renderer is a browser fault or a machine
  // out of memory, and must not pass for a game that is listed as broken.
  page.on('crash', () => { record('[crash]'); if (run.attempt === mine) fail(setupProblem(`the page's process died while ${run.phase}`)); });
  // Once the page has the game's bytes, the firmware is installed and the
  // emulator works: whatever fails after that is about this game.
  const gamePath = `/local/games/${run.slug}.zip`;
  page.on('response', (response) => {
    if (new URL(response.url()).pathname !== gamePath) return;
    if (response.ok()) response.finished().then((error) => { if (!error && run.attempt === mine) run.gameLoaded = true; }, () => {});
  });

  run.phase = 'loading the player';
  // An N-Gage 2.0 game names the phone's files instead of the ROM; the page
  // then starts with the memory a phone needs.
  const url = `http://127.0.0.1:${port}/${gameQuery(entry, run.slug)}`;
  const response = await guard(page.goto(url, { timeout: 60000 })).catch((error) => {
    throw error instanceof Problem ? error : setupProblem(`the player page did not load: ${firstLine(error)}`);
  });
  if (!response || !response.ok()) throw setupProblem(`the player page did not load (HTTP ${response ? response.status() : 'no response'})`);
  watcher();

  run.phase = 'starting the game';
  await waitRunning(startTimeout);
  const since = Date.now();
  watch.running = true;
  run.renderer = await rendererName();

  if (process.env.GAMETEST_INPUT_DIRECT) {
    // For testing this script only: the player delivers keys on the page's
    // thread, as it did before it queued them (see turn()).
    await ask(async () => (await window.eka2l1.request('PATCH', '/v1/web/input', { direct: true })).status, null, 'the input switch');
  }

  if (args.enhance) {
    run.phase = 'loading the enhancement profile';
    const profile = fs.readFileSync(path.resolve(args.enhance), 'utf8');
    const loaded = await ask(async ([body]) => {
      const res = await window.eka2l1.request('PUT', '/v1/enhance/profile', body);
      return { ok: res.ok, status: res.status, text: res.ok ? null : res.text() };
    }, [profile], 'enhancement profile');
    if (!loaded.ok) throw setupProblem(`the enhancement profile was refused (${loaded.status}): ${loaded.text}`);
    enhanceLoaded = true;
  }

  // Keys go straight to the emulator by N-Gage name: the page's own bindings
  // differ per game.
  const codes = await ask(async () => (await import('./eka2l1-client.js')).KEYS, null, 'key table');
  const send = (key, down) => turn(() => ask(([code, pressed]) => window.eka2l1.key(code, pressed), [codes[key], down], down ? 'key down' : 'key up')).catch((error) => {
    if (!(error instanceof Problem) || !error.cause || !error.cause.timedOut) throw error;
    throw new Problem(`${error.message}${KEY_HANG}${browserName === 'firefox' ? FIREFOX_KEY_HANG : ''}`, error.level, error.cause);
  });
  const press = async (key, hold) => {
    await send(key, true);
    await pause(hold);
    await send(key, false);
  };

  if (script) {
    for (const [index, raw] of script.entries()) {
      const step = stepTiming(raw);
      run.phase = `replaying script step ${index + 1} of ${script.length}`;
      for (let i = 0; i < step.repeat; i++) {
        if (step.key) await press(step.key, step.hold);
        await pause(step.wait);
      }
    }
  }
  if (args.enhance) {
    const status = await readEnhance();
    if (!status.active) throw setupProblem('the enhancement profile matches no code of this game: no hook was placed');
    if (args['enhance-scale']) {
      run.phase = 'switching the enhancement layer on';
      const scale = Number(args['enhance-scale']);
      const presentsBefore = status.presents;
      const patched = await ask(async ([wanted]) => {
        const res = await window.eka2l1.request('PATCH', '/v1/enhance', JSON.stringify({ scale: wanted }));
        return { ok: res.ok, status: res.status };
      }, [scale], 'enhancement scale');
      if (!patched.ok) throw setupProblem(`PATCH /v1/enhance { scale: ${scale} } was refused (${patched.status})`);
      // A few pictures drawn that way before anything is checked.
      await pause(3000);
      const drawn = await readEnhance();
      run.enhance.scale = drawn.scale;
      run.enhance.composed = drawn.composed;
      run.enhance.layerFailed = Boolean(drawn.layerFailed);
      if (drawn.layerFailed) throw setupProblem('the emulator could not draw the 3D itself (layerFailed)');
      // Without these the checks below would hold for the game drawing its 3D itself.
      if (drawn.scale !== scale || !drawn.replace) throw setupProblem(`the emulator did not take the scale ${scale}: it says scale ${drawn.scale}, replace ${drawn.replace} (a build without the GPU layer?)`);
      if (!(drawn.presents > presentsBefore)) throw setupProblem('no picture went through the layer in three seconds');
    }
  }
  // A game with no script is watched for a while. One whose script was too
  // short to see a picture gets the same patience before it is called blank.
  run.phase = script ? 'waiting for a picture after the script' : 'watching the game boot';
  const least = script ? 0 : BOOT_MIN_MS;
  while (Date.now() - since < BOOT_MAX_MS && !(Date.now() - since >= least && watch.sawPicture && watch.sawFrames)) await pause(500);

  // The diagnostics are read here, at the end of the script: their rates are
  // those of the last half minute of play, and the checks below pause the
  // emulator and press keys of their own, which is not the game's speed.
  run.perfAsked = true;
  run.perf = await guard(askPerf());
  run.keys = await guard(askKeys());

  // How far did it get? Still here means: installed, launched, no reported
  // error, no abort, not exited.
  run.phase = script ? 'checking the screen after the script' : 'checking the screen';
  const target = targetLevel(entry);
  const shot = await steadyShot(5, 1500);
  let counted = (await probe()).frames;
  let advancing = await framesSince(counted, 6000);
  let nudged = false;
  if (advancing < 1) {
    // The counter only moves when the game draws, and a screen that waits for
    // a key draws nothing. Move down and back up: a game that is alive redraws,
    // one that hangs does not.
    nudged = true;
    counted = (await probe()).frames;
    await press('down', 120);
    await pause(400);
    await press('up', 120);
    advancing = await framesSince(counted, 4000);
  }
  if (advancing > 0) watch.sawFrames = true;
  if (shot && !shot.blank) watch.sawPicture = true;
  run.frames = (await probe()).frames;
  run.checks = { framesAtEnd: advancing, nudged, screen: shot ? { colours: shot.colours, dominant: shot.dominant } : null };

  if (!watch.sawPicture || !watch.sawFrames) {
    run.reached = 'broken';
    run.error = !watch.sawPicture ? 'the game runs but its screen stayed blank (one colour)' : 'the game stopped drawing: no new frame, not even after a key';
    return;
  }
  // The game draws. Does the page show it? A game that runs behind a canvas of
  // one colour is broken for the visitor, whatever the emulator says.
  const { best: alike, uncaptured } = await shownOnPage();
  run.checks.pageLikeness = alike;
  // How the canvas got to the graphics thread: 'direct' in one transfer
  // (shell/canvas.js of the fork), null in a player from before that. A
  // record, except that it explains the failure below in Firefox.
  const handoff = await ask(() => {
    const given = window.eka2l1Page.emu && window.eka2l1Page.emu.canvasHandoff;
    return given && typeof given.state === 'string' ? given.state : null;
  }, null, 'the canvas hand-over').catch(() => null);
  run.checks.canvasHandoff = handoff;
  if (uncaptured) {
    run.reached = 'broken';
    run.error = 'the game draws, but the page\'s canvas could not be photographed in three tries (hidden, or of no size): the visitor sees nothing of it';
    return;
  }
  if (alike !== null && alike < SHOWN_AT) {
    run.reached = 'broken';
    const why = browserName === 'firefox' && handoff !== 'direct'
      ? '; this player hands its canvas to the graphics thread by way of another worker, and Firefox then cuts the page off from the picture (the fork\'s shell/canvas.js is the remedy)' : '';
    run.error = `the game draws, but the page does not show it (likeness ${alike}, needs ${SHOWN_AT}): the visitor sees something else${why}`;
    return;
  }
  run.reached = 'boots';
  if (rank(target) <= rank('boots')) return;

  if (advancing < 1 || !shot || shot.blank) {
    run.error = `expected ${target}: after the script ${advancing < 1 ? 'no new frame was drawn, not even after a key' : 'the screen is blank (one colour)'}`;
    return;
  }
  run.reached = target === 'ingame' ? 'menu' : target;
  if (target !== 'ingame') return;

  run.phase = 'checking that the picture changes';
  // After a nudge the screen may have moved on: compare against how it looks now.
  // The soft keys open menus in most games: they come last.
  const actions = Object.keys((entry.controls && entry.controls.actions) || {});
  const actionKeys = [...actions.filter((key) => key !== 'lsk' && key !== 'rsk'), ...actions.filter((key) => key === 'lsk' || key === 'rsk')];
  const changes = await pictureChanges(nudged ? (await guestShot(false)) || shot : shot, press, actionKeys);
  run.checks.changes = changes;
  if (changes) run.reached = 'ingame';
  else run.error = 'expected ingame: after the script the picture neither changed in 2 s nor after a direction key or one of the game\'s own keys';
}

// Closes the attempt's page and its context, and clears what the attempt
// found out, for the next one.
async function nextAttempt() {
  const old = page;
  page = null;
  if (old) await Promise.race([old.context().close().catch(() => {}), sleep(10000)]);
  Object.assign(run, attemptState());
  turns = Promise.resolve();
  watch = watchState();
  enhanceLoaded = false;
  arm();
}

let plan = null;
try {
  plan = await prepare();
} catch (error) {
  failed(error);
}
while (plan) {
  run.attempt++;
  run.attemptStarted = Date.now();
  try {
    await attempt(plan);
  } catch (error) {
    failed(error);
  }
  // A run that failed on the way still says what the hooks did, if the page answers.
  if (enhanceLoaded && !run.enhance) await readEnhance().catch(() => {});
  // What the diagnostics found is worth the most on a run that failed (a crash,
  // an unsupported browser). A run that the time limit or a signal ends does
  // not come by here: it keeps what it had.
  await lastPerf();
  // Only a game that quit by itself before its level is tried again.
  if (finished || !run.ended || verdict(plan.entry, run.reached).pass || run.attempt >= plan.attempts) break;
  const seconds = Math.round((Date.now() - run.attemptStarted) / 1000);
  if (Date.now() - started + plan.limitMs > ATTEMPTS_WITHIN_MS) {
    console.log(`no retry  ${run.slug}  attempt ${run.attempt} of ${plan.attempts} ended by itself, but another one could outlast ${ATTEMPTS_WITHIN_MS / 60000} minutes`);
    break;
  }
  console.log(`retry  ${run.slug}  attempt ${run.attempt} of ${plan.attempts} reached ${run.reached} in ${seconds} s: ${run.error}`);
  run.earlier.push({ reached: run.reached, error: run.error, seconds });
  await nextAttempt();
}
await finish();
