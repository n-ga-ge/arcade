// What each display setting of the player costs: one game, in one session,
// under one condition (a slow device, software rendering, a phone's layout),
// measured with every setting in turn (docs/diagnostics.md, "What the page
// costs on a slow device").
//
//   node tools/web/displaycost.mjs --game <slug> --out <dir> [options]
//
//   --game SLUG        catalog/games/<SLUG>.json and <assets>/games/<SLUG>.zip
//   --out DIR          where the result is written (cost.json, summary.md and
//                      the page's picture with each setting)
//   --settings a,b     what is measured, in this order. A setting is
//                      `default` or one or more of filter=ID, resolution=ID,
//                      fill=ID, 3d=ID (the ids of the Display dialog's
//                      choices) joined by "+": "filter=fsr_sharp+resolution=2".
//                      What a setting does not name is the page's default,
//                      which on a device the page finds slow is what the
//                      page chose for it. `all` is the default, every
//                      filter, every resolution, both fills and, for a game
//                      with an enhancement profile, every 3D resolution
//                      (default: all)
//   --seconds N        length of one stretch (default 8); each begins two
//                      seconds after the setting was made
//   --keys a,b         N-Gage keys pressed in turn, one a second, during the
//                      stretches (default: left,right)
//   --label TEXT       a name for the condition in the result
//
// The condition:
//
//   --browser NAME     chrome (default: the toolchain's Chrome on this
//                      machine's GPU), chrome-software (SwiftShader), firefox,
//                      or firefox-software (Firefox with Mesa told to draw on
//                      the processor, LIBGL_ALWAYS_SOFTWARE; Firefox does not
//                      say so in the renderer's name)
//   --factor F         the emulator's slowdown switch (PATCH /v1/web/slow,
//                      docs/speed.md), set once the game is in play
//   --cpu PERCENT      give the whole browser at most PERCENT of one processor
//                      core once the game is in play (a cgroup quota, as
//                      diag.mjs --cpu; Chromium only in practice)
//   --device NAME      Chromium's emulation of a phone or tablet (the names
//                      of diag.mjs: phone, tablet, ...)
//   --dpr N            the device pixel ratio of the page (default 1, or the
//                      device's)
//   --viewport WxH     the page's size in CSS pixels (default 1280x800)
//   --bench MIPS       what the page's device test is to find, in million
//                      steps a second (the reference computer does 830): the
//                      test's worker is answered by this tool. For what the
//                      page does on a device this machine is not; neither the
//                      slowdown switch nor a quota set in play slows the test
//                      the page runs while it loads
//   --port N, --bin DIR, --shell DIR, --assets DIR, --verbose   as in diag.mjs
//
// One session, because a key script does not end in the same place twice:
// the game stays where it is and only the setting changes. The default is
// measured first and last; when the two differ by more than a tenth the
// result says "not steady", and the rows in between compare a machine that
// changed.
//
// A row (per second of the stretch unless said otherwise):
//   canvas        the canvas's size in its own pixels
//   fps           frames the game showed
//   busy          share of the time the emulated processor did not wait
//   pace          who set the pace by the diagnostics' rule: device, game, –
//   mipsCode      million instructions per second of running the game's code
//   graphicsMs    the graphics thread's time per frame
//   waitMs        how long the game stood still for the graphics thread, per frame
//   pageMs        the page's own thread: milliseconds of work per second
//                 (Chromium: the tasks the browser timed; else the thread's
//                 processor time)
//   cpu           processor time of the whole browser, as a share of one
//                 core, and of that: `emu` the emulator's threads (workers of
//                 the page's process), `gpu` the browser's graphics process
//                 (with software rendering: the drawing itself), `comp` the
//                 browser's compositing threads
//
// The settings are made as a visitor makes them, in the Display dialog. A
// game with an enhancement profile gets a catalogue for it (the entry and the
// profile from this checkout, answered by this tool), as a site's page has.
//
// The numbers only count on a quiet machine, and two settings are compared
// inside one run only. Exit code: 0 when the game was measured.
import { chromium, devices, firefox } from 'playwright';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIREFOX_PREFS, PLATFORM_FILES, checkScript, gameQuery, platformOf, stepTiming } from './gamecheck.mjs';
import { DEVICES } from './diag-scenarios.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OPTIONS = {
  game: 'value', out: 'value', settings: 'value', seconds: 'value', keys: 'value', label: 'value', browser: 'value', factor: 'value', cpu: 'value',
  device: 'value', dpr: 'value', viewport: 'value', bench: 'value', port: 'value', bin: 'value', shell: 'value', assets: 'value', verbose: 'flag',
};

