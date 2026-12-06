#!/usr/bin/env node
// The spin test: what a game's thread does while the game plays, with the
// rest for a thread that reads the clock in a loop (the fork's
// common/webdiag/spin.h; the switch `spin` of PATCH /v1/web/waits) off and
// on in turn inside one session.
//
// Some games wait for their next frame by reading the time in a loop. The
// emulator used to turn that loop at full speed, one core of the visitor's
// machine for nothing; now the thread rests until the clock moves. This test
// says, for a game, which clock it reads and how often, and what the rest
// changes: the frames shown, the thread's busy share, the processor time of
// the whole browser, the timers that came late.
//
//   node tools/web/spintest.mjs --game bounce-boing-voyage --out /abs/dir
//   node tools/web/spintest.mjs --games glimmerati,worms-world-party --out /abs/dir --browser firefox
//
//   --game SLUG, --games a,b   the catalogue entries to play
//   --out DIR          result folder (spintest.json, summary.md, a page
//                      console per game)
//   --browser NAME     chrome (the toolchain's Chrome, GPU), chrome-software
//                      or firefox
//   --bin DIR          the web build to serve (default: the checkout's)
//   --rounds N         times each way (default 3: off, on, off, on, off, on)
//   --seconds N        length of one measured stretch (default 10)
//   --only off|on      measure one way only (a build without the switch:
//                      off)
//   --slow F           the slowdown switch (PATCH /v1/web/slow), for "a
//                      device F times slower"
//   --script-slow F    the slowdown switch while the key script is replayed
//                      only (default: as --slow), and
//   --script-spin off|on   the rest's switch meanwhile (default: on), and
//   --settle N         seconds to wait after the script before measuring:
//                      for a state a game only gets into on a slow device
//                      (Space Impact Evolution X's Game Over with its sound
//                      engine left calling itself: --script-slow 4
//                      --script-spin off --settle 20)
//   --query Q          more page parameters (jit=0)
//   --no-script        do not replay the entry's key script: measure the
//                      screen the game starts on
//   --port N           the dev server's port (default: a free one)
//   --assets DIR       folder with the firmware and games/<slug>.zip
//
// SPINTEST_FIREFOX_PREFS in the environment, as JSON, sets more Firefox
// preferences for the run ({"privacy.resistFingerprinting": true} makes the
// page's clocks coarse).
//
// The game is started as a visitor starts it, its key script is replayed,
// and then the stretches are measured: the switch is set, two seconds pass,
// two readings are taken `--seconds` apart. A reading is GET /v1/web/diag,
// GET /v1/web/waits and the processor time of every process of the browser
// (from /proc, so Linux only). spincheck.mjs works out the rates.
//
// Exit status: 0 measured, 1 a game did not start or ended, 2 the command
// line is wrong. Run it alone: these are rates of a busy thread.
import { chromium, firefox } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIREFOX_PREFS, PLATFORM_FILES, checkScript, platformOf, stepTiming } from './gamecheck.mjs';
import { SPIN_KIND, SPIN_VERSION, rates, summary, table } from './spincheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OPTIONS = {
  game: 'value', games: 'value', out: 'value', browser: 'value', bin: 'value', rounds: 'value', seconds: 'value', only: 'value', slow: 'value',
  query: 'value', 'no-script': 'flag', port: 'value', assets: 'value', 'script-slow': 'value', 'script-spin': 'value', settle: 'value',
};

function usage(message) {
  console.error(`${message}\nusage: node tools/web/spintest.mjs (--game SLUG | --games a,b) --out DIR [--browser chrome|firefox|chrome-software] [--bin DIR]`
    + ' [--rounds 3] [--seconds 10] [--only off|on] [--slow F] [--script-slow F] [--script-spin off|on] [--settle N] [--query Q] [--no-script] [--port N] [--assets DIR]');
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

if (!args.game === !args.games) usage('give one of --game and --games');
if (!args.out) usage('--out is required');
const browserName = args.browser || 'chrome';
if (!['chrome', 'firefox', 'chrome-software'].includes(browserName)) usage(`unknown browser: ${browserName}`);
const rounds = args.rounds === undefined ? 3 : Number(args.rounds);
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 20) usage('--rounds must be a whole number from 1 to 20');
const seconds = args.seconds === undefined ? 10 : Number(args.seconds);
if (!(seconds >= 2 && seconds <= 300)) usage('--seconds must be from 2 to 300');
if (args.only !== undefined && !['off', 'on'].includes(args.only)) usage('--only is off or on');
const slow = args.slow === undefined ? 1 : Number(args.slow);
if (!(slow >= 1 && slow <= 16)) usage('--slow must be from 1 to 16');
const scriptSlow = args['script-slow'] === undefined ? slow : Number(args['script-slow']);
if (!(scriptSlow >= 1 && scriptSlow <= 16)) usage('--script-slow must be from 1 to 16');
if (args['script-spin'] !== undefined && !['off', 'on'].includes(args['script-spin'])) usage('--script-spin is off or on');
const settle = args.settle === undefined ? 0 : Number(args.settle);
if (!(settle >= 0 && settle <= 600)) usage('--settle must be from 0 to 600');
if (args.port !== undefined && !(Number(args.port) > 0)) usage('--port must be a positive number');

