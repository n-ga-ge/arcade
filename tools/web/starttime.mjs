// The start-time test: how long after its page opens is a game there, and
// what did the emulator work for it? One build, or two measured alternately.
// docs/testing.md ("The start-time test") has what the numbers mean.
//
//   node tools/web/starttime.mjs --game <slug> --out <dir> [options]
//
//   --game SLUG        the game; --games a,b for several, one after the other
//   --out DIR          where the results are written (see below); a result
//                      that is already there is added to
//   --runs N           starts of each build (default 5)
//   --browser NAME     chrome (default): the toolchain's Chrome on this
//                      machine's GPU; firefox: Playwright's Firefox;
//                      chrome-software: Playwright's Chromium on SwiftShader
//   --bin DIR          the web build (default: eka2l1/build/web/bin of this
//                      checkout, else of $ARCADE_MAIN)
//   --against DIR      a second build: the two are started in turn, the
//                      second one first in every other pair, so that neither
//                      always runs on the warmer machine
//   --shell DIR, --against-shell DIR
//                      page sources laid over a build's own (a change to the
//                      page tried without a build)
//   --query Q, --against-query Q
//                      page parameters added for a build, as jit=0 or
//                      jitset=threshold:20. With --against-query and no
//                      --against the same build is started both ways
//   --label A,B        what the two are called in the tables (default: a,b)
//   --seconds N        how long a start is watched after the page opened
//                      (default 25), and at least fifteen seconds from the
//                      game's first frame; a run ends two seconds after the
//                      game has settled, if that is sooner
//   --full             watch every start for all of --seconds, also when the
//                      game has settled before (to count how often a game
//                      quits by itself in its first seconds)
//   --script           replay the entry's key script (test.script) once the
//                      game runs, and watch until it is through and the game
//                      has settled again (a minute more at most): for the
//                      stretches in which a game loads (the first that
//                      begins with the script's last key is "load after last
//                      key")
//   --visit again      start each build once without measuring and then
//                      measure in the same browser profile: the downloads
//                      come from the page's own store and the saves are
//                      there, as for a visitor who comes back (every start
//                      ends with the saves written, which a start shorter
//                      than the ten seconds between two writes would not
//                      have had). The default,
//                      `first`, is a fresh profile every time
//   --port N           the first of the two ports for the dev servers this
//                      tool starts (default: free ones)
//   --assets DIR       folder with the firmware and games/<slug>.zip
//   --verbose          print the page console while it runs
//
// What a run measures (milliseconds since the page was opened, on the page's
// own clock; startcheck.mjs has the rules):
//   steps         the steps of the diagnostics' start-up section, as the page
//                 itself timed them (the emulator, the installs, the first frame)
//   install       the game was installed (the page's mark)
//   launched      the page's launch call came back (for an N-Gage 2.0 game:
//                 the N-Gage application is up and the game's process started)
//   first frame   the first frame after the game was installed
//   settled       the first moment from which the thread that runs the guest
//                 worked under half of the next second: the game waits for
//                 the clock or the player. Not reached by a game the device
//                 holds back even in its menu
//   busy at ...   what that thread worked until then, which is the start's
//                 cost whatever else the machine was doing
//   compiling by then   of that, the recompiler's own time (at the moment
//                 the game settled, else at its launch)
//   stretches     where that thread ran flat out for 1.5 s and more: from,
//                 to, the instructions run and the share that was compiled
//
// Written to --out:
//   starttime.json   { kind: "n-ga.ge-starttime", v, generated, machine, records }
//   summary.md       the tables of all records in it
//   runs/<slug>-<browser>-<label>-<n>.json   the readings of one run
//   <slug>-<browser>-<label>.log             the page console of the last run
//
// Exit code: 0 when every run was measured, 1 when one was not, 2 when the
// command line is wrong. Run it alone, under no other load: these are times.
import { chromium, firefox } from 'playwright';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIREFOX_PREFS, PLATFORM_FILES, checkScript, platformOf, stepTiming } from './gamecheck.mjs';
import { START_KIND, START_VERSION, reading, stepsTable, summarize, table } from './startcheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OPTIONS = {
  game: 'value', games: 'value', out: 'value', runs: 'value', browser: 'value', bin: 'value', against: 'value', shell: 'value',
  'against-shell': 'value', query: 'value', 'against-query': 'value', label: 'value', seconds: 'value', script: 'flag', full: 'flag', visit: 'value',
  port: 'value', assets: 'value', verbose: 'flag',
};