function usage(message) {
  console.error(`${message}\nusage: node tools/web/displaycost.mjs --game SLUG --out DIR [--settings all|a,b] [--seconds 8] [--keys a,b] [--label TEXT]`
    + ` [--browser chrome|chrome-software|firefox|firefox-software] [--factor F] [--cpu PERCENT] [--device ${Object.keys(DEVICES).join('|')}] [--dpr N] [--viewport WxH]`
    + ' [--bench MIPS] [--port N] [--bin DIR] [--shell DIR] [--assets DIR] [--verbose]');
  process.exit(2);
}

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const name = process.argv[i].replace(/^--/, '');
  if (!process.argv[i].startsWith('--') || !Object.hasOwn(OPTIONS, name)) usage(`unknown argument: ${process.argv[i]}`);
  if (OPTIONS[name] === 'flag') { args[name] = true; continue; }
  if (i + 1 >= process.argv.length) usage(`--${name} needs a value`);
  args[name] = process.argv[++i];
}
if (!args.out) usage('--out is required');
if (!args.game || !/^[a-z0-9-]+$/.test(args.game)) usage('--game is required, and is a catalogue name');
for (const name of ['seconds', 'port', 'factor', 'cpu', 'dpr', 'bench']) {
  if (args[name] !== undefined && !(Number(args[name]) > 0)) usage(`--${name} must be a positive number`);
}
const browserName = args.browser || 'chrome';
if (!['chrome', 'chrome-software', 'firefox', 'firefox-software'].includes(browserName)) usage(`unknown browser: ${browserName}`);
if (args.device !== undefined && !Object.hasOwn(DEVICES, args.device)) usage(`unknown device: ${args.device}`);
if (args.device && browserName.startsWith('firefox')) usage('--device is Chromium\'s emulation: not with Firefox');
const viewport = /^(\d+)x(\d+)$/.exec(args.viewport || '1280x800');
if (!viewport) usage('--viewport is WxH, e.g. 1280x800');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const firstLine = (error) => String(error && error.message ? error.message : error).split('\n')[0];
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const round = (value, digits = 1) => (Number.isFinite(value) ? Number(value.toFixed(digits)) : null);

const catalogDir = path.join(ROOT, 'catalog');
const entryFile = path.join(catalogDir, 'games', `${args.game}.json`);
if (!fs.existsSync(entryFile)) usage(`no catalogue entry for ${args.game}`);
const entry = readJson(entryFile);
const KEYS = readJson(path.join(catalogDir, 'schema.json')).$defs.key.enum;
const cycle = (args.keys === undefined ? 'left,right' : args.keys).split(',').filter(Boolean);
if (cycle.some((key) => !KEYS.includes(key))) usage(`--keys: unknown key among "${args.keys}"`);
const seconds = Number(args.seconds || 8);
const SETTLE_MS = 2000;

const MAIN = process.env.ARCADE_MAIN || ROOT;
const firstWith = (file, ...folders) => folders.find((folder) => fs.existsSync(path.join(folder, file))) || folders[0];
const binDir = path.resolve(args.bin || firstWith('eka2l1_web.wasm', path.join(ROOT, 'eka2l1', 'build', 'web', 'bin'), path.join(MAIN, 'eka2l1', 'build', 'web', 'bin')));
const assetsDir = path.resolve(args.assets || firstWith('NGAGE.ROM', path.join(ROOT, 'testdata'), path.join(MAIN, 'testdata')));
const outDir = path.resolve(args.out);