const catalogDir = path.join(ROOT, 'catalog', 'games');
const KEYS = readJson(path.join(ROOT, 'catalog', 'schema.json')).$defs.key.enum;
const slugs = String(args.game || args.games).split(',').filter(Boolean);
for (const slug of slugs) {
  if (!/^[a-z0-9-]+$/.test(slug)) usage(`not a game name: ${slug}`);
  if (!fs.existsSync(path.join(catalogDir, `${slug}.json`))) usage(`no catalogue entry for ${slug}`);
}

const MAIN = process.env.ARCADE_MAIN || ROOT;
const firstWith = (file, ...folders) => folders.find((folder) => fs.existsSync(path.join(folder, file))) || folders[0];
const bin = path.resolve(args.bin || firstWith('eka2l1_web.wasm', path.join(ROOT, 'eka2l1', 'build', 'web', 'bin'), path.join(MAIN, 'eka2l1', 'build', 'web', 'bin')));
if (!fs.existsSync(path.join(bin, 'eka2l1_web.wasm'))) usage(`no web build in ${bin}`);
const assetsDir = path.resolve(args.assets || firstWith('NGAGE.ROM', path.join(ROOT, 'testdata'), path.join(MAIN, 'testdata')));
const outDir = path.resolve(args.out);
const query = String(args.query || '').replace(/^[?&]+/, '');
const states = args.only ? [args.only] : ['off', 'on'];

// --- the dev server and the browser --------------------------------------------------------

let server = null;
let browser = null;
let browserTemp = null;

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

