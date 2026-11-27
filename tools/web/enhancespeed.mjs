// What an enhancement profile costs and gains in speed: one game, in one
// session, measured without the profile, with its hooks alone, and with the
// GPU layer drawing its 3D at 1x, 2x, ... (docs/enhancements.md, "Speed").
//
//   node tools/web/enhancespeed.mjs --game <slug> --out <dir> [options]
//
//   --game SLUG        a game whose catalogue entry names an enhancement
//                      profile; --games a,b for several
//   --out DIR          where the result is written. A result that is already
//                      there is added to: the game and browser measured
//                      replace their old record, the others stay
//   --browser NAME     chrome (default: the toolchain's Chrome on this
//                      machine's GPU), chrome-software (SwiftShader, as CI
//                      draws) or firefox
//   --modes a,b        what is compared, in this order (default
//                      none,hooks,1,2):
//                        none    no profile loaded: the game as it is
//                        hooks   the profile loaded, nothing drawn or skipped
//                        N       the layer at N times the game's size (1 to
//                                8), the game's own rasteriser skipped;
//                                N:sharp, N:smooth, N:scaler choose how the
//                                flat picture is enlarged (default: the
//                                emulator's)
//   --factor F         the slowdown the modes are compared under, several
//                      with commas (default 1,4; 1 is "as fast as here")
//   --seconds N        length of one stretch (default 10)
//   --rounds N         how often the whole list is gone through (default 2);
//                      a mode's numbers are the sums over its stretches, so
//                      a drift of the machine falls on every mode alike
//   --keys a,b         N-Gage keys pressed in turn, one a second, during the
//                      stretches (default: none)
//   --profile FILE     the profile (default: the one the entry names)
//   --port N, --bin DIR, --assets DIR, --verbose    as in speedtest.mjs
//
// One session, because a key script does not end in the same place twice:
// the game stays where it is and only the mode changes. Each stretch is the
// difference of two readings of the emulator's own counters (GET /v1/web/diag
// and GET /v1/enhance), a few seconds after the mode was set.
//
// What a row says (per mode and factor, summed over the rounds):
//   presents      screen updates a second, what the page's frame counter shows
//   frames        the game's 3D frames a second: hits of the profile's
//                 `begin` hook. A game may present more often than it draws a
//                 new 3D picture, so this is the game's speed. Without the
//                 profile (`none`) there is no hook to count: it is estimated
//                 from the presents and the frames a present of `hooks` had
//   instrPerFrame guest instructions per 3D frame, in thousands: what the
//                 game's own code costs, whatever the machine does
//   busy          share of the time the emulated processor did not wait
//   busyMs        its busy time per 3D frame
//   callMs        of that, the emulator's own work per 3D frame (system
//                 calls and the hooks)
//   hookHits      hook hits per 3D frame
//   graphicsMs    the graphics thread's time per present
//
// Written to --out: enhance-speed.json ({ kind: "n-ga.ge-enhance-speed",
// records }), summary.md, and per game and browser the emulator's screenshot
// and the page's canvas in every mode (<slug>-<browser>-<mode>-guest.png,
// -page.png), which must show the same scene.
//
// The numbers only count on a quiet machine; frame rates of two modes are
// compared inside one run only. Exit code: 0 when every game was measured.
import { chromium, firefox } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIREFOX_PREFS, PLATFORM_FILES, checkScript, gameQuery, platformOf, stepTiming } from './gamecheck.mjs';
import { KIND, difference, parseMode, row, sum, table } from './enhancespeedcheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OPTIONS = {
  game: 'value', games: 'value', out: 'value', browser: 'value', modes: 'value', factor: 'value', seconds: 'value', rounds: 'value',
  keys: 'value', profile: 'value', port: 'value', bin: 'value', assets: 'value', verbose: 'flag',
};