// --- settings ---------------------------------------------------------------------------

const PARTS = { filter: 'filter-select', resolution: 'resolution-select', fill: 'fill-select', '3d': 'enhance-select' };

// "filter=fsr+resolution=2" as { name, set: { filter: 'fsr', resolution: '2' } }.
function parseSetting(text) {
  if (text === 'default') return { name: 'default', set: {} };
  const set = {};
  for (const part of text.split('+')) {
    const [key, value] = part.split('=');
    if (!Object.hasOwn(PARTS, key) || !value) usage(`not a setting: "${text}" (default, or filter=, resolution=, fill=, 3d= joined by +)`);
    set[key] = value;
  }
  return { name: text, set };
}

// --- the machine: processor time of the browser, by what spent it -----------------------

const TICK_MS = 1000 / Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim() || 100);

function children(pid) {
  const found = [];
  let tasks = [];
  try {
    tasks = fs.readdirSync(`/proc/${pid}/task`);
  } catch { /* gone */ }
  for (const task of tasks) {
    try {
      for (const child of fs.readFileSync(`/proc/${pid}/task/${task}/children`, 'utf8').split(' ').filter(Boolean)) found.push(Number(child), ...children(Number(child)));
    } catch { /* gone */ }
  }
  return found;
}

// Which part of the browser a thread belongs to, from its process's command
// line and its own name.
function partOf(commandLine, thread) {
  const type = (/--type=([a-z-]+)/.exec(commandLine) || [])[1] || (/-contentproc/.test(commandLine) ? (/\btab\b/.test(commandLine) ? 'renderer' : 'other') : 'browser');
  // Mesa's software rasteriser draws on threads of its own, in whichever
  // process holds the graphics (Firefox: the main one).
  if (type === 'gpu-process' || /^(llvmpipe|CanvasRenderer)/.test(thread)) return 'gpu';
  if (type === 'renderer') {
    if (/^(CrRendererMain|Isolated Web Co|Web Content)/.test(thread)) return 'page';
    if (/^(DedicatedWorker|DOM Worker)/.test(thread)) return 'emu';
    if (/^(Compositor|Renderer|SwComposite|Canvas)/.test(thread)) return 'comp';
    return 'pageOther';
  }
  if (type === 'browser' && /^(Compositor|Renderer|SwComposite|VizCompositor)/.test(thread)) return 'comp';
  return type === 'browser' ? 'browser' : 'other';
}

