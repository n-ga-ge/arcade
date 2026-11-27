// The speed test: does a game hold its own frame cap in this browser, here
// and on a device several times slower? docs/speed.md has what it measures,
// what the verdicts mean and what they do not.
//
//   node tools/web/speedtest.mjs --game <slug> --out <dir> [options]      measure
//   node tools/web/speedtest.mjs --compare OLD.json --with NEW.json       compare two results
//
//   --game SLUG        the game to measure; --games a,b for several, --all
//                      for every catalogue entry that is not listed as broken
//   --out DIR          where the results are written (see below). A result
//                      that is already there is added to: the game and
//                      browser measured replace their old record, the others
//                      stay, so a table can be made one game at a time
//   --browser NAME     chrome (default): the toolchain's Chrome on this
//                      machine's GPU; firefox: Playwright's Firefox;
//                      chrome-software: Playwright's Chromium drawing on the
//                      processor, as CI does
//   --factor F         the slowdown the game must still hold its pace under
//                      (default 4); several, as 2,4, are measured in turn.
//                      A player without the slowdown switch (PATCH
//                      /v1/web/slow) is measured at 1x only, and the result
//                      says so
//   --keys a,b         N-Gage keys pressed in turn, one a second, while it is
//                      measured (default: none when the picture changes by
//                      itself, else the first direction key that changes it
//                      and its opposite)
//   --require VERDICT  cap@1x or cap@<F>x: exit with 1 when a game measured
//                      does not reach it, and say why
//   --enhance SPEC     measure with the game's enhancement profile loaded and
//                      its 3D drawn by the graphics card (docs/enhancements.md):
//                      scale=N (1 is the speed mode: the game's own size; 0
//                      loads the profile and leaves the drawing to the game),
//                      and optionally filter=nearest|linear,
//                      flat=scaler|smooth|sharp and profile=FILE (default: the
//                      profile the game's entry names), with commas between
//                      them, as scale=1 or scale=2,flat=sharp. The record
//                      says what was set (`enhance`). For comparing several
//                      settings in one session there is enhancespeed.mjs
//   --compare FILE     after measuring, say what changed against this older
//                      result (and write compare.md); without a game, compare
//                      FILE with the one given by --with (or <out>/speed.json)
//   --port N           port for the dev server this tool starts (default: a free one)
//   --bin DIR          web build to test (default: eka2l1/build/web/bin of this
//                      checkout, else of $ARCADE_MAIN)
//   --assets DIR       folder with the firmware and games/<slug>.zip (default:
//                      testdata/ of this checkout, else of $ARCADE_MAIN)
//   --verbose          print the page console while it runs
//
// What one game goes through: it is started and brought into play with the
// key script of its catalogue entry (test.script), as the per-game test does
// it. Then, in the same session: a look at whether the picture changes by
// itself or when a direction key is pressed; half a minute at 1x; half a
// minute at each factor; twelve seconds at 1x again, to see that the game is
// still where it was. Each stretch ends with the player's diagnostics report
// (the numbers are the player's own, over its last half minute) and a
// screenshot. A game that quits by itself is started again as often as its
// entry allows (test.attempts).
//
// The numbers only count on a quiet machine: run it alone, one game at a
// time, and look at the screenshots, because the test cannot tell a menu from
// play (a script that stops on a title screen measures the title screen).
//
// Written to --out:
//   speed.json    { kind: "n-ga.ge-speed", v, generated, machine, records }:
//                 one record per game and browser with the verdict, the
//                 headroom, the reasons, the stretches measured
//                 ("measurements") and what the run was (browser version,
//                 renderer, commit, the build's hash)
//   summary.md    the table of all records in speed.json
//   <slug>-<browser>-<factor>x.png    the emulator's screenshot at the end of
//                 each stretch; -start.png the one before the first
//   <slug>-<browser>.log              the page console of the last attempt
//   compare.md    with --compare
//
// Exit code: 0 when every game was measured (and reached --require), 1 when
// one was not, 2 when the command line is wrong.
import { chromium, firefox } from 'playwright';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORM_FILES, checkScript, difference, gameQuery, picture, platformOf, stepTiming } from './gamecheck.mjs';
import {
  SPEED_KIND, SPEED_VERSION, compare, comparisonText, measurement, merged, missed, parseRequirement, recentFps, recordsOf, steady, table, tally, unreachable,
  verdict,
} from './speedcheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OPTIONS = {
  game: 'value', games: 'value', all: 'flag', out: 'value', browser: 'value', factor: 'value', keys: 'value', require: 'value',
  compare: 'value', with: 'value', port: 'value', bin: 'value', assets: 'value', verbose: 'flag', enhance: 'value',
};