function usage(message) {
  console.error(`${message}\nusage: node tools/web/enhancespeed.mjs (--game SLUG | --games a,b) --out DIR [--browser chrome|chrome-software|firefox]`
    + ' [--modes none,hooks,1,2] [--factor 1,4] [--seconds 10] [--rounds 2] [--keys a,b] [--profile FILE] [--port N] [--bin DIR] [--assets DIR] [--verbose]');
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

// A mode: { name, profile, scale, flat }.
function modeOf(text) {
  const mode = parseMode(text);
  if (!mode) usage(`--modes: "${text}" is not none, hooks, or a scale from 1 to 8 (optionally N:sharp, N:smooth, N:scaler)`);
  return mode;
}
const modes = String(args.modes || 'none,hooks,1,2').split(',').filter(Boolean).map(modeOf);
if (!modes.length) usage('--modes names nothing');
const factors = String(args.factor || '1,4').split(',').map(Number);
if (!factors.length || factors.some((factor) => !(factor >= 1 && factor <= 64))) usage('--factor must be numbers from 1 to 64');
const seconds = Number(args.seconds || 10);
if (!(seconds >= 2 && seconds <= 120)) usage('--seconds must be from 2 to 120');
const rounds = Number(args.rounds || 2);
if (!(Number.isInteger(rounds) && rounds >= 1 && rounds <= 10)) usage('--rounds must be a whole number from 1 to 10');

const catalogDir = path.join(ROOT, 'catalog', 'games');
const KEYS = readJson(path.join(ROOT, 'catalog', 'schema.json')).$defs.key.enum;
const cycle = args.keys ? args.keys.split(',') : [];
if (cycle.some((key) => !KEYS.includes(key))) usage(`--keys: unknown key among "${args.keys}"`);
const slugs = String(args.game || args.games).split(',').filter(Boolean);
for (const slug of slugs) {
  if (!/^[a-z0-9-]+$/.test(slug)) usage(`not a game name: ${slug}`);
  if (!fs.existsSync(path.join(catalogDir, `${slug}.json`))) usage(`no catalogue entry for ${slug}`);
}

const MAIN = process.env.ARCADE_MAIN || ROOT;
const firstWith = (file, ...folders) => folders.find((folder) => fs.existsSync(path.join(folder, file))) || folders[0];
const binDir = path.resolve(args.bin || firstWith('eka2l1_web.wasm', path.join(ROOT, 'eka2l1', 'build', 'web', 'bin'), path.join(MAIN, 'eka2l1', 'build', 'web', 'bin')));
const assetsDir = path.resolve(args.assets || firstWith('NGAGE.ROM', path.join(ROOT, 'testdata'), path.join(MAIN, 'testdata')));
const outDir = path.resolve(args.out);
const resultFile = path.join(outDir, 'enhance-speed.json');

const SETTLE_MS = 3000;
const ANSWER_MS = 30000;
const START_MS = 90000;
const MAX_ATTEMPTS = 3;

// --- server and browser ------------------------------------------------------------------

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

async function startServer() {
  const port = args.port ? Number(args.port) : await freePort();
  const child = spawn('python3', ['-I', path.join(ROOT, 'tools', 'web', 'devserver.py'), '--bin', binDir, '--assets', assetsDir, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let exited = false;
  child.stdout.on('data', (chunk) => { output = (output + chunk).slice(-2000); });
  child.stderr.on('data', (chunk) => { output = (output + chunk).slice(-2000); });
  child.on('error', (error) => { exited = true; output += String(error.message); });
  child.on('exit', () => { exited = true; });
  server = child;
  const until = Date.now() + 30000;
  while (Date.now() < until && !exited && !/^serving /m.test(output)) await sleep(50);
  if (!exited && /^serving /m.test(output)) return port;
  child.kill('SIGKILL');
  server = null;
  throw new Error(`the dev server did not start on port ${port}: ${output.trim().split('\n').pop() || 'it said nothing'}`);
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
  chrome: () => chromium.launch({ ...LAUNCH, executablePath: toolchainChrome(), args: ['--use-gl=angle', '--use-angle=gl-egl', '--enable-gpu', '--ignore-gpu-blocklist'] }),
  'chrome-software': () => chromium.launch({ ...LAUNCH, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }),
  firefox: () => firefox.launch({ ...LAUNCH, firefoxUserPrefs: FIREFOX_PREFS }),
};

function withTimeout(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// --- one game -------------------------------------------------------------------------

class Ended extends Error {}

async function attempt(entry, slug, port, profileText) {
  const context = await withTimeout(browser.newContext({ viewport: { width: 1280, height: 800 } }), 60000, 'a new browser context');
  const page = await context.newPage();
  const lines = [];
  const note = (line) => {
    if (args.verbose) console.log(`  ${line.slice(0, 300)}`);
    lines.push(line.length > 400 ? `${line.slice(0, 400)}…` : line);
    if (lines.length > 400) lines.shift();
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
    return { status: res.status, ok: res.ok, json: res.ok && res.status !== 204 ? res.json() : null, text: res.ok ? null : res.text() };
  }, [method, target, body], `${method} ${target}`);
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

    phase = 'starting the game';
    const startTimeout = entry.test && entry.test.timeoutMs > 0 ? entry.test.timeoutMs : START_MS;
    const opened = Date.now();
    for (;;) {
      const state = await ask(() => {
        const p = window.eka2l1Page || null;
        const status = document.getElementById('status');
        return {
          status: status ? status.textContent : '',
          error: Boolean(status && status.classList.contains('error')),
          app: p && p.app ? p.app.name : null,
          frames: p && p.emu && p.emu.module ? p.emu.frames() : -1,
        };
      }).catch(() => ({}));
      if (state.error) throw new Error(`the page reported: ${state.status}`);
      if (state.app && state.frames > 0) break;
      if (Date.now() - opened > startTimeout) throw new Error(`the game did not start within ${Math.round(startTimeout / 1000)} s (status: "${state.status || ''}")`);
      await pause(100);
    }

    (async () => {
      let misses = 0;
      while (watching) {
        try {
          const session = await request('GET', '/v1/session');
          misses = 0;
          const state = session.json && session.json.state;
          if (state && !['running', 'launching'].includes(state)) { failNow(new Ended(`the game ${state === 'crashed' ? 'crashed' : `ended (${state})`} while ${phase}`)); return; }
        } catch (error) {
          if (++misses >= 5) { failNow(error); return; }
        }
        await sleep(1000);
      }
    })();

    const renderer = await ask(() => {
      const support = window.eka2l1Page.support;
      return support && support.webgl ? support.webgl.renderer : null;
    }).catch(() => null);

    const codes = await ask(async () => (await import('./eka2l1-client.js')).KEYS, null, 'key table');
    const press = async (key, hold) => {
      await ask(([code]) => window.eka2l1.key(code, true), [codes[key]], 'key down');
      await pause(hold);
      await ask(([code]) => window.eka2l1.key(code, false), [codes[key]], 'key up');
    };

    const script = entry.test ? entry.test.script : null;
    for (const [index, raw] of (script || []).entries()) {
      const step = stepTiming(raw);
      phase = `replaying script step ${index + 1} of ${script.length}`;
      for (let i = 0; i < step.repeat; i++) {
        if (step.key) await press(step.key, step.hold);
        await pause(step.wait);
      }
    }
    if (!script) await pause(15000);

    phase = 'switching sound on';
    await page.mouse.click(640, 300).catch(() => {});

    let pressing = cycle.length > 0;
    const presser = (async () => {
      for (let i = 0; pressing; i++) {
        await press(cycle[i % cycle.length], 300);
        await pause(700);
      }
    })().catch(() => {});

    // --- the modes ---
    let loaded = false;
    const setMode = async (mode) => {
      phase = `setting the mode ${mode.name}`;
      if (mode.profile && !loaded) {
        const res = await request('PUT', '/v1/enhance/profile', profileText);
        if (!res.ok) throw new Error(`the enhancement profile was refused (${res.status}): ${res.text}`);
        loaded = true;
      }
      if (loaded) {
        // The layer keeps how it enlarges the flat picture from one request
        // to the next, so a mode that names none says the default.
        const body = { scale: mode.scale, replace: mode.scale > 0, flat: mode.flat || 'scaler' };
        const res = await request('PATCH', '/v1/enhance', JSON.stringify(body));
        if (!res.ok) throw new Error(`PATCH /v1/enhance ${JSON.stringify(body)} was refused (${res.status}): ${res.text}`);
      }
      if (!mode.profile && loaded) {
        const res = await request('DELETE', '/v1/enhance/profile');
        if (!res.ok) throw new Error(`the enhancement profile could not be taken out (${res.status}): ${res.text}`);
        loaded = false;
      }
    };
    const setFactor = async (factor) => {
      const res = await request('PATCH', '/v1/web/slow', JSON.stringify({ factor }));
      if (!res.ok) {
        if (factor === 1) return;
        throw new Error(`this player has no slowdown switch (PATCH /v1/web/slow: HTTP ${res.status}); measure with --factor 1`);
      }
    };
    const reading = async (mode) => {
      const diag = await request('GET', '/v1/web/diag');
      if (!diag.ok || !diag.json.speed || !diag.json.graphics) throw new Error('this player has no diagnostics (GET /v1/web/diag): nothing can be measured');
      let begin = null;
      let hits = null;
      let status = null;
      if (mode.profile) {
        status = (await request('GET', '/v1/enhance')).json;
        if (!status || !status.active) throw new Error('the enhancement profile matches no code of this game: no hook was placed');
        const placed = status.hooks.filter((hook) => (hook.addresses || []).length);
        begin = placed.filter((hook) => hook.do === 'begin').reduce((total, hook) => total + hook.hits, 0);
        hits = placed.reduce((total, hook) => total + hook.hits, 0);
      }
      return { speed: diag.json.speed, graphics: diag.json.graphics, begin, hits, status };
    };

    const stretches = new Map(); // "mode|factor" → [difference]
    const shots = [];
    const state = {};
    for (let turn = 0; turn < rounds; turn++) {
      for (const factor of factors) {
        for (const mode of modes) {
          await setFactor(1);
          await setMode(mode);
          await setFactor(factor);
          phase = `measuring ${mode.name} at ${factor}x`;
          await pause(SETTLE_MS);
          const first = await reading(mode);
          await pause(seconds * 1000);
          const second = await reading(mode);
          const key = `${mode.name}|${factor}`;
          if (!stretches.has(key)) stretches.set(key, []);
          stretches.get(key).push(difference(first, second));
          if (second.status) {
            // The row must be what its name says: the layer at that size,
            // drawing, the game's own drawing skipped.
            const said = second.status;
            if (said.layerFailed) throw new Error(`in the mode ${mode.name} the emulator could not draw the 3D itself (layerFailed)`);
            if (said.scale !== mode.scale || Boolean(said.replace) !== (mode.scale > 0)) {
              throw new Error(`the emulator did not take the mode ${mode.name}: it says scale ${said.scale}, replace ${said.replace} (a build without the GPU layer?)`);
            }
            state[mode.name] = {
              scale: second.status.scale, replace: second.status.replace, layerFailed: Boolean(second.status.layerFailed),
              faults: second.status.hooks.reduce((total, hook) => total + (hook.faults || 0), 0),
            };
          }
          if (turn === 0 && factor === factors[0]) {
            // The same scene in every mode: what the emulator says the screen
            // holds, and what the page shows.
            const guest = await guestShot();
            const shown = await withTimeout(page.locator('#canvas').screenshot({ timeout: 15000 }), 20000, 'the page screenshot').catch(() => null);
            for (const [kind, png] of [['guest', guest], ['page', shown]]) {
              if (!png) continue;
              const file = `${slug}-${browserName}-${mode.name}-${kind}.png`;
              fs.writeFileSync(path.join(outDir, file), png);
              shots.push(file);
            }
          }
          const made = row(stretches.get(key).slice(-1));
          console.log(`  ${slug} ${browserName} ${mode.name} at ${factor}x: ${made.frames === null ? '–' : made.frames} 3D frames/s, ${made.presents} presents/s, `
            + `${made.instrPerFrame === null ? '–' : made.instrPerFrame}k instructions a frame, busy ${made.busy}, graphics ${made.graphicsMs} ms`);
        }
      }
    }
    await setFactor(1).catch(() => {});
    pressing = false;
    await presser;

    const rows = [];
    for (const factor of factors) {
      const counted = stretches.get(`hooks|${factor}`) || modes.filter((mode) => mode.profile).map((mode) => stretches.get(`${mode.name}|${factor}`))[0];
      const frames = counted ? sum(counted, (s) => s.begin) : 0;
      const presents = counted ? sum(counted, (s) => s.presents) : 0;
      const perPresent = frames > 0 && presents > 0 ? frames / presents : null;
      for (const mode of modes) rows.push({ mode: mode.name, factor, ...row(stretches.get(`${mode.name}|${factor}`), perPresent) });
    }
    return { renderer, rows, state, shots };
  } finally {
    watching = false;
    fs.writeFileSync(path.join(outDir, `${slug}-${browserName}.log`), `${lines.join('\n')}\n`);
    await Promise.race([context.close().catch(() => {}), sleep(10000)]);
  }
}

async function measure(slug, port) {
  const record = {
    slug, title: null, engine: null, browser: browserName, browserVersion: browser.version(), renderer: null, date: new Date().toISOString(),
    seconds, rounds, keys: cycle, rows: [], state: {}, shots: [], attempts: 0, load: null, error: null,
  };
  try {
    const entry = readJson(path.join(catalogDir, `${slug}.json`));
    record.title = entry.title;
    record.engine = entry.enhance ? entry.enhance.engine : null;
    const profileFile = args.profile ? path.resolve(args.profile) : (record.engine ? path.join(ROOT, 'catalog', 'enhance', `${record.engine}.json`) : null);
    if (!profileFile) throw new Error(`the catalogue entry of ${slug} names no enhancement profile (pass --profile FILE)`);
    const profileText = fs.readFileSync(profileFile, 'utf8');
    if (entry.test) checkScript(entry.test.script, KEYS);
    for (const file of [path.join(binDir, 'eka2l1_web.wasm'), ...Object.values(PLATFORM_FILES[platformOf(entry)]).map((firmware) => path.join(assetsDir, ...firmware.split('/'))),
      path.join(assetsDir, 'games', `${slug}.zip`)]) {
      if (!fs.existsSync(file)) throw new Error(`missing ${file} (pass --bin or --assets)`);
    }
    const tries = Math.min(MAX_ATTEMPTS, (entry.test && entry.test.attempts) || 1);
    for (;;) {
      record.attempts++;
      try {
        Object.assign(record, await attempt(entry, slug, port, profileText));
        break;
      } catch (error) {
        if (!(error instanceof Ended) || record.attempts >= tries) throw error;
        console.log(`  ${slug}: attempt ${record.attempts} of ${tries} ended (${firstLine(error)}), starting again`);
      }
    }
  } catch (error) {
    record.error = firstLine(error);
  }
  record.load = Number(os.loadavg()[0].toFixed(1));
  console.log(record.error ? `NOT MEASURED  ${slug}  ${browserName}  ${record.error}` : `MEASURED  ${slug}  ${browserName}\n${table(record)}`);
  return record;
}

// What a result file that is already there holds. Read before anything is
// measured: a file that cannot be added to should not cost a run.
function recordsBefore() {
  if (!fs.existsSync(resultFile)) return [];
  let old = null;
  try {
    old = readJson(resultFile);
  } catch { /* said below */ }
  if (!old || old.kind !== KIND || !Array.isArray(old.records)) usage(`--out: ${resultFile} is in the way and is not a result of this tool: move it`);
  return old.records;
}
const before = recordsBefore();

function write(records) {
  const fresh = new Set(records.map((record) => `${record.slug}|${record.browser}`));
  const all = [...before.filter((record) => !fresh.has(`${record.slug}|${record.browser}`)), ...records]
    .sort((p, q) => p.slug.localeCompare(q.slug) || p.browser.localeCompare(q.browser));
  const cpus = os.cpus();
  fs.writeFileSync(resultFile, `${JSON.stringify({ kind: KIND, v: 1, generated: new Date().toISOString(),
    machine: { cpu: cpus.length ? cpus[0].model : null, threads: os.availableParallelism(), of: cpus.length }, records: all }, null, 2)}\n`);
  const parts = all.map((record) => `## ${record.title || record.slug} (${record.engine || 'no profile'}), ${record.browser}\n\n`
    + (record.error ? `Not measured: ${record.error}\n` : `${record.renderer || 'unknown renderer'}; ${record.rounds} × ${record.seconds} s a row; load ${record.load}.\n\n${table(record)}\n`));
  fs.writeFileSync(path.join(outDir, 'summary.md'), `# Enhancement profiles: speed\n\nWhat the columns mean: the header of \`tools/web/enhancespeed.mjs\`.\n\n${parts.join('\n')}`);
}

let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  if (browser) await Promise.race([browser.close().catch(() => {}), sleep(5000)]);
  if (server) server.kill('SIGKILL');
  process.exit(code);
}

async function main() {
  process.on('exit', () => { if (server) server.kill('SIGKILL'); });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(1));
  fs.mkdirSync(outDir, { recursive: true });
  const records = [];
  try {
    const port = await startServer();
    browser = await withTimeout(BROWSERS[browserName](), 60000, 'browser launch');
    for (const slug of slugs) {
      if (!browser.isConnected()) browser = await withTimeout(BROWSERS[browserName](), 60000, 'browser launch');
      records.push(await measure(slug, port));
      write(records);
    }
  } catch (error) {
    console.error(`enhancespeed: ${firstLine(error)}`);
    await stop(1);
  }
  console.log(`\n${path.join(outDir, 'summary.md')}`);
  await stop(records.some((record) => record.error) ? 1 : 0);
}

await main();