// Milliseconds of processor time the browser's threads have used so far, by part.
function processorTime(serverPid) {
  const sum = { page: 0, emu: 0, comp: 0, pageOther: 0, gpu: 0, browser: 0, other: 0 };
  for (const pid of children(process.pid)) {
    if (pid === serverPid) continue;
    let commandLine = '';
    let tasks = [];
    try {
      commandLine = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
      tasks = fs.readdirSync(`/proc/${pid}/task`);
    } catch { continue; }
    if (/devserver\.py/.test(commandLine)) continue;
    for (const task of tasks) {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/task/${task}/stat`, 'utf8');
        const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        sum[partOf(commandLine, name)] += (Number(fields[11]) + Number(fields[12])) * TICK_MS;
      } catch { /* the thread ended */ }
    }
  }
  return sum;
}

// --- server and browser -----------------------------------------------------------------

let server = null;
let browser = null;
let unit = null;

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
  const options = ['--bin', binDir, '--assets', assetsDir, ...(args.shell ? ['--shell', path.resolve(args.shell)] : [])];
  const child = spawn('python3', ['-I', path.join(ROOT, 'tools', 'web', 'devserver.py'), ...options, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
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

// --cpu: the browser is started in a systemd scope of its own, whose quota is
// set once the game is in play (as diag.mjs --cpu --cpu-from play).
function scoped(executable) {
  if (!args.cpu) return executable;
  unit = `n-ga-ge-displaycost-${process.pid}`;
  const wrapper = path.join(outDir, 'browser-limited.sh');
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec systemd-run --user --scope -q --unit=${unit} -- '${executable.replace(/'/g, `'\\''`)}' "$@"\n`, { mode: 0o755 });
  return wrapper;
}

function setQuota() {
  const run = (name, parameters) => execFileSync(name, parameters, { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  run('systemctl', ['--user', 'set-property', '--runtime', `${unit}.scope`, `CPUQuota=${Number(args.cpu)}%`]);
  const group = run('systemctl', ['--user', 'show', '-p', 'ControlGroup', '--value', `${unit}.scope`]).trim();
  const seen = fs.readFileSync(path.join('/sys/fs/cgroup', group, 'cpu.max'), 'utf8').trim();
  const match = /^(\d+) (\d+)$/.exec(seen);
  if (!match || Math.abs((Number(match[1]) * 100) / Number(match[2]) - Number(args.cpu)) > 0.5) throw new Error(`the quota of ${args.cpu}% was not applied to the browser (cpu.max says "${seen}")`);
  return seen;
}

const LAUNCH = { headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };
const BROWSERS = {
  chrome: () => chromium.launch({ ...LAUNCH, executablePath: scoped(toolchainChrome()), args: ['--use-gl=angle', '--use-angle=gl-egl', '--enable-gpu', '--ignore-gpu-blocklist'] }),
  'chrome-software': () => chromium.launch({ ...LAUNCH, executablePath: scoped(chromium.executablePath()), args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }),
  firefox: () => firefox.launch({ ...LAUNCH, executablePath: args.cpu ? scoped(firefox.executablePath()) : undefined, firefoxUserPrefs: FIREFOX_PREFS }),
  'firefox-software': () => firefox.launch({ ...LAUNCH, executablePath: args.cpu ? scoped(firefox.executablePath()) : undefined, firefoxUserPrefs: FIREFOX_PREFS,
    env: { ...process.env, LIBGL_ALWAYS_SOFTWARE: '1' } }),
};

function withTimeout(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// --- the session ------------------------------------------------------------------------

async function session(port) {
  const profile = args.device ? { ...devices[DEVICES[args.device]] } : { viewport: { width: Number(viewport[1]), height: Number(viewport[2]) } };
  delete profile.defaultBrowserType;
  if (args.dpr) profile.deviceScaleFactor = Number(args.dpr);
  const context = await withTimeout(browser.newContext(profile), 60000, 'a new browser context');
  const page = await context.newPage();
  const lines = [];
  page.on('console', (message) => {
    const line = `[${message.type()}] ${message.text()}`;
    if (args.verbose) console.log(`  ${line.slice(0, 300)}`);
    lines.push(line.length > 400 ? `${line.slice(0, 400)}…` : line);
    if (lines.length > 600) lines.shift();
  });
  let failNow;
  const fatal = new Promise((_, reject) => { failNow = reject; });
  fatal.catch(() => {});
  page.on('pageerror', (error) => { lines.push(`[pageerror] ${error.message}`); failNow(new Error(`uncaught error in the page: ${firstLine(error)}`)); });
  page.on('crash', () => failNow(new Error("the page's process died")));
  const guard = (promise) => Promise.race([promise, fatal]);
  const pause = (ms) => guard(sleep(ms));
  const ask = (fn, arg, what = 'the page') => guard(withTimeout(page.evaluate(fn, arg), 60000, what));

  // The game's catalogue entry and profile, for a game that has one: the
  // bare player has no catalogue, and without one no "3D resolution".
  const profileFile = entry.enhance ? path.join(catalogDir, 'enhance', `${entry.enhance.engine}.json`) : null;
  if (profileFile) {
    const listed = { slug: args.game, title: entry.title, uid: entry.uid, variantOf: null, status: entry.status, enhance: entry.enhance };
    const answers = { 'index.json': { games: [listed] }, [`games/${args.game}.json`]: listed, [`enhance/${entry.enhance.engine}.json`]: readJson(profileFile), 'assets.json': {} };
    const json = (route, value) => route.fulfill({ status: value ? 200 : 404, contentType: 'application/json', body: JSON.stringify(value || {}) });
    await page.route('**/config.json', (route) => json(route, { catalog: '/displaycost-catalog/' }));
    await page.route('**/displaycost-catalog/**', (route) => json(route, answers[new URL(route.request().url()).pathname.replace('/displaycost-catalog/', '')]));
  }
  if (args.bench) {
    // The page's device test is a worker; this is its answer.
    const worker = `self.onmessage = (event) => { if (event.data && event.data.cmd === 'run') self.postMessage({ ok: true, engine: 'wasm', mips: ${Number(args.bench)}, bestMips: ${Number(args.bench)}, slices: 1, ms: event.data.ms }); };`;
    await page.route('**/diag/bench-worker.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: worker,
      headers: { 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' } }));
  }

  try {
    const response = await guard(page.goto(`http://127.0.0.1:${port}/${gameQuery(entry, args.game)}`, { timeout: 60000 }));
    if (!response || !response.ok()) throw new Error(`the player page did not load (HTTP ${response ? response.status() : 'no response'})`);
    const startTimeout = entry.test && entry.test.timeoutMs > 0 ? entry.test.timeoutMs : 90000;
    const opened = Date.now();
    for (;;) {
      const state = await ask(() => {
        const p = window.eka2l1Page || null;
        const status = document.getElementById('status');
        return { status: status ? status.textContent : '', error: Boolean(status && status.classList.contains('error')), app: p && p.app ? p.app.name : null, frames: p && p.emu && p.emu.module ? p.emu.frames() : -1 };
      }).catch(() => ({}));
      if (state.error) throw new Error(`the page reported: ${state.status}`);
      if (state.app && state.frames > 0) break;
      if (Date.now() - opened > startTimeout) throw new Error(`the game did not start within ${Math.round(startTimeout / 1000)} s (status: "${state.status || ''}")`);
      await pause(100);
    }

    const codes = await ask(async () => (await import('./eka2l1-client.js')).KEYS, null, 'key table');
    const press = async (key, hold) => {
      await ask(([code]) => window.eka2l1.key(code, true), [codes[key]], 'key down');
      await pause(hold);
      await ask(([code]) => window.eka2l1.key(code, false), [codes[key]], 'key up');
    };
    const script = entry.test ? entry.test.script : null;
    for (const raw of script || []) {
      const step = stepTiming(raw);
      for (let i = 0; i < step.repeat; i++) {
        if (step.key) await press(step.key, step.hold);
        await pause(step.wait);
      }
    }
    if (!script) await pause(15000);
    const view = page.viewportSize();
    await page.mouse.click(Math.round(view.width / 2), Math.min(300, Math.round(view.height / 2))).catch(() => {});

    // What the page is and what it chose by itself, before anything is set.
    const about = await ask(() => {
      const p = window.eka2l1Page;
      const support = p.support || {};
      return {
        renderer: support.webgl ? support.webgl.renderer : null,
        software: Boolean(support.webgl && support.webgl.software),
        cores: support.cores || null,
        dpr: window.devicePixelRatio,
        stage: (() => { const box = document.getElementById('stage').getBoundingClientRect(); return [Math.round(box.width), Math.round(box.height)]; })(),
        screen: p.screen,
      };
    });
    const hasProfile = Boolean(profileFile);
    if (hasProfile) await guard(page.waitForFunction(() => window.eka2l1Page.enhance && window.eka2l1Page.enhance.state !== 'loading', null, { timeout: 30000 })).catch(() => {});

    // The Display dialog's choices, as the page offers them for this game.
    await page.click('#btn-menu');
    await page.click('#m-display');
    const offered = await ask((ids) => Object.fromEntries(Object.entries(ids).map(([key, id]) => [key,
      { all: [...document.querySelectorAll(`#${id} option`)].map((option) => option.value), now: document.getElementById(id).value }])), PARTS);
    await ask(() => document.getElementById('display').close());
    const threeD = hasProfile && !(await ask(() => document.getElementById('enhance-settings').hidden)) ? offered['3d'].all : [];
    const defaults = Object.fromEntries(Object.entries(offered).map(([key, value]) => [key, value.now]));

    let list;
    if (!args.settings || args.settings === 'all') {
      list = ['default',
        ...offered.filter.all.filter((id) => id !== defaults.filter).map((id) => `filter=${id}`),
        ...offered.resolution.all.filter((id) => id !== defaults.resolution).map((id) => `resolution=${id}`),
        ...offered.fill.all.filter((id) => id !== defaults.fill).map((id) => `fill=${id}`),
        ...threeD.filter((id) => id !== defaults['3d']).map((id) => `3d=${id}`),
      ];
    } else {
      list = args.settings.split(',').filter(Boolean);
    }
    const settings = [...list.map(parseSetting), { name: 'default again', set: {} }];
    for (const setting of settings) {
      for (const [key, value] of Object.entries(setting.set)) {
        const known = key === '3d' ? threeD : offered[key].all;
        if (!known.includes(value)) throw new Error(`the page does not offer ${key}=${value} for this game (it offers: ${known.join(', ') || 'nothing'})`);
      }
    }

    let quota = null;
    if (args.factor) {
      const res = await ask(async (factor) => (await window.eka2l1.request('PATCH', '/v1/web/slow', JSON.stringify({ factor }))).status, Number(args.factor));
      if (res !== 200) throw new Error(`this player has no slowdown switch (PATCH /v1/web/slow: HTTP ${res})`);
    }
    if (args.cpu) quota = setQuota();

    let metrics = null;
    if (!browserName.startsWith('firefox')) {
      metrics = await context.newCDPSession(page);
      await metrics.send('Performance.enable');
    }
    const reading = async () => {
      const sample = await ask(async () => {
        const res = await window.eka2l1.request('GET', '/v1/web/diag');
        const stats = window.eka2l1.stats();
        return { t: performance.now(), frames: stats.frames, graphicsBusyMs: stats.graphicsBusyMs, diag: res.ok ? res.json() : null };
      }, null, 'the emulator\'s counters');
      const tasks = metrics ? Object.fromEntries((await metrics.send('Performance.getMetrics')).metrics.map((metric) => [metric.name, metric.value])) : null;
      return { sample, tasks, cpu: processorTime(server ? server.pid : 0), at: Date.now() };
    };

    let pressing = cycle.length > 0;
    const presser = (async () => {
      for (let i = 0; pressing; i++) {
        await press(cycle[i % cycle.length], 300);
        await pause(700);
      }
    })().catch(() => {});

    const rows = [];
    for (const setting of settings) {
      const wanted = { ...defaults, ...setting.set };
      await page.click('#btn-menu');
      await page.click('#m-display');
      for (const [key, id] of Object.entries(PARTS)) {
        if (key === '3d' && !threeD.length) continue;
        if (await ask((element) => document.getElementById(element).value, id) !== wanted[key]) await page.selectOption(`#${id}`, wanted[key]);
      }
      await ask(() => document.getElementById('display').close());
      await pause(SETTLE_MS);
      const first = await reading();
      await pause(seconds * 1000);
      const second = await reading();

      const measured = await ask(async ([a, b]) => {
        const speed = (await import('./diag/speed.js')).measure([a, b]);
        const graphics = (await import('./diag/graphics.js')).between(a, b);
        const p = window.eka2l1Page;
        const canvas = document.getElementById('canvas');
        const box = canvas.getBoundingClientRect();
        return {
          speed, graphics, surface: p.surface, canvas: [canvas.width, canvas.height], shown: [Math.round(box.width * window.devicePixelRatio), Math.round(box.height * window.devicePixelRatio)],
          enhance: p.enhance && p.enhance.answer ? { scale: p.enhance.answer.scale, active: p.enhance.answer.active, failed: Boolean(p.enhance.answer.layerFailed) } : null,
          // What the page did by itself for this device (a page from before it did anything has none).
          // `speed-undone`: the page switched the speed mode on and off again because the game drew fewer frames with it.
          adapted: [p.adapt && p.adapt.lowered ? 'canvas' : null,
            p.enhance && p.enhance.auto && p.enhance.auto.on && document.getElementById('enhance-select').value === 'off' ? 'speed' : null,
            p.enhance && p.enhance.auto && p.enhance.auto.undone ? 'speed-undone' : null].filter(Boolean),
        };
      }, [first.sample, second.sample], 'the measurement');
      const elapsed = (second.at - first.at) / 1000;
      const cpu = Object.fromEntries(Object.keys(second.cpu).map((part) => [part, (second.cpu[part] - first.cpu[part]) / 1000 / elapsed]));
      const taskS = first.tasks ? second.tasks.TaskDuration - first.tasks.TaskDuration : null;
      const { speed, graphics } = measured;
      const row = {
        setting: setting.name,
        canvas: measured.canvas.join('×'),
        shown: measured.shown.join('×'),
        filter: measured.surface ? measured.surface.filter : null,
        enhance: measured.enhance,
        adapted: measured.adapted,
        fps: round(speed.fps.average),
        busy: round(speed.busy, 3),
        pace: speed.pace || null,
        mipsCode: round(speed.mipsCode),
        graphicsMs: round(graphics ? graphics.busyMsPerFrame : null, 2),
        graphicsShare: round(graphics ? graphics.busyShare : null, 3),
        waitMs: round(graphics ? graphics.waitMsPerFrame : null, 2),
        pageMs: round(taskS === null ? cpu.page * 1000 : (taskS * 1000) / elapsed, 1),
        pageHow: taskS === null ? 'processor time' : 'tasks',
        cpu: round(Object.values(cpu).reduce((total, value) => total + value, 0), 2),
        cpuEmu: round(cpu.emu, 2),
        cpuGpu: round(cpu.gpu, 2),
        cpuComp: round(cpu.comp, 2),
        cpuPage: round(cpu.page, 3),
      };
      rows.push(row);
      console.log(`  ${row.setting}${row.adapted.length ? ` [by itself: ${row.adapted.join(', ')}]` : ''}: canvas ${row.canvas}, ${row.fps} fps, busy ${row.busy}, pace ${row.pace || '–'}, graphics ${row.graphicsMs} ms a frame, page ${row.pageMs} ms/s, `
        + `cpu ${row.cpu} (emu ${row.cpuEmu}, gpu ${row.cpuGpu}, comp ${row.cpuComp})`);
      const file = `${args.game}-${setting.name.replace(/[^a-z0-9_=+.-]/gi, '-')}.png`;
      await withTimeout(page.screenshot({ path: path.join(outDir, file), timeout: 15000 }), 20000, 'the page screenshot').catch(() => {});
    }
    pressing = false;
    await presser;
    return { about, defaults, quota, rows };
  } finally {
    fs.writeFileSync(path.join(outDir, 'console.log'), `${lines.join('\n')}\n`);
    await Promise.race([context.close().catch(() => {}), sleep(10000)]);
  }
}

const cell = (value) => (value === null || value === undefined ? '–' : String(value));

function table(rows) {
  const head = ['Setting', 'Canvas', 'Frames/s', 'Busy', 'Pace', '`mipsCode`', 'Graphics ms a frame', 'Game waits, ms a frame', 'Page ms a second', 'Browser CPU', 'emulator', 'graphics process', 'compositing'];
  const lines = [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`];
  for (const row of rows) {
    lines.push(`| ${[`${row.setting}${row.adapted.length ? ` (by itself: ${row.adapted.join(', ')})` : ''}`, row.canvas, row.fps, row.busy, row.pace, row.mipsCode, row.graphicsMs, row.waitMs, row.pageMs, row.cpu, row.cpuEmu, row.cpuGpu, row.cpuComp].map(cell).join(' | ')} |`);
  }
  return lines.join('\n');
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
  const record = {
    kind: 'n-ga.ge-display-cost', v: 1, date: new Date().toISOString(), game: args.game, title: entry.title, platform: platformOf(entry), browser: browserName, browserVersion: null,
    label: args.label || null,
    condition: { factor: args.factor ? Number(args.factor) : 1, cpu: args.cpu ? Number(args.cpu) : null, device: args.device || null, dpr: args.dpr ? Number(args.dpr) : null, viewport: args.device ? null : viewport[0], bench: args.bench ? Number(args.bench) : null },
    seconds, keys: cycle, threads: os.availableParallelism(), load: null, steady: null, error: null, rows: [],
  };
  let code = 0;
  try {
    if (entry.test) checkScript(entry.test.script, KEYS);
    for (const file of [path.join(binDir, 'eka2l1_web.wasm'), ...Object.values(PLATFORM_FILES[platformOf(entry)]).map((firmware) => path.join(assetsDir, ...firmware.split('/'))),
      path.join(assetsDir, 'games', `${args.game}.zip`)]) {
      if (!fs.existsSync(file)) throw new Error(`missing ${file} (pass --bin or --assets)`);
    }
    const port = await startServer();
    browser = await withTimeout(BROWSERS[browserName](), 60000, 'browser launch');
    record.browserVersion = browser.version();
    Object.assign(record, await session(port));
    const first = record.rows[0];
    const last = record.rows[record.rows.length - 1];
    record.steady = Boolean(first && last && first.fps > 0 && Math.abs(last.fps - first.fps) <= 0.1 * first.fps);
  } catch (error) {
    record.error = firstLine(error);
    code = 1;
  }
  record.load = Number(os.loadavg()[0].toFixed(1));
  fs.writeFileSync(path.join(outDir, 'cost.json'), `${JSON.stringify(record, null, 2)}\n`);
  const about = record.about || {};
  const said = [
    `${record.title} (${record.game}), ${record.browser} ${record.browserVersion || ''}${record.label ? `, ${record.label}` : ''}.`,
    `Condition: slowdown ${record.condition.factor}×${record.condition.cpu ? `, a quota of ${record.condition.cpu}% of one core` : ''}${record.condition.device ? `, laid out as ${record.condition.device}` : ''};`
      + ` device pixel ratio ${cell(about.dpr)}, stage ${about.stage ? about.stage.join('×') : '–'} CSS pixels, drawn by ${cell(about.renderer)}${about.software ? ' (on the processor)' : ''}.`,
    `${record.seconds} s a row, keys ${record.keys.join(', ') || 'none'}; ${record.threads} processor threads, load ${record.load}.`
      + (record.steady === false ? ' **Not steady**: the default measured last differs from the first by more than a tenth.' : ''),
    record.rows.some((row) => row.adapted.length) ? 'The page adapted by itself in the rows marked so: `canvas` is the picture drawn smaller, `speed` the game\'s 3D drawn by the graphics card, `speed-undone` the speed mode switched off again because the game drew fewer frames with it.' : '',
  ].filter(Boolean).join('\n');
  fs.writeFileSync(path.join(outDir, 'summary.md'), `# What the display settings cost\n\n${said}\n\n${record.error ? `Not measured: ${record.error}\n` : `${table(record.rows)}\n`}`);
  console.log(record.error ? `NOT MEASURED  ${args.game}  ${browserName}  ${record.error}` : `MEASURED  ${args.game}  ${browserName}\n${table(record.rows)}`);
  console.log(path.join(outDir, 'summary.md'));
  await stop(code);
}

await main();