function usage(message) {
  console.error(`${message}\nusage: node tools/web/speedtest.mjs (--game SLUG | --games a,b | --all) --out DIR [--browser chrome|firefox|chrome-software] [--factor 4] [--keys a,b]`
    + ' [--require cap@4x] [--enhance scale=1] [--compare OLD.json] [--port N] [--bin DIR] [--assets DIR] [--verbose]\n'
    + '       node tools/web/speedtest.mjs --compare OLD.json (--with NEW.json | --out DIR)');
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const firstLine = (error) => String(error && error.message ? error.message : error).split('\n')[0];
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// --- comparing only --------------------------------------------------------------------

// The records of a result file, or the end of the run with what is wrong
// with it: asked for on the command line, so found out before anything is
// measured.
function recordsFrom(file, option) {
  try {
    return recordsOf(readJson(file), file);
  } catch (error) {
    console.error(`${option}: ${firstLine(error)}`);
    return process.exit(2);
  }
}

function printComparison(oldFile, old, records, outDir) {
  const text = comparisonText(compare(old, records));
  console.log(`\nAgainst ${oldFile}:\n${text}`);
  if (outDir) fs.writeFileSync(path.join(outDir, 'compare.md'), `# Speed test: what changed\n\nAgainst \`${path.basename(oldFile)}\`.\n\n\`\`\`\n${text}\n\`\`\`\n`);
}

const measuring = Boolean(args.game || args.games || args.all);
if (!measuring) {
  if (!args.compare) usage('name a game (--game, --games, --all), or two results to compare (--compare OLD.json --with NEW.json)');
  const fresh = args.with || (args.out ? path.join(args.out, 'speed.json') : null);
  if (!fresh) usage('--compare without a game needs --with NEW.json or --out DIR');
  const old = recordsFrom(args.compare, '--compare');
  printComparison(args.compare, old, recordsFrom(fresh, args.with ? '--with' : '--out'), args.out && fs.existsSync(args.out) ? args.out : null);
  process.exit(0);
}

// --- what to measure ---------------------------------------------------------------------

if ([args.game, args.games, args.all].filter(Boolean).length > 1) usage('give one of --game, --games and --all');
if (!args.out) usage('--out is required');
const browserName = args.browser || 'chrome';
if (!['chrome', 'firefox', 'chrome-software'].includes(browserName)) usage(`unknown browser: ${browserName}`);
if (args.port !== undefined && !(Number(args.port) > 0)) usage('--port must be a positive number');
const factors = String(args.factor || '4').split(',').map(Number);
if (!factors.length || factors.some((factor) => !(factor > 1 && factor <= 64))) usage('--factor must be a number above 1 and at most 64 (or several, with commas)');
const required = args.require === undefined ? null : parseRequirement(args.require);
if (args.require !== undefined && !required) usage(`--require must be cap@1x or cap@<F>x, not "${args.require}"`);
if (required && unreachable(required, factors)) usage(unreachable(required, factors));

// --enhance: { scale, filter, flat, profile } or null.
function parseEnhance(text) {
  const wanted = { scale: null, filter: null, flat: null, profile: null };
  for (const part of String(text).split(',')) {
    const [name, value] = [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)];
    if (part.indexOf('=') < 1 || !Object.hasOwn(wanted, name) || !value) usage(`--enhance: "${part}" is not scale=N, filter=..., flat=... or profile=FILE`);
    wanted[name] = value;
  }
  if (!/^[0-8]$/.test(wanted.scale || '')) usage('--enhance needs scale=N, N from 0 to 8');
  if (wanted.filter && !['nearest', 'linear'].includes(wanted.filter)) usage('--enhance: filter is nearest or linear');
  if (wanted.flat && !['scaler', 'smooth', 'sharp'].includes(wanted.flat)) usage('--enhance: flat is scaler, smooth or sharp');
  return { ...wanted, scale: Number(wanted.scale) };
}
const enhance = args.enhance === undefined ? null : parseEnhance(args.enhance);