function usage(message) {
  console.error(`${message}\nusage: node tools/web/starttime.mjs (--game SLUG | --games a,b) --out DIR [--runs 5] [--browser chrome|firefox|chrome-software]`
    + ' [--bin DIR] [--against DIR] [--shell DIR] [--against-shell DIR] [--query Q] [--against-query Q] [--label a,b] [--seconds 25] [--full] [--script]'
    + ' [--visit first|again] [--port N] [--assets DIR] [--verbose]');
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
const runs = args.runs === undefined ? 5 : Number(args.runs);
if (!Number.isInteger(runs) || runs < 1 || runs > 50) usage('--runs must be a whole number from 1 to 50');
const seconds = args.seconds === undefined ? 25 : Number(args.seconds);
if (!(seconds >= 5 && seconds <= 600)) usage('--seconds must be from 5 to 600');
const visit = args.visit || 'first';
if (!['first', 'again'].includes(visit)) usage('--visit is first or again');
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
const defaultBin = firstWith('eka2l1_web.wasm', path.join(ROOT, 'eka2l1', 'build', 'web', 'bin'), path.join(MAIN, 'eka2l1', 'build', 'web', 'bin'));
const assetsDir = path.resolve(args.assets || firstWith('NGAGE.ROM', path.join(ROOT, 'testdata'), path.join(MAIN, 'testdata')));
const outDir = path.resolve(args.out);

// The one or two things measured. A second side exists when anything was
// said about it: another build, other page sources, other page parameters.
const two = Boolean(args.against || args['against-shell'] || args['against-query'] !== undefined);
const labels = String(args.label || 'a,b').split(',');
if (labels.length !== 2 || labels.some((label) => !/^[A-Za-z0-9._-]+$/.test(label)) || labels[0] === labels[1]) usage('--label takes two different names, as old,new');
const cleanQuery = (text) => String(text || '').replace(/^[?&]+/, '');
const sides = [{
  side: 'a', label: labels[0], bin: path.resolve(args.bin || defaultBin), shell: args.shell ? path.resolve(args.shell) : null, query: cleanQuery(args.query),
}];
if (two) {
  sides.push({
    side: 'b',
    label: labels[1],
    bin: path.resolve(args.against || args.bin || defaultBin),
    shell: args['against-shell'] ? path.resolve(args['against-shell']) : (args.against ? null : sides[0].shell),
    query: args['against-query'] !== undefined ? cleanQuery(args['against-query']) : sides[0].query,
  });
}
for (const side of sides) {
  if (!fs.existsSync(path.join(side.bin, 'eka2l1_web.wasm'))) usage(`no web build in ${side.bin}`);
  if (side.shell && !fs.existsSync(path.join(side.shell, 'app.js'))) usage(`no page sources in ${side.shell}`);
  side.wasm = createHash('sha256').update(fs.readFileSync(path.join(side.bin, 'eka2l1_web.wasm'))).digest('hex').slice(0, 16);
}

const SAMPLE_MS = 50;
const DIAG_MS = 100;
const ANSWER_MS = 30000;
const SETTLED_EXTRA_MS = 2000;
const WATCHED_LEAST_MS = 15000;
const AFTER_SCRIPT_MS = 60000;
const CONSOLE_KEPT = 400;

// --- servers and browser -----------------------------------------------------------------

const servers = [];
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

// Starts tools/web/devserver.py for one side and resolves to its port.
async function startServer(side, wanted) {
  for (let attempt = 1; ; attempt++) {
    const port = wanted || await freePort();
    const command = ['-I', path.join(ROOT, 'tools', 'web', 'devserver.py'), '--bin', side.bin, '--assets', assetsDir];
    if (side.shell) command.push('--shell', side.shell);
    const child = spawn('python3', [...command, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let exited = false;
    child.stdout.on('data', (chunk) => { output = (output + chunk).slice(-2000); });
    child.stderr.on('data', (chunk) => { output = (output + chunk).slice(-2000); });
    child.on('error', (error) => { exited = true; output += String(error.message); });
    child.on('exit', () => { exited = true; });
    servers.push(child);
    const until = Date.now() + 30000;
    while (Date.now() < until && !exited && !/^serving /m.test(output)) await sleep(50);
    if (!exited && /^serving /m.test(output)) return port;
    child.kill('SIGKILL');
    servers.pop();
    const reason = output.trim().split('\n').pop() || 'it said nothing';
    if (wanted || attempt >= 3) throw new Error(`the dev server did not start on port ${port}: ${reason}`);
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
  chrome: () => chromium.launch({ ...LAUNCH, executablePath: toolchainChrome(), args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=gl-egl', '--enable-gpu', '--ignore-gpu-blocklist'] }),
  'chrome-software': () => chromium.launch({ ...LAUNCH, args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }),
  // Firefox keeps the large files a page holds in its temporary folder and
  // leaves them when it is killed (gametest.mjs): it gets one of its own.
  firefox: () => {
    browserTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'starttime-firefox-'));
    return firefox.launch({ ...LAUNCH, firefoxUserPrefs: FIREFOX_PREFS, env: { ...process.env, TMPDIR: browserTemp } });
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
  for (const child of servers.splice(0)) child.kill('SIGKILL');
  if (browser) await withTimeout(browser.close(), 10000, 'closing the browser').catch(() => {});
  browser = null;
  if (browserTemp) fs.rmSync(browserTemp, { recursive: true, force: true });
  browserTemp = null;
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => { cleanUp().finally(() => process.exit(130)); });
}

// --- one start ---------------------------------------------------------------------------

// The page's address for a game: the files of its platform and the game, and
// nothing that a visitor's address does not have (the per-game test adds
// persist=0; here the saves are kept, as they are for a visitor).
function address(entry, slug, side) {
  const files = PLATFORM_FILES[platformOf(entry)];
  const query = Object.entries(files).map(([name, file]) => `${name}=/local/${file}`);
  return `http://127.0.0.1:${side.port}/?${[...query, `game=/local/games/${slug}.zip`, ...(side.query ? [side.query] : [])].join('&')}`;
}

// Runs in the page before any of its scripts: keeps the page's state every
// SAMPLE_MS and every answer to GET /v1/web/diag, asked DIAG_MS after the
// one before came (the emulator answers requests one at a time, so a reading
// asked for during an install comes when the install is done).
function watcher([sampleMs, diagMs]) {
  const kept = { states: [], diags: [], errors: [] };
  window.__starttime = kept;
  let asking = false;
  let asked = 0;
  setInterval(() => {
    const page = window.eka2l1Page || null;
    const up = Boolean(page && page.emu && page.emu.module);
    const now = performance.now();
    let frames = -1;
    try {
      frames = up ? page.emu.frames() : -1;
    } catch (error) {
      frames = -1;
    }
    kept.states.push({ at: now, frames, app: Boolean(page && page.app), ended: Boolean(page && page.launched && page.ended && !page.ended.stopped) });
    if (!up || asking || now - asked < diagMs) return;
    asking = true;
    page.emu.request('GET', '/v1/web/diag').then((response) => {
      if (response && response.ok) kept.diags.push({ at: performance.now(), diag: response.json() });
    }).catch((error) => {
      kept.errors.push(String(error && error.message ? error.message : error));
    }).finally(() => {
      asking = false;
      asked = performance.now();
    });
  }, sampleMs);
}

// One start of `slug` on `side`. Resolves to the record's measured part.
async function start(entry, slug, side, context, logFile) {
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
  page.on('console', (message) => note(`[${message.type()}] ${message.text()}`));
  page.on('pageerror', (error) => { note(`[pageerror] ${error.message}`); failNow(new Error(`uncaught error in the page: ${firstLine(error)}`)); });
  page.on('crash', () => failNow(new Error('the page\'s process died')));
  const ask = (fn, arg, what = 'the page') => guard(withTimeout(page.evaluate(fn, arg), ANSWER_MS, what));

  const script = args.script && entry.test && Array.isArray(entry.test.script) ? entry.test.script : null;
  if (args.script && !script) throw new Error(`${slug} has no key script`);
  if (script) checkScript(script, KEYS);

  try {
    await page.addInitScript(watcher, [SAMPLE_MS, DIAG_MS]);
    const response = await guard(page.goto(address(entry, slug, side), { timeout: 60000 }));
    if (!response || !response.ok()) throw new Error(`the player page did not load (HTTP ${response ? response.status() : 'no response'})`);

    const probe = () => ask(() => {
      const kept = window.__starttime;
      const status = document.getElementById('status');
      const last = kept.states[kept.states.length - 1] || { at: performance.now(), frames: -1, app: false, ended: false };
      // The same rule as startcheck.mjs settledAt(), on the page's side, to
      // end a run early: under half of the last second worked.
      let settled = false;
      const diags = kept.diags;
      if (last.app && diags.length > 2) {
        const b = diags[diags.length - 1];
        let i = diags.length - 2;
        while (i > 0 && b.at - diags[i].at < 1000) i--;
        const a = diags[i];
        const wall = b.diag.speed.clockUs - a.diag.speed.clockUs;
        const idle = (b.diag.speed.idleUs - a.diag.speed.idleUs) + (b.diag.speed.pausedUs - a.diag.speed.pausedUs);
        const launched = performance.getEntriesByName('eka2l1:launched').pop();
        settled = Boolean(launched) && a.at >= launched.startTime && b.at - a.at >= 1000 && wall > 0 && (wall - idle) / wall < 0.5;
      }
      return {
        now: performance.now(), app: last.app, frames: last.frames, ended: last.ended, settled,
        status: status ? status.textContent : '', error: Boolean(status && status.classList.contains('error')),
      };
    });

    // Until the game runs and has drawn.
    let limit = seconds * 1000;
    let state = await probe();
    while (!(state.app && state.frames > 0)) {
      if (state.error) throw new Error(`the page reported: ${state.status}`);
      if (state.now > Math.max(limit, 90000)) throw new Error(`the game did not start within ${Math.round(state.now / 1000)} s (status: "${state.status}")`);
      await guard(sleep(100));
      state = await probe();
    }
    // A start that took most of the time allowed is watched on for a while.
    limit = Math.max(limit, state.now + WATCHED_LEAST_MS);

    const keys = [];
    if (script) {
      const codes = await ask(async () => (await import('./eka2l1-client.js')).KEYS, null, 'key table');
      const send = (key, down) => ask(([code, pressed]) => { window.eka2l1.key(code, pressed); return performance.now(); }, [codes[key], down], 'a key');
      for (const raw of script) {
        const step = stepTiming(raw);
        for (let i = 0; i < step.repeat; i++) {
          if (step.key) {
            keys.push({ key: step.key, at: await send(step.key, true) });
            await guard(sleep(step.hold));
            await send(step.key, false);
          }
          await guard(sleep(step.wait));
        }
      }
      state = await probe();
      if (state.ended) throw new Error('the game ended by itself during its key script');
      // What the last key set off may still be under way (a level that
      // loads): until the thread has settled, so that the stretch is whole.
      const until = state.now + AFTER_SCRIPT_MS;
      while (!state.settled && state.now < until) {
        if (state.error) throw new Error(`the page reported: ${state.status}`);
        if (state.ended) throw new Error('the game ended by itself after its key script');
        await guard(sleep(200));
        state = await probe();
      }
    } else {
      // Until the game has settled, and a little longer, or the time is up.
      let settledAt = null;
      while (state.now < limit) {
        if (state.error) throw new Error(`the page reported: ${state.status}`);
        if (state.ended) throw new Error('the game ended by itself');
        if (state.settled && settledAt === null) settledAt = state.now;
        if (!args.full && settledAt !== null && state.now - settledAt >= SETTLED_EXTRA_MS) break;
        await guard(sleep(200));
        state = await probe();
      }
    }

    const kept = await ask(async () => {
      const marks = {};
      for (const mark of performance.getEntriesByType('mark')) {
        if (mark.name.startsWith('eka2l1:')) marks[mark.name.slice(7)] = mark.startTime;
      }
      let startup = null;
      try {
        const report = await window.eka2l1Page.diag.report();
        startup = report && report.sections && report.sections.startup ? report.sections.startup.data : null;
      } catch (error) {
        startup = null;
      }
      const support = window.eka2l1Page.support;
      return { ...window.__starttime, marks, startup, renderer: support && support.webgl ? support.webgl.renderer : null };
    }, null, 'the readings');
    const readings = kept.diags.map((item) => reading(item.at, item.diag));
    // A visitor who comes back has played, and the emulator has written the
    // phone's memory to the browser's store meanwhile (every ten seconds). A
    // start that is over sooner would leave the store empty, and the next
    // start would bring nothing back from it, as on a first visit: so the
    // store is written here, after everything was read.
    if (visit === 'again') {
      const stored = await ask(() => window.eka2l1.save(), null, 'writing the saves');
      if (!stored) throw new Error('the saves were not written (is the page keeping any?)');
    }
    return { ...summarize({ marks: kept.marks, states: kept.states, startup: kept.startup, readings, keys }), renderer: kept.renderer, raw: { marks: kept.marks, readings, keys } };
  } finally {
    fs.writeFileSync(logFile, `${lines.join('\n')}\n`);
    await withTimeout(page.close(), 10000, 'closing the page').catch(() => {});
  }
}

// --- the run -----------------------------------------------------------------------------

const resultFile = path.join(outDir, 'starttime.json');
function recordsOf(file) {
  const data = readJson(file);
  if (!data || data.kind !== START_KIND || !Array.isArray(data.records)) throw new Error(`${file} is not a start-time result`);
  return data.records;
}

async function main() {
  fs.mkdirSync(path.join(outDir, 'runs'), { recursive: true });
  let records = [];
  if (fs.existsSync(resultFile)) {
    try {
      records = recordsOf(resultFile);
    } catch (error) {
      usage(`--out: ${firstLine(error)} (move it)`);
    }
  }

  for (const [index, side] of sides.entries()) {
    side.port = await startServer(side, args.port ? Number(args.port) + index : 0);
  }
  browser = await BROWSERS[browserName]();
  const version = browser.version();
  let failed = 0;

  for (const slug of slugs) {
    const entry = readJson(path.join(catalogDir, `${slug}.json`));
    // What this run replaces: the same game, browser and labels.
    records = records.filter((record) => !(record.slug === slug && record.browser === browserName && sides.some((side) => side.label === record.label)));

    const contexts = new Map();
    const contextOf = async (side) => {
      if (visit === 'first') return browser.newContext({ viewport: { width: 1280, height: 800 } });
      if (!contexts.has(side.side)) {
        // A visit that is not measured fills the page's stores. Only a
        // profile whose first visit went through is measured in.
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        console.log(`${slug} ${side.label}: a first visit, not measured`);
        try {
          await start(entry, slug, side, context, path.join(outDir, `${slug}-${browserName}-${side.label}.log`));
        } catch (error) {
          await withTimeout(context.close(), 15000, 'closing the profile').catch(() => {});
          throw new Error(`the first visit failed: ${firstLine(error)}`);
        }
        contexts.set(side.side, context);
      }
      return contexts.get(side.side);
    };

    for (let n = 1; n <= runs; n++) {
      // In turn, and the other one first every second time.
      const order = n % 2 ? sides : [...sides].reverse();
      for (const side of order) {
        const record = {
          slug, title: entry.title, platform: platformOf(entry), browser: browserName, browserVersion: version, side: side.side, label: side.label, n,
          wasm: side.wasm, query: side.query, shell: Boolean(side.shell), visit, script: Boolean(args.script), date: new Date().toISOString(), load: os.loadavg()[0],
        };
        const began = Date.now();
        try {
          const context = await contextOf(side);
          try {
            const { raw, ...measured } = await start(entry, slug, side, context, path.join(outDir, `${slug}-${browserName}-${side.label}.log`));
            Object.assign(record, measured, { error: null });
            fs.writeFileSync(path.join(outDir, 'runs', `${slug}-${browserName}-${side.label}-${n}.json`), JSON.stringify({ ...record, ...raw }));
          } finally {
            if (visit === 'first') await withTimeout(context.close(), 15000, 'closing the profile').catch(() => {});
          }
        } catch (error) {
          record.error = firstLine(error);
          failed++;
        }
        record.seconds = Math.round((Date.now() - began) / 1000);
        records.push(record);
        const shown = record.error ? `FAILED: ${record.error}`
          : `launched ${record.launchedMs} ms, first frame ${record.firstFrameMs}, settled ${record.settledMs ?? '–'}, busy at launch ${record.atLaunch ? record.atLaunch.busyMs : '–'}`
            + `${record.atSettled ? `, at settled ${record.atSettled.busyMs}` : ''}${record.afterLastKey ? `, load after last key ${record.afterLastKey.ms}` : ''}`;
        console.log(`${slug} ${side.label} ${n}/${runs}: ${shown}`);
        fs.writeFileSync(resultFile, `${JSON.stringify({ kind: START_KIND, v: START_VERSION, generated: new Date().toISOString(), machine: { cpus: os.cpus().length, model: os.cpus()[0] ? os.cpus()[0].model : null }, records }, null, 1)}\n`);
      }
    }
    for (const context of contexts.values()) await withTimeout(context.close(), 15000, 'closing the profile').catch(() => {});
  }

  const summary = `# Start times\n\nMilliseconds since the page was opened; every run, then the median in bold.\n\n${table(records)}\n\n`
    + `The page's own steps (the diagnostics' start-up section):\n\n${stepsTable(records)}\n`;
  fs.writeFileSync(path.join(outDir, 'summary.md'), summary);
  console.log(`\n${table(records.filter((record) => slugs.includes(record.slug) && record.browser === browserName))}\n`);
  console.log(`results: ${resultFile}`);
  return failed ? 1 : 0;
}

main().then(async (code) => {
  await cleanUp();
  process.exit(code);
}).catch(async (error) => {
  console.error(`starttime: ${firstLine(error)}`);
  await cleanUp();
  process.exit(1);
});