async function startServer(port) {
  const child = spawn('python3', ['-I', path.join(ROOT, 'tools', 'web', 'devserver.py'), '--bin', bin, '--assets', assetsDir, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let exited = false;
  child.stdout.on('data', (chunk) => { output = (output + chunk).slice(-2000); });
  child.stderr.on('data', (chunk) => { output = (output + chunk).slice(-2000); });
  child.on('exit', () => { exited = true; });
  server = child;
  const until = Date.now() + 30000;
  while (Date.now() < until && !exited && !/^serving /m.test(output)) await sleep(50);
  if (exited || !/^serving /m.test(output)) throw new Error(`the dev server did not start on port ${port}: ${output.trim().split('\n').pop() || 'it said nothing'}`);
}

function toolchainChrome() {
  const root = path.join(process.env.EKA2L1_TOOLCHAIN || '', 'chrome', 'chrome');
  const versions = process.env.EKA2L1_TOOLCHAIN && fs.existsSync(root) ? fs.readdirSync(root).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : [];
  const chrome = versions.length ? path.join(root, versions.pop(), 'chrome-linux64', 'chrome') : null;
  if (!chrome || !fs.existsSync(chrome)) throw new Error('the toolchain has no Chrome (source tools/env.sh, or use --browser chrome-software)');
  return chrome;
}

const LAUNCH = { headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };
// More Firefox preferences for one run, as JSON in SPINTEST_FIREFOX_PREFS: how
// the rests were tried against a clock a browser makes coarse
// ({"privacy.resistFingerprinting": true}).
const extraPrefs = process.env.SPINTEST_FIREFOX_PREFS ? JSON.parse(process.env.SPINTEST_FIREFOX_PREFS) : {};
const BROWSERS = {
  chrome: () => chromium.launch({ ...LAUNCH, executablePath: toolchainChrome(), args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=gl-egl', '--enable-gpu', '--ignore-gpu-blocklist'] }),
  'chrome-software': () => chromium.launch({ ...LAUNCH, args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }),
  firefox: () => {
    browserTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'spintest-firefox-'));
    return firefox.launch({ ...LAUNCH, firefoxUserPrefs: { ...FIREFOX_PREFS, ...extraPrefs }, env: { ...process.env, TMPDIR: browserTemp } });
  },
};

function withTimeout(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function cleanUp() {
  if (browser) await withTimeout(browser.close(), 10000, 'closing the browser').catch(() => {});
  browser = null;
  if (server) server.kill('SIGKILL');
  server = null;
  if (browserTemp) fs.rmSync(browserTemp, { recursive: true, force: true });
  browserTemp = null;
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => { cleanUp().finally(() => process.exit(130)); });
}

// The processor time, in seconds, that this script's browser has used: every
// process below this one but the dev server, user and system time together.
// Null where /proc is not there.
function browserCpuSeconds() {
  try {
    const parents = new Map();
    const times = new Map();
    for (const name of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      let stat;
      try {
        stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8');
      } catch (error) {
        continue;
      }
      // The command's name is in brackets and may hold spaces.
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      parents.set(Number(name), Number(fields[1]));
      times.set(Number(name), Number(fields[11]) + Number(fields[12]));
    }
    let ticks = 0;
    for (const pid of parents.keys()) {
      if (server && pid === server.pid) continue;
      let at = pid;
      let mine = false;
      for (let depth = 0; depth < 64 && at > 1; depth++) {
        at = parents.get(at);
        if (at === process.pid) { mine = true; break; }
        if (server && at === server.pid) break;
      }
      if (mine) ticks += times.get(pid);
    }
    return ticks / 100;
  } catch (error) {
    return null;
  }
}

// --- one game ------------------------------------------------------------------------------

function address(entry, slug, port) {
  const files = PLATFORM_FILES[platformOf(entry)];
  const params = Object.entries(files).map(([name, file]) => `${name}=/local/${file}`);
  return `http://127.0.0.1:${port}/?${[...params, `game=/local/games/${slug}.zip`, 'persist=0', ...(query ? [query] : [])].join('&')}`;
}

async function play(entry, slug, port) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const lines = [];
  let failNow;
  const fatal = new Promise((_, reject) => { failNow = reject; });
  fatal.catch(() => {});
  const guard = (promise) => Promise.race([promise, fatal]);
  page.on('console', (message) => { lines.push(`[${message.type()}] ${message.text()}`.slice(0, 400)); if (lines.length > 400) lines.shift(); });
  page.on('pageerror', (error) => failNow(new Error(`uncaught error in the page: ${firstLine(error)}`)));
  page.on('crash', () => failNow(new Error('the page\'s process died')));
  const ask = (fn, arg, what = 'the page') => guard(withTimeout(page.evaluate(fn, arg), 30000, what));

  const state = () => ask(() => {
    const p = window.eka2l1Page || null;
    const up = Boolean(p && p.emu && p.emu.module);
    let frames = -1;
    try { frames = up ? p.emu.frames() : -1; } catch (error) { frames = -1; }
    const status = document.getElementById('status');
    return {
      app: Boolean(p && p.app), launched: Boolean(p && p.launched), frames, ended: Boolean(p && p.launched && p.ended && !p.ended.stopped),
      error: Boolean(status && status.classList.contains('error')), status: status ? status.textContent : '',
    };
  });
  const check = (now, what) => {
    if (now.error) throw new Error(`the page reported: ${now.status}`);
    if (now.ended) throw new Error(`the game ended by itself ${what}`);
  };
  const request = (method, target, body = null) => ask(async ([m, t, b]) => {
    const response = await window.eka2l1.request(m, t, b);
    return { ok: response.ok, status: response.status, json: response.ok ? response.json() : null };
  }, [method, target, body], `${method} ${target}`);

  try {
    const response = await guard(page.goto(address(entry, slug, port), { timeout: 60000 }));
    if (!response || !response.ok()) throw new Error(`the player page did not load (HTTP ${response ? response.status() : 'no response'})`);
    const began = Date.now();
    let now = await state();
    while (!(now.app && now.launched && now.frames > 0)) {
      check(now, 'while it started');
      if (Date.now() - began > 150000) throw new Error(`the game did not start within 150 s (status: "${now.status}")`);
      await guard(sleep(200));
      now = await state();
    }

    const setSlow = async (factor) => {
      const set = await request('PATCH', '/v1/web/slow', JSON.stringify({ factor }));
      if (!set.ok) throw new Error(`PATCH /v1/web/slow was refused (${set.status})`);
    };
    if (scriptSlow > 1) await setSlow(scriptSlow);
    if (args['script-spin'] !== undefined) {
      const set = await request('PATCH', '/v1/web/waits', JSON.stringify({ spin: args['script-spin'] === 'on' }));
      if (!set.ok) throw new Error(`PATCH /v1/web/waits was refused (${set.status})`);
    }

    const script = !args['no-script'] && entry.test && Array.isArray(entry.test.script) ? entry.test.script : null;
    if (script) {
      checkScript(script, KEYS);
      const codes = await ask(async () => (await import('./eka2l1-client.js')).KEYS, null, 'key table');
      const send = (key, down) => ask(([code, pressed]) => { window.eka2l1.key(code, pressed); }, [codes[key], down], 'a key');
      for (const raw of script) {
        const step = stepTiming(raw);
        for (let i = 0; i < step.repeat; i++) {
          if (step.key) {
            await send(step.key, true);
            await guard(sleep(step.hold));
            await send(step.key, false);
          }
          await guard(sleep(step.wait));
        }
      }
      check(await state(), 'during its key script');
    }
    if (settle > 0) {
      await guard(sleep(settle * 1000));
      check(await state(), 'after its key script');
    }
    if (slow !== scriptSlow) await setSlow(slow);

    const read = async () => {
      const [diag, waits] = await Promise.all([request('GET', '/v1/web/diag'), request('GET', '/v1/web/waits')]);
      if (!diag.ok) throw new Error(`GET /v1/web/diag answered ${diag.status}`);
      return { diag: diag.json, waits: waits.ok ? waits.json : null, cpuSeconds: browserCpuSeconds() };
    };

    const first = await read();
    const hasSwitch = Boolean(first.waits && typeof first.waits.spin === 'boolean');
    if (!hasSwitch && states.includes('on')) throw new Error('this build has no spin switch in /v1/web/waits (use --only off)');

    const measured = [];
    for (let round = 1; round <= rounds; round++) {
      for (const spin of states) {
        if (hasSwitch) {
          const set = await request('PATCH', '/v1/web/waits', JSON.stringify({ spin: spin === 'on' }));
          if (!set.ok) throw new Error(`PATCH /v1/web/waits was refused (${set.status})`);
        }
        await guard(sleep(2000));
        const a = await read();
        await guard(sleep(seconds * 1000));
        const b = await read();
        check(await state(), 'while it was measured');
        const result = rates(a, b);
        if (!result) throw new Error('the emulator\'s clock did not move between two readings');
        measured.push({ round, spin, load: os.loadavg()[0], rates: result });
        const calls = result.calls.slice(0, 3).map((call) => `${call.name} ${call.perSecond}/s`).join(', ');
        console.log(`${slug} ${spin.padEnd(3)} ${round}/${rounds}: ${result.fps} frames/s, busy ${result.busy}, own ${result.own}, code at ${result.mipsCode ?? '–'} MIPS, browser ${result.cpu ?? '–'} cores, `
          + `${result.callsPerSecond} calls/s (${calls}), rest ${result.rests.share} of the time in ${result.rests.perSecond}/s, timers late over 1 ms ${result.timers.lateOver1ms}`);
      }
    }
    await page.locator('#canvas').screenshot({ path: path.join(outDir, `${slug}-${browserName}.png`), timeout: 15000 }).catch(() => {});
    // The emulator's own account of the loops, whole, for reading by eye.
    const last = await read();
    return { measured, spinning: last.waits ? last.waits.spinning || null : null };
  } finally {
    fs.writeFileSync(path.join(outDir, `${slug}-${browserName}.log`), `${lines.join('\n')}\n`);
    await withTimeout(context.close(), 15000, 'closing the page').catch(() => {});
  }
}

// --- the run -------------------------------------------------------------------------------

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const resultFile = path.join(outDir, 'spintest.json');
  let records = [];
  if (fs.existsSync(resultFile)) {
    const data = readJson(resultFile);
    if (!data || data.kind !== SPIN_KIND || !Array.isArray(data.records)) usage(`--out: ${resultFile} is not a spin test's result (move it)`);
    records = data.records;
  }

  const port = args.port ? Number(args.port) : await freePort();
  await startServer(port);
  browser = await BROWSERS[browserName]();
  const version = browser.version();
  let failed = 0;

  for (const slug of slugs) {
    const entry = readJson(path.join(catalogDir, `${slug}.json`));
    records = records.filter((record) => !(record.slug === slug && record.browser === browserName));
    const record = { slug, title: entry.title, platform: platformOf(entry), browser: browserName, browserVersion: version, bin, query, slow, seconds, date: new Date().toISOString(), rounds: [], error: null };
    try {
      const played = await play(entry, slug, port);
      record.rounds = played.measured;
      record.spinning = played.spinning;
      for (const state of states) {
        const rows = record.rounds.filter((round) => round.spin === state).map((round) => round.rates);
        record[state] = rows.length ? summary(rows) : null;
      }
    } catch (error) {
      record.error = firstLine(error);
      failed++;
      console.log(`${slug}: FAILED: ${record.error}`);
    }
    records.push(record);
    fs.writeFileSync(resultFile, `${JSON.stringify({ kind: SPIN_KIND, v: SPIN_VERSION, generated: new Date().toISOString(), records }, null, 1)}\n`);
  }

  fs.writeFileSync(path.join(outDir, 'summary.md'), `# Loops on the clock\n\nEvery round's value, then the median in bold.\n\n${table(records)}\n`);
  console.log(`\n${table(records.filter((record) => slugs.includes(record.slug) && record.browser === browserName))}\n`);
  console.log(`results: ${resultFile}`);
  return failed ? 1 : 0;
}

let status = 1;
try {
  status = await main();
} catch (error) {
  console.error(`spintest: ${firstLine(error)}`);
} finally {
  await cleanUp();
}
process.exit(status);