const catalogDir = path.join(ROOT, 'catalog', 'games');
const KEYS = readJson(path.join(ROOT, 'catalog', 'schema.json')).$defs.key.enum;
const forcedKeys = args.keys ? args.keys.split(',') : null;
if (forcedKeys && forcedKeys.some((key) => !KEYS.includes(key))) usage(`--keys: unknown key among "${args.keys}"`);

let slugs;
if (args.all) {
  slugs = fs.readdirSync(catalogDir).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)).sort()
    .filter((slug) => readJson(path.join(catalogDir, `${slug}.json`)).status !== 'broken');
} else {
  slugs = String(args.game || args.games).split(',').filter(Boolean);
}
for (const slug of slugs) {
  // The name becomes part of file names and of a URL.
  if (!/^[a-z0-9-]+$/.test(slug)) usage(`not a game name: ${slug}`);
  if (!fs.existsSync(path.join(catalogDir, `${slug}.json`))) usage(`no catalogue entry for ${slug}`);
}
if (!slugs.length) usage('no game to measure');

// Set by tools/env.sh. A worktree has neither the web build nor testdata/; the
// main checkout does.
const MAIN = process.env.ARCADE_MAIN || ROOT;
const firstWith = (file, ...folders) => folders.find((folder) => fs.existsSync(path.join(folder, file))) || folders[0];
const binDir = path.resolve(args.bin || firstWith('eka2l1_web.wasm', path.join(ROOT, 'eka2l1', 'build', 'web', 'bin'), path.join(MAIN, 'eka2l1', 'build', 'web', 'bin')));
const assetsDir = path.resolve(args.assets || firstWith('NGAGE.ROM', path.join(ROOT, 'testdata'), path.join(MAIN, 'testdata')));
const outDir = path.resolve(args.out);
// What is compared with and what is added to, read before anything is
// measured: the older result may be the very file this run replaces, and a
// file that cannot be read should not cost a run.
const compared = args.compare ? recordsFrom(args.compare, '--compare') : null;
const resultFile = path.join(outDir, 'speed.json');
const before = fs.existsSync(resultFile) ? recordsFrom(resultFile, `--out (${resultFile} is in the way: move it)`) : [];
// Records are kept by game and browser. One measured with the enhancement on
// and one without are different measurements of that game: they do not go
// into the same result.
for (const record of before) {
  if (slugs.includes(record.slug) && record.browser === browserName && !record.error && Boolean(record.enhance) !== Boolean(enhance)) {
    usage(`--out: ${resultFile} has ${record.slug} measured ${record.enhance ? 'with the enhancement on' : 'without the enhancement'}; this run would replace it. Give ${enhance ? 'the run with --enhance' : 'this run'} a folder of its own`);
  }
}

// How long things take. A stretch is the half minute the player's
// diagnostics measure over; before it the game gets a moment to settle into
// the new speed, and the report is read a little after, so that its half
// minute lies wholly inside the stretch.
const STRETCH_MS = 31500;
const SETTLE_MS = 3000;
const AGAIN_S = 10;
const ANSWER_MS = 30000;
const START_MS = 90000;
const CHANGED_SHARE = 0.001;
const MAX_ATTEMPTS = 3;
const CONSOLE_KEPT = 400;
// Opposites, for a key cycle that brings the game back to where it was.
const BACK = { left: 'right', right: 'left', up: 'down', down: 'up' };

// --- server and browser --------------------------------------------------------------------

let server = null;
let browser = null;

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
  for (let attempt = 1; ; attempt++) {
    const port = args.port ? Number(args.port) : await freePort();
    const child = spawn('python3', ['-I', path.join(ROOT, 'tools', 'web', 'devserver.py'), '--bin', binDir, '--assets', assetsDir, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let exited = false;
    child.stdout.on('data', (chunk) => { output = (output + chunk).slice(-2000); });
    child.stderr.on('data', (chunk) => { output = (output + chunk).slice(-2000); });
    child.on('error', (error) => { exited = true; output += String(error.message); });
    child.on('exit', () => { exited = true; });
    server = child;
    // The server says "serving ..." once it has the port; an answer on the
    // port could come from someone else's server, with another build.
    const until = Date.now() + 30000;
    while (Date.now() < until && !exited && !/^serving /m.test(output)) await sleep(50);
    if (!exited && /^serving /m.test(output)) return port;
    child.kill('SIGKILL');
    server = null;
    const reason = output.trim().split('\n').pop() || 'it said nothing';
    if (args.port || attempt >= 3) throw new Error(`the dev server did not start on port ${port}: ${reason}`);
  }
}

function toolchainChrome() {
  const root = path.join(process.env.EKA2L1_TOOLCHAIN || '', 'chrome', 'chrome');
  const versions = process.env.EKA2L1_TOOLCHAIN && fs.existsSync(root) ? fs.readdirSync(root).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : [];
  const chrome = versions.length ? path.join(root, versions.pop(), 'chrome-linux64', 'chrome') : null;
  if (!chrome || !fs.existsSync(chrome)) throw new Error('the toolchain has no Chrome (source tools/env.sh, or use --browser chrome-software)');
  return chrome;
}

const LAUNCH = { headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };
const BROWSERS = {
  // The toolchain's Chrome for Testing on the machine's GPU, as in suite.mjs and gametest.mjs.
  chrome: () => chromium.launch({ ...LAUNCH, executablePath: toolchainChrome(), args: ['--use-gl=angle', '--use-angle=gl-egl', '--enable-gpu', '--ignore-gpu-blocklist'] }),
  // Playwright's Chromium drawing WebGL2 on the processor (SwiftShader): what CI has.
  'chrome-software': () => chromium.launch({ ...LAUNCH, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }),
  // Playwright's Firefox, as in suite.mjs.
  firefox: () => firefox.launch({ ...LAUNCH, firefoxUserPrefs: { 'media.autoplay.default': 0, 'gfx.webrender.all': true } }),
};

function withTimeout(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function git(dir, ...command) {
  try {
    return execFileSync('git', ['-C', dir, ...command], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null;
  } catch {
    return null;
  }
}

// What was tested: the commit of this checkout, the hash of the build's wasm
// (two builds of one commit differ when the fork's working tree did) and, when
// the build folder lies in a checkout of the fork, that checkout's commit.
function buildIdentity() {
  let wasm = null;
  try {
    wasm = createHash('sha256').update(fs.readFileSync(path.join(binDir, 'eka2l1_web.wasm'))).digest('hex').slice(0, 16);
  } catch { /* said below, when the game is started */ }
  const fork = git(binDir, 'rev-parse', 'HEAD');
  const arcade = process.env.GITHUB_SHA || git(ROOT, 'rev-parse', 'HEAD');
  return { commit: arcade, forkCommit: fork && fork !== arcade ? fork : null, wasm };
}

// --- one game ----------------------------------------------------------------------------

// A failure that ends the attempt. `ended` marks a game that exited or
// crashed by itself, the one failure that is tried again.
class Ended extends Error {}

// Plays `slug` once and measures it. Resolves to the record's own part
// ({ measurements, moves, ... }); rejects when the game could not be measured.
async function attempt(entry, slug, port) {
  const context = await withTimeout(browser.newContext({ viewport: { width: 1280, height: 800 } }), 60000, 'a new browser context');
  const page = await context.newPage();
  const lines = [];
  const note = (line) => {
    if (args.verbose) console.log(`  ${line.slice(0, 300)}`);
    lines.push(line.length > 400 ? `${line.slice(0, 400)}…` : line);
    if (lines.length > CONSOLE_KEPT) lines.shift();
  };
  let failNow;
  const fatal = new Promise((_, reject) => { failNow = reject; });
  fatal.catch(() => {});
  const guard = (promise) => Promise.race([promise, fatal]);
  const pause = (ms) => guard(sleep(ms));
  let phase = 'loading the player';
  let watching = true;

  page.on('console', (message) => note(`[${message.type()}] ${message.text()}`));
  page.on('pageerror', (error) => { note(`[pageerror] ${error.message}`); failNow(new Ended(`uncaught error in the page while ${phase}: ${firstLine(error)}`)); });
  page.on('crash', () => failNow(new Error(`the page's process died while ${phase}`)));

  const ask = (fn, arg, what = 'the page') => guard(withTimeout(page.evaluate(fn, arg), ANSWER_MS, what).catch((error) => {
    throw new Error(`${what} failed while ${phase}: ${firstLine(error)}`);
  }));
  const request = (method, target, body = null) => ask(async ([m, t, b]) => {
    const res = await window.eka2l1.request(m, t, b === null ? undefined : b);
    return { status: res.status, ok: res.ok, json: res.ok ? res.json() : null };
  }, [method, target, body], `${method} ${target}`);
  const probe = () => ask(async () => {
    const p = window.eka2l1Page || null;
    const status = document.getElementById('status');
    const up = Boolean(p && p.emu && p.emu.module);
    return {
      loaded: Boolean(p),
      status: status ? status.textContent : '',
      error: Boolean(status && status.classList.contains('error')),
      app: p && p.app ? p.app.name : null,
      frames: up ? p.emu.frames() : -1,
      gameEnded: Boolean(p && p.launched && p.ended && !p.ended.stopped),
    };
  });
  const guestShot = async () => {
    const bytes = await ask(async () => {
      const res = await window.eka2l1.request('GET', '/v1/screenshot');
      return res.status === 200 ? Array.from(res.body) : null;
    }, null, 'screenshot');
    return bytes ? Buffer.from(bytes) : null;
  };

  try {
    const response = await guard(page.goto(`http://127.0.0.1:${port}/${gameQuery(entry, slug)}`, { timeout: 60000 }));
    if (!response || !response.ok()) throw new Error(`the player page did not load (HTTP ${response ? response.status() : 'no response'})`);

    // The game starts: the page has an app and has drawn a frame.
    phase = 'starting the game';
    const startTimeout = entry.test && entry.test.timeoutMs > 0 ? entry.test.timeoutMs : START_MS;
    const opened = Date.now();
    for (;;) {
      const state = await probe().catch(() => ({ loaded: false }));
      if (state.error) throw new Error(`the page reported: ${state.status}`);
      if (state.app && state.frames > 0) break;
      if (Date.now() - opened > startTimeout) throw new Error(`the game did not start within ${Math.round(startTimeout / 1000)} s (status: "${state.status || ''}")`);
      await pause(100);
    }

    // From here on a game that exits, or a page that reports an error, ends
    // the attempt at once.
    // A question that got no answer may be asked again a few times (the
    // emulator answers late while it loads); what the answers say ends it.
    (async () => {
      let misses = 0;
      while (watching) {
        let state = null;
        let session = null;
        try {
          state = await probe();
          session = await request('GET', '/v1/session');
          misses = 0;
        } catch (error) {
          if (++misses >= 5) { failNow(error); return; }
        }
        const sessionState = session && session.json && session.json.state;
        if (sessionState && !['running', 'launching'].includes(sessionState)) {
          failNow(new Ended(`the game ${sessionState === 'crashed' ? 'crashed' : `ended (${sessionState})`} while ${phase}`));
          return;
        }
        if (state && state.gameEnded) { failNow(new Ended(`the game ended by itself while ${phase}`)); return; }
        if (state && state.error) { failNow(new Error(`the page reported while ${phase}: ${state.status}`)); return; }
        await sleep(1000);
      }
    })();

    const renderer = await ask(() => {
      const support = window.eka2l1Page.support;
      return support && support.webgl ? support.webgl.renderer : null;
    }).catch(() => null);

    // Keys go straight to the emulator by N-Gage name.
    const codes = await ask(async () => (await import('./eka2l1-client.js')).KEYS, null, 'key table');
    const press = async (key, hold) => {
      await ask(([code]) => window.eka2l1.key(code, true), [codes[key]], 'key down');
      await pause(hold);
      await ask(([code]) => window.eka2l1.key(code, false), [codes[key]], 'key up');
    };

    const script = entry.test ? entry.test.script : null;
    if (script) {
      for (const [index, raw] of script.entries()) {
        const step = stepTiming(raw);
        phase = `replaying script step ${index + 1} of ${script.length}`;
        for (let i = 0; i < step.repeat; i++) {
          if (step.key) await press(step.key, step.hold);
          await pause(step.wait);
        }
      }
    } else {
      phase = 'watching the game boot';
      await pause(15000);
    }

    // The enhancement, once the game's code is loaded: the profile, then the
    // size its 3D is drawn at. Above zero the game's own rasteriser is skipped.
    let enhanced = null;
    if (enhance) {
      phase = 'switching the enhancement on';
      const engine = entry.enhance ? entry.enhance.engine : null;
      const file = enhance.profile ? path.resolve(enhance.profile) : (engine ? path.join(ROOT, 'catalog', 'enhance', `${engine}.json`) : null);
      if (!file) throw new Error(`the catalogue entry of ${slug} names no enhancement profile (give one with --enhance profile=FILE)`);
      const put = await request('PUT', '/v1/enhance/profile', fs.readFileSync(file, 'utf8'));
      if (!put.ok) throw new Error(`the enhancement profile ${path.basename(file)} was refused (HTTP ${put.status})`);
      const body = { scale: enhance.scale, replace: enhance.scale > 0 };
      if (enhance.filter) body.filter = enhance.filter;
      if (enhance.flat) body.flat = enhance.flat;
      const patch = await request('PATCH', '/v1/enhance', JSON.stringify(body));
      if (!patch.ok) throw new Error(`PATCH /v1/enhance ${JSON.stringify(body)} was refused (HTTP ${patch.status})`);
      await pause(1000);
      const status = (await request('GET', '/v1/enhance')).json;
      if (!status || !status.active) throw new Error('the enhancement profile matches no code of this game: no hook was placed');
      if (status.layerFailed) throw new Error('the emulator could not draw the 3D itself (layerFailed): the game drew it');
      enhanced = { profile: path.basename(file), scale: status.scale, replace: status.replace, filter: status.filter, flat: status.flat };
    }

    // Sound needs a gesture of the visitor's; a click on the picture is one.
    // With it the game is measured as a visitor plays it, sound included.
    phase = 'switching sound on';
    await page.mouse.click(640, 300).catch(() => {});

    // Where the script left the game, and whether its picture moves.
    phase = 'looking at the picture';
    const shots = [];
    const keep = (name, png) => {
      if (!png) return;
      const file = `${slug}-${browserName}-${name}.png`;
      fs.writeFileSync(path.join(outDir, file), png);
      shots.push(file);
    };
    const before = await guestShot();
    keep('start', before);
    const seen = before ? picture(before) : null;
    const changed = async (wait) => {
      await pause(wait);
      const after = await guestShot();
      return Boolean(before && after && difference(before, after) > CHANGED_SHARE);
    };
    let moves = null;
    let cycle = [];
    if (forcedKeys) {
      moves = `keys ${forcedKeys.join(', ')}`;
      cycle = forcedKeys;
    } else if (await changed(2000)) {
      moves = 'by itself';
    } else {
      for (const key of Object.keys(BACK)) {
        await press(key, 300);
        if (await changed(700)) {
          moves = `with ${key}/${BACK[key]}`;
          cycle = [key, BACK[key]];
          // Back to where it was before the stretches begin.
          await press(BACK[key], 300);
          await pause(700);
          break;
        }
      }
    }

    // The keys, one a second, for as long as the game is measured: the same
    // rhythm in every stretch, so that the stretches can be compared.
    let pressing = cycle.length > 0;
    const presser = (async () => {
      for (let i = 0; pressing; i++) {
        await press(cycle[i % cycle.length], 300);
        await pause(700);
      }
    })().catch(() => {});

    // The slowdown switch, when this player has it.
    const slowState = async () => {
      const res = await request('GET', '/v1/web/slow');
      return res.ok ? res.json : null;
    };
    const hasSwitch = Boolean(await slowState());
    const setFactor = async (factor) => {
      const res = await request('PATCH', '/v1/web/slow', JSON.stringify({ factor }));
      if (!res.ok || !(Math.abs(res.json.factor - factor) < 0.001)) throw new Error(`the slowdown switch did not take the factor ${factor} (HTTP ${res.status})`);
    };
    const report = () => ask(() => {
      const diag = window.eka2l1Page && window.eka2l1Page.diag;
      return diag && typeof diag.report === 'function' ? diag.report() : null;
    }, null, 'the diagnostics report');

    const measurements = [];
    const notes = [];
    const stretch = async (factor) => {
      phase = `measuring at ${factor}x`;
      if (hasSwitch) await setFactor(factor);
      await pause(SETTLE_MS);
      const slowBefore = hasSwitch && factor > 1 ? await slowState() : null;
      await pause(STRETCH_MS);
      const made = measurement(await report(), factor);
      if (!made) throw new Error('this player has no diagnostics (its report has no speed section): nothing can be measured');
      made.load = Number(os.loadavg()[0].toFixed(1));
      if (slowBefore) {
        // The check that the switch did what it says: the emulation thread
        // waited (factor - 1) times as long as it worked.
        const slowAfter = await slowState();
        const work = slowAfter ? slowAfter.threads.emulation.workUs - slowBefore.threads.emulation.workUs : 0;
        const wait = slowAfter ? slowAfter.threads.emulation.waitUs - slowBefore.threads.emulation.waitUs : 0;
        made.stretched = work > 0 ? Number((1 + wait / work).toFixed(2)) : null;
        if (made.stretched === null) notes.push(`at ${factor}x the switch did not say what it added: the stretch is not checked`);
        else if (!(Math.abs(made.stretched - factor) <= 0.05 * factor)) notes.push(`at ${factor}x the emulation thread was stretched ${made.stretched} times`);
      }
      keep(`${factor}x`, await guestShot());
      measurements.push(made);
      console.log(`  ${slug} ${browserName} at ${factor}x: ${made.fps} frames/s (worst ${made.fpsWorst}), mipsCode ${made.mipsCode}, busy ${made.busy}, `
        + `${made.waitMsPerFrame} ms of waiting per frame, pace ${made.pace || 'not clear'}, findings ${made.findings.join(', ') || 'none'}`);
      return made;
    };

    const base = await stretch(1);
    let again = null;
    if (hasSwitch) {
      try {
        for (const factor of [...factors].sort((p, q) => p - q)) await stretch(factor);
      } finally {
        await setFactor(1).catch(() => {});
      }
      // Is the game still where it was? A shorter stretch at 1x again.
      phase = 'measuring at 1x again';
      await pause(SETTLE_MS + AGAIN_S * 1000 + 1500);
      again = recentFps(await report(), AGAIN_S);
      keep('again', await guestShot());
    } else {
      notes.push(`this player has no slowdown switch (PATCH /v1/web/slow): only 1x was measured`);
    }
    pressing = false;
    await presser;

    return {
      renderer, moves, screen: seen ? { colours: seen.colours, dominant: seen.dominant, blank: seen.blank } : null,
      switch: hasSwitch, measurements, again, steady: steady(base, again), notes, shots, enhance: enhanced,
    };
  } finally {
    watching = false;
    fs.writeFileSync(path.join(outDir, `${slug}-${browserName}.log`), `${lines.join('\n')}\n`);
    await Promise.race([context.close().catch(() => {}), sleep(10000)]);
  }
}

// The record of one game: its attempts, then the verdict.
async function measure(slug, port, identity) {
  const record = {
    slug, title: null, platform: null, browser: browserName, browserVersion: browser.version(), renderer: null,
    ...identity, date: new Date().toISOString(), factors, verdict: 'unmeasured', headroom: null, held: null, why: [],
    switch: null, moves: null, steady: null, again: null, measurements: [], notes: [], shots: [], attempts: 0, error: null,
    // With --enhance: the profile and what the emulator said it draws at.
    enhance: null,
  };
  const started = Date.now();
  try {
    const entry = readJson(path.join(catalogDir, `${slug}.json`));
    record.title = entry.title;
    record.platform = platformOf(entry);
    if (entry.test) checkScript(entry.test.script, KEYS);
    for (const [file, hint] of [[path.join(binDir, 'eka2l1_web.wasm'), 'build it with tools/ci/build-web.sh or pass --bin'],
      ...Object.values(PLATFORM_FILES[platformOf(entry)]).map((firmware) => [path.join(assetsDir, ...firmware.split('/')), 'fetch it with tools/assets/fetch.py or pass --assets']),
      [path.join(assetsDir, 'games', `${slug}.zip`), 'fetch it with tools/assets/fetch.py, pack it with tools/games/pack.py, or pass --assets']]) {
      if (!fs.existsSync(file)) throw new Error(`missing ${file}: ${hint}`);
    }
    const tries = Math.min(MAX_ATTEMPTS, (entry.test && entry.test.attempts) || 1);
    for (;;) {
      record.attempts++;
      try {
        Object.assign(record, await attempt(entry, slug, port));
        break;
      } catch (error) {
        if (!(error instanceof Ended) || record.attempts >= tries) throw error;
        console.log(`  ${slug}: attempt ${record.attempts} of ${tries} ended (${firstLine(error)}), starting again`);
      }
    }
    const base = record.measurements.find((made) => made.factor === 1) || null;
    Object.assign(record, verdict(base, record.measurements.filter((made) => made.factor > 1)));
    if (record.verdict === 'unmeasured') record.error = record.why[0];
    if (record.steady === false) record.notes.push(`after the slowed stretch the game drew ${record.again} frames a second at 1x, for ${base.fps} before: not the same situation`);
  } catch (error) {
    record.error = firstLine(error);
  }
  record.seconds = Math.round((Date.now() - started) / 1000);
  const room = record.headroom === null ? '' : `, headroom ${record.headroom}x`;
  const drawn = record.enhance ? ` (${record.enhance.profile}, 3D at ${record.enhance.scale}x)` : '';
  console.log(`${record.error ? 'NOT MEASURED' : record.verdict.toUpperCase()}  ${slug}  ${browserName}${drawn}${room} in ${record.seconds} s${record.error ? `  ${record.error}` : ''}`);
  for (const line of record.error ? [] : [...record.why, ...record.notes]) console.log(`  ${line}`);
  return record;
}

// --- the run ---------------------------------------------------------------------------

function write(records) {
  const file = resultFile;
  const all = merged(before, records);
  const cpus = os.cpus();
  const result = {
    kind: SPEED_KIND,
    v: SPEED_VERSION,
    generated: new Date().toISOString(),
    // The machine of the last run that wrote here. `threads` is how many it
    // let this process use (a taskset shows there).
    machine: { cpu: cpus.length ? cpus[0].model : null, threads: os.availableParallelism(), of: cpus.length, platform: `${os.platform()} ${os.arch()}` },
    records: all,
  };
  fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  const counts = tally(all).map(([name, count]) => `${count} ${name}`).join(', ');
  fs.writeFileSync(path.join(outDir, 'summary.md'), `# Speed test\n\n${all.length} records (${counts}). Generated ${result.generated} on ${result.machine.cpu || 'an unknown processor'}`
    + ` (${result.machine.threads} of ${result.machine.of} threads).\nWhat the columns and verdicts mean: \`docs/speed.md\`.\n\n${table(all)}\n`);
  return all;
}

let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  // Closing can hang when the browser is stuck; exiting kills what is left.
  if (browser) await Promise.race([browser.close().catch(() => {}), sleep(5000)]);
  if (server) server.kill('SIGKILL');
  process.exit(code);
}
process.on('exit', () => { if (server) server.kill('SIGKILL'); });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(1));

fs.mkdirSync(outDir, { recursive: true });
const records = [];
try {
  const port = await startServer();
  browser = await withTimeout(BROWSERS[browserName](), 60000, 'browser launch');
  const identity = buildIdentity();
  for (const slug of slugs) {
    // A browser that went away cannot measure the next game.
    if (!browser.isConnected()) browser = await withTimeout(BROWSERS[browserName](), 60000, 'browser launch');
    records.push(await measure(slug, port, identity));
    write(records);
  }
} catch (error) {
  console.error(`speedtest: ${firstLine(error)}`);
  await stop(1);
}

let failures = records.filter((record) => record.error).length;
if (required) {
  for (const record of records) {
    const lines = missed(record, required);
    if (!lines.length) continue;
    if (!record.error) failures++;
    console.error(`FAIL  ${lines.join('\n')}`);
  }
}
console.log(`\n${path.join(outDir, 'summary.md')}`);
if (compared) printComparison(args.compare, compared, records, outDir);
await stop(failures ? 1 : 0);
