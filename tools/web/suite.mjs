// Browser test suite for the EKA2L1 web build.
//
//   node suite.mjs [--browsers chrome,firefox] [--tests boot,gameplay,...] [--devices desktop,phone,...]
//                  [--out results] [--port 8080] [--headed]
//                  [--input-seconds 30] [--input-game SLUG] [--input-direct] [--input-no-shots]
//
// Needs the dev server (tools/web/devserver.py) and testdata/ (firmware + game).
// Each test gets a fresh browser profile unless it says otherwise. Results go to
// <out>/results.json, <out>/summary.md and screenshots next to them.
//
// Tests:
//   support   capability detection, including the WebGPU probe; no-isolation page
//   boot      cold load by URL: time to emulator ready and to the game running
//   gameplay  scripted keys into in-world 3D, then frame rate and pacing while turning;
//             sound: worklet attached and the mixer producing signal at the context's rate
//   persist   guest C: file + installed game survive a reload, with no downloads;
//             a second tab reads the saves, keeps none, and leaves the first's
//   session   pause/resume, hidden-tab pause, restart, heap growth across restarts
//   gamepad   a (mocked) standard gamepad drives the game into 3D
//   touch     on-screen controls drive the game into 3D; layout fits the viewport
//   controls  game layout picked automatically, rebinding by keyboard and gamepad, reset
//   display   every scaling filter renders, resolutions resize the canvas, speed holds;
//             the 3D resolution settings of a game with an enhancement profile,
//             and the speed mode (the game's own size drawn by the graphics
//             card): offered, chosen, and switched on by the page itself;
//             what the page chooses by itself for a device (the device test's
//             result and the renderer are made up): nothing on a fast one,
//             the picture drawn smaller on software rendering, the speed
//             mode at once on a slow one, and each undone in the dialog
//   urlload   "Load from URL" and the site's one-click Play button
//   saves     an in-game save is exported, deleted, imported back and survives a reload
//   diagnostics  the Diagnostics dialog in play: its sections, that it refreshes, the
//             report's format, "Copy report" and "Download report"
//   input     keys pressed without a break while the emulator's screenshot is read
//             without a break: the page's thread never stands still (it froze for
//             good in Firefox while it delivered the keys itself), every key
//             arrives, each down before its up, 95% within 100 ms; a key held at
//             a pause or when the tab is hidden is released in the guest, and
//             keys reach a game that was restarted
import { chromium, firefox, devices } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, value, i, all) => {
  if (value.startsWith('--')) acc.push([value.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return acc;
}, []));

// Set by tools/env.sh. Without it (CI) Playwright's own browsers are used.
const TOOLCHAIN = process.env.EKA2L1_TOOLCHAIN || '';
const port = args.port || 8080;
const base = `http://127.0.0.1:${port}`;
// PLAYER_QUERY adds page parameters to every page the suite opens, e.g.
// PLAYER_QUERY=jit=0 for a run with the recompiler off (docs/testing.md).
const query = 'fw=/local/NGAGE.ROM&game=/local/shadowkey.zip' + (process.env.PLAYER_QUERY ? `&${process.env.PLAYER_QUERY.replace(/^[?&]+/, '')}` : '');
const outDir = path.resolve(String(args.out || 'results'));
const GAME = 'Elder Scrolls';
fs.mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findChrome() {
  const root = path.join(TOOLCHAIN, 'chrome', 'chrome');
  if (!fs.existsSync(root)) return null;
  const version = fs.readdirSync(root).sort().pop();
  return version ? path.join(root, version, 'chrome-linux64', 'chrome') : null;
}

// Without the toolchain's Chrome (CI, or a toolchain installed without it),
// Playwright's own Chromium.
const chromeWith = (flags) => () => chromium.launch({
  executablePath: findChrome() || undefined,
  headless: !args.headed,
  args: ['--autoplay-policy=no-user-gesture-required', ...flags],
});

const BROWSERS = {
  // Google Chrome (Chrome for Testing build) in its current headless mode, which
  // is the real browser without a window. Headless picks a software rasteriser
  // unless told otherwise, so this configuration asks for the machine's GPU
  // (WebGL2 through ANGLE's GL backend) and turns on WebGPU, which Chrome on
  // Linux still keeps behind a flag.
  chrome: {
    launch: chromeWith(['--use-gl=angle', '--use-angle=gl-egl', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-features=Vulkan']),
    mobileEmulation: true,
  },
  // The same browser with no GPU: WebGL2 on the SwiftShader software renderer.
  // This is the floor for machines without usable graphics drivers.
  'chrome-software': {
    // Chrome picks SwiftShader by itself here; Playwright's headless shell
    // needs to be told, as in the per-game test (gamecheck.mjs).
    launch: chromeWith(['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']),
    mobileEmulation: true,
  },
  firefox: {
    launch: () => firefox.launch({
      headless: !args.headed,
      firefoxUserPrefs: { 'media.autoplay.default': 0, 'dom.webgpu.enabled': true, 'gfx.webrender.all': true },
    }),
    mobileEmulation: false,
  },
};

// Viewports the layout is checked against. Phone and tablet profiles turn on
// touch and a mobile user agent (Chromium only; Firefox cannot emulate those).
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { ...devices['Pixel 7'] },
  'phone-landscape': { ...devices['Pixel 7 landscape'] },
  iphone: { ...devices['iPhone 14'], defaultBrowserType: undefined },
  tablet: { ...devices['iPad (gen 7)'], defaultBrowserType: undefined },
  'tablet-landscape': { ...devices['iPad (gen 7) landscape'], defaultBrowserType: undefined },
};

// --- page helpers ------------------------------------------------------------

async function open(browser, { device = 'desktop', url = `${base}/?${query}`, init = null } = {}) {
  const profile = { ...DEVICES[device] };
  delete profile.defaultBrowserType;
  const context = await browser.newContext(profile);
  const page = await context.newPage();
  const log = [];
  page.on('console', (message) => { if (message.type() === 'error' || message.type() === 'warning') log.push(`[${message.type()}] ${message.text()}`); });
  page.on('pageerror', (error) => log.push(`[pageerror] ${error.message}`));
  page.on('crash', () => log.push('[crash]'));
  if (args.verbose) {
    page.on('console', (message) => console.log(`  [${message.type()}] ${message.text().slice(0, 240)}`));
    // Whole: a crash in the emulator's wasm is named by its stack (Firefox puts the frames in the message).
    page.on('pageerror', (error) => console.log(`  [pageerror] ${error.message.slice(0, 4000)}`));
  }
  if (init) await page.addInitScript(init);
  const started = Date.now();
  await page.goto(url);
  return { context, page, log, started };
}

// Share of the n by n blocks of a screenshot that are one colour: 1 when the
// picture is game pixels enlarged n times and shown pixel for pixel. 0 when
// the screenshot is not a whole number of such blocks.
function evenBlocks(png, n) {
  if (!Number.isInteger(n) || n < 1 || png.width % n || png.height % n) return 0;
  let even = 0;
  const at = (x, y) => png.data.readUInt32LE((y * png.width + x) * 4);
  for (let y = 0; y < png.height; y += n) {
    for (let x = 0; x < png.width; x += n) {
      const first = at(x, y);
      let same = true;
      for (let j = 0; j < n && same; j++) for (let i = 0; i < n && same; i++) same = at(x + i, y + j) === first;
      if (same) even++;
    }
  }
  return even / ((png.width / n) * (png.height / n));
}

const state = (page) => page.evaluate(() => {
  const p = window.eka2l1Page || {};
  return {
    status: document.getElementById('status').textContent,
    running: Boolean(p.app),
    paused: Boolean(p.paused),
    frames: p.emu && p.emu.module ? p.emu.frames() : -1,
    stats: p.emu && p.emu.module ? p.emu.stats() : null,
    keysSent: p.input ? p.input.sent : 0,
  };
});

async function waitRunning(page, timeoutMs = 90000) {
  const started = Date.now();
  let readyAt = null;
  for (;;) {
    const s = await state(page).catch(() => ({ status: '', frames: -1 }));
    if (readyAt === null && s.frames >= 0) readyAt = Date.now() - started;
    if (s.running && s.frames > 0) return { ms: Date.now() - started, readyMs: readyAt, state: s };
    if (Date.now() - started > timeoutMs) throw new Error(`game did not start within ${timeoutMs} ms (status: ${s.status})`);
    await sleep(100);
  }
}

async function framesAdvance(page, ms = 1500) {
  const a = (await state(page)).frames;
  await sleep(ms);
  return (await state(page)).frames - a;
}

async function guestShot(page, file) {
  const shot = await page.evaluate(async () => {
    const res = await window.eka2l1.request('GET', '/v1/screenshot');
    return { status: res.status, bytes: Array.from(res.body) };
  });
  if (shot.status === 200) fs.writeFileSync(file, Buffer.from(shot.bytes));
  return shot.status === 200;
}

// The same route the native baseline script takes from launch into the first
// room, expressed as N-Gage key names; `press(name, holdMs)` supplies the device.
async function toGameplay(press) {
  await sleep(6000);
  for (let i = 0; i < 4; i++) { await press('ok'); await sleep(2500); }
  for (let i = 0; i < 11; i++) { await press('ok'); await sleep(2000); }
  for (let i = 0; i < 4; i++) { await press('down'); await sleep(250); }
  await sleep(1000); await press('ok'); await sleep(4000);
  await press('down'); await sleep(1000); await press('ok'); await sleep(12000);
}

// Two looks of the page's watcher at the device (one every ten seconds), and a little more.
const SLOW_LOOKS_MS = 25000;

const KEYBOARD = { ok: 'Enter', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
const keyboardPress = (page) => async (name, hold = 120) => {
  await page.keyboard.down(KEYBOARD[name]);
  await sleep(hold);
  await page.keyboard.up(KEYBOARD[name]);
};

// Frame rate and pacing over `seconds`, sampled every 250 ms.
async function measure(page, seconds, hold) {
  await hold(true);
  await sleep(500);
  const samples = [];
  const first = await state(page);
  let last = first;
  let lastTime = Date.now();
  const startTime = lastTime;
  while (Date.now() - startTime < seconds * 1000) {
    await sleep(250);
    const now = await state(page);
    const t = Date.now();
    samples.push(((now.frames - last.frames) * 1000) / (t - lastTime));
    last = now;
    lastTime = t;
  }
  await hold(false);

  const elapsed = (lastTime - startTime) / 1000;
  const frames = last.frames - first.frames;
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    fps: Number((frames / elapsed).toFixed(1)),
    fpsMin: Number(sorted[0].toFixed(1)),
    fpsP10: Number(sorted[Math.floor(sorted.length * 0.1)].toFixed(1)),
    graphicsMsPerFrame: Number(((last.stats.graphicsBusyMs - first.stats.graphicsBusyMs) / Math.max(1, frames)).toFixed(3)),
    heapMB: Math.round(last.stats.heapMB),
    heapUsedMB: Math.round(last.stats.heapUsedMB),
    series: samples.map((v) => Math.round(v)).join(' '),
  };
}

// --- tests -------------------------------------------------------------------

const TESTS = {
  async support(browser, name) {
    const { context, page } = await open(browser, { url: `${base}/?persist=0` });
    await page.waitForFunction(() => window.eka2l1Page && window.eka2l1Page.support, null, { timeout: 30000 });
    const support = await page.evaluate(() => window.eka2l1Page.support);
    await context.close();

    // Without the isolation headers the page must say so instead of hanging.
    const blocked = await open(browser, { url: `${base}/noiso/?${query}` });
    await blocked.page.waitForFunction(() => document.getElementById('status').classList.contains('error'), null, { timeout: 30000 }).catch(() => {});
    const message = await blocked.page.evaluate(() => document.getElementById('status').textContent);
    await blocked.context.close();

    const missing = support.required.filter((item) => !item.ok).map((item) => item.name);
    return {
      pass: support.ok && /cross-origin isolation/i.test(message),
      required: missing.length ? `missing: ${missing.join(', ')}` : 'all present',
      webgl2: support.webgl.renderer,
      hardwareWebGL: !support.webgl.software,
      webgpu: support.webgpu.working ? `working (${support.webgpu.adapter}${support.webgpu.fallback ? ', fallback' : ''}, ${support.webgpu.renderMs} ms)`
        : `unavailable: ${support.webgpu.error}`,
      optionalMissing: support.optional.filter((item) => !item.ok).map((item) => item.name).join(', ') || 'none',
      noIsolationMessage: message.slice(0, 160),
    };
  },

  async boot(browser, name) {
    const { context, page, log } = await open(browser);
    const run = await waitRunning(page);
    await sleep(3000);
    await page.locator('#canvas').screenshot({ path: path.join(outDir, `${name}-boot.png`) });
    const guest = await guestShot(page, path.join(outDir, `${name}-boot-guest.png`));
    const advancing = await framesAdvance(page);
    await context.close();
    return { pass: advancing > 0 && guest, emulatorReadyMs: run.readyMs, gameRunningMs: run.ms, framesIn1500ms: advancing, errors: log.length };
  },

  async gameplay(browser, name) {
    const { context, page, log } = await open(browser);
    await waitRunning(page);
    await page.mouse.click(5, 5); // user gesture: unlocks audio
    const press = keyboardPress(page);
    await toGameplay(press);
    const perf = await measure(page, 30, (down) => (down ? page.keyboard.down('ArrowLeft') : page.keyboard.up('ArrowLeft')));
    await guestShot(page, path.join(outDir, `${name}-gameplay-guest.png`));
    await page.locator('#canvas').screenshot({ path: path.join(outDir, `${name}-gameplay.png`) });

    const audio = await page.evaluate(async () => {
      const emu = window.eka2l1;
      const ring = emu.module._eka2l1_web_audio_ring() >>> 2;
      const words = () => new Uint32Array(emu.module.wasmMemory.buffer);
      const before = words()[ring + 1];
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const w = words();
      const floats = new Float32Array(emu.module.wasmMemory.buffer);
      const data = w[ring + 5] >>> 2;
      let peak = 0;
      for (let i = 0; i < w[ring + 2] * 2; i++) peak = Math.max(peak, Math.abs(floats[data + i]));
      return { context: emu.audio ? emu.audio.state : 'none', contextRate: emu.audio ? emu.audio.sampleRate : 0, attached: w[ring + 4],
        mixedPerSecond: (w[ring + 1] - before) >>> 0, peak: Number(peak.toFixed(3)) };
    });
    await context.close();

    const audioOk = audio.context === 'running' && audio.attached === 1 && Math.abs(audio.mixedPerSecond - audio.contextRate) < audio.contextRate * 0.05 && audio.peak > 0;
    return { pass: perf.fps >= 17 && audioOk, ...perf, audio: audioOk ? `ok (${audio.contextRate} Hz, peak ${audio.peak})` : JSON.stringify(audio), errors: log.length };
  },

  async persist(browser, name) {
    const { context, page, log } = await open(browser);
    const first = await waitRunning(page);

    // Leaving while the first storage pass is still copying must not leave a
    // half-written install behind: the next visit has to come up either way.
    await page.reload();
    const interrupted = await waitRunning(page).then((run) => `runs after ${run.ms} ms`, (error) => `broken: ${error.message}`);

    // A file on the guest's C: drive stands in for a save game: same drive,
    // same storage path.
    const marker = `saved-${Date.now()}`;
    await page.evaluate(async (text) => {
      const res = await window.eka2l1.request('PUT', '/v1/files?path=' + encodeURIComponent('C:/eka2l1test/save.dat'), text);
      if (!res.ok) throw new Error(res.text());
      await window.eka2l1.save();
    }, marker);

    const requested = [];
    page.on('request', (request) => { if (new URL(request.url()).pathname.startsWith('/local/')) requested.push(request.url()); });
    const t0 = Date.now();
    await page.reload();
    const second = await waitRunning(page);
    const read = (tab, file) => tab.evaluate(async (where) => {
      const res = await window.eka2l1.request('GET', '/v1/files?path=' + encodeURIComponent(where));
      return res.ok ? res.text() : `error ${res.status}`;
    }, file);
    const write = (tab, file, text) => tab.evaluate(async ([where, what]) => {
      const res = await window.eka2l1.request('PUT', '/v1/files?path=' + encodeURIComponent(where), what);
      if (!res.ok) throw new Error(res.text());
      await window.eka2l1.save();
    }, [file, text]);
    const back = await read(page, 'C:/eka2l1test/save.dat');

    // A second tab of the site: one tab at a time stores the saves (a lock in
    // app.js). The second starts from what was kept, says it keeps nothing,
    // and leaves the first one's store alone: the first tab's next save is
    // there after a reload, the second tab's is not.
    const other = await context.newPage();
    other.on('pageerror', (error) => log.push(`[pageerror, second tab] ${error.message}`));
    await other.goto(`${base}/?${query}`);
    await waitRunning(other);
    const otherSaw = await read(other, 'C:/eka2l1test/save.dat');
    const elsewhere = await other.evaluate(() => window.eka2l1Page.savesElsewhere);
    const holder = await page.evaluate(() => window.eka2l1Page.savesElsewhere);
    await write(other, 'C:/eka2l1test/other.dat', 'from the second tab');
    const marker2 = `saved-${Date.now()}`;
    await write(page, 'C:/eka2l1test/save.dat', marker2);
    await other.close();
    await page.reload();
    await waitRunning(page);
    const afterTwo = await read(page, 'C:/eka2l1test/save.dat');
    const otherKept = await read(page, 'C:/eka2l1test/other.dat');
    await context.close();

    const twoTabs = otherSaw === marker && elsewhere === true && holder === false && afterTwo === marker2 && otherKept.startsWith('error');
    return { pass: back === marker && requested.length === 0 && interrupted.startsWith('runs') && twoTabs, firstVisitMs: first.ms, reloadDuringFirstSave: interrupted, reloadMs: Date.now() - t0 - 0, restoreToRunningMs: second.ms,
      saveFileRestored: back === marker, downloadsOnReload: requested.length,
      secondTab: twoTabs ? 'reads the saves, keeps none, leaves the first tab\'s' : `saw ${otherSaw}, elsewhere ${elsewhere}, first tab elsewhere ${holder}, first tab's save after reload ${afterTwo === marker2 ? 'kept' : afterTwo}, second tab's ${otherKept}`,
      errors: log.length };
  },

  async session(browser, name) {
    const { context, page, log } = await open(browser);
    await waitRunning(page);
    await sleep(4000);
    const heapStart = (await state(page)).stats.heapMB;

    // Pause button.
    await page.click('#btn-pause');
    await sleep(800);
    const whilePaused = await framesAdvance(page, 2000);
    await page.click('#btn-pause');
    const afterResume = await framesAdvance(page, 2500);

    // Hidden tab: the page pauses by itself and resumes when shown again.
    const setVisibility = (value) => page.evaluate((v) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => v === 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    }, value);
    await setVisibility('hidden');
    await sleep(800);
    const whileHidden = await framesAdvance(page, 2000);
    await setVisibility('visible');
    const afterShown = await framesAdvance(page, 2500);

    // Restart the game three times.
    const restarts = [];
    for (let i = 0; i < 3; i++) {
      const t0 = Date.now();
      await page.click('#btn-menu');
      await page.click('#m-restart');
      await page.waitForFunction(() => window.eka2l1Page.app && document.getElementById('status').textContent === window.eka2l1Page.app.name, null, { timeout: 60000 });
      await sleep(3000);
      restarts.push({ ms: Date.now() - t0 - 3000, advancing: await framesAdvance(page, 2000) });
    }
    await guestShot(page, path.join(outDir, `${name}-session-guest.png`));
    const heapEnd = (await state(page)).stats.heapMB;
    await context.close();

    const pass = whilePaused === 0 && afterResume > 0 && whileHidden === 0 && afterShown > 0 && restarts.every((r) => r.advancing > 0);
    return { pass, framesWhilePaused: whilePaused, framesAfterResume: afterResume, framesWhileHidden: whileHidden, framesAfterShown: afterShown,
      restarts: restarts.map((r) => `${r.ms} ms/${r.advancing}f`).join(', '), heapStartMB: Math.round(heapStart), heapAfter3RestartsMB: Math.round(heapEnd), errors: log.length };
  },

  async gamepad(browser, name) {
    // Playwright cannot plug in a controller, so the Gamepad API is replaced by
    // one the test steers. Everything downstream of navigator.getGamepads() is
    // the page's real code.
    const init = () => {
      const pad = { id: 'Test pad (STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: 0,
        axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })) };
      window.__pad = pad;
      window.__padButton = (index, down) => { pad.buttons[index] = { pressed: down, touched: down, value: down ? 1 : 0 }; pad.timestamp = performance.now(); };
      window.__padAxis = (index, value) => { pad.axes[index] = value; pad.timestamp = performance.now(); };
      Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => [pad, null, null, null] });
    };
    const { context, page, log } = await open(browser, { init });
    await waitRunning(page);

    const BUTTON = { ok: 0, up: 12, down: 13, left: 14, right: 15 };
    const press = async (key, hold = 120) => {
      await page.evaluate(([b, d]) => window.__padButton(b, d), [BUTTON[key], true]);
      await sleep(hold);
      await page.evaluate(([b, d]) => window.__padButton(b, d), [BUTTON[key], false]);
    };
    await toGameplay(press);

    // Turn with the left stick rather than the d-pad.
    const perf = await measure(page, 8, (down) => page.evaluate((v) => window.__padAxis(0, v), down ? -1 : 0));
    const s = await state(page);
    const pads = await page.evaluate(() => window.eka2l1Page.gamepads || 0);
    await guestShot(page, path.join(outDir, `${name}-gamepad-guest.png`));
    await context.close();
    return { pass: pads === 1 && s.keysSent >= 40 && perf.fps >= 15, gamepadsDetected: pads, keyTransitions: s.keysSent, fpsTurningWithStick: perf.fps, errors: log.length };
  },

  async touch(browser, name, device) {
    const { context, page, log } = await open(browser, { device, url: `${base}/?${query}&touch=1` });
    await waitRunning(page);

    // Layout: the picture and both control clusters are on screen, nothing
    // overlaps the picture, and the page does not scroll. Measured as the
    // page is (an N-Gage game) and again with the N-Gage 2.0 phone's game
    // keys A and B shown (body.phone), which add a row on the right.
    const measureLayout = () => page.evaluate(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right, b: r.bottom }; };
      const vw = window.innerWidth, vh = window.innerHeight;
      const inside = (r) => r.w > 0 && r.h > 0 && r.x >= -1 && r.y >= -1 && r.r <= vw + 1 && r.b <= vh + 1;
      const overlap = (a, b) => a.x < b.r - 1 && b.x < a.r - 1 && a.y < b.b - 1 && b.y < a.b - 1;
      const stage = box(document.getElementById('stage'));
      // The drawn picture is letterboxed inside the stage.
      const scale = Math.min(stage.w / 176, stage.h / 208);
      const picture = { w: 176 * scale, h: 208 * scale };
      picture.x = stage.x + (stage.w - picture.w) / 2; picture.y = stage.y + (stage.h - picture.h) / 2;
      picture.r = picture.x + picture.w; picture.b = picture.y + picture.h;
      // Controls the page does not show (the game keys of the other platform) do not count.
      const controls = [...document.querySelectorAll('.pad .key, #dpad')].filter((el) => getComputedStyle(el).display !== 'none' && el.offsetParent !== null).map(box);
      return {
        viewport: `${vw}x${vh}`,
        picture: `${Math.round(picture.w)}x${Math.round(picture.h)}`,
        scale: Number(scale.toFixed(2)),
        controlsVisible: controls.every(inside),
        controlsClearOfPicture: controls.every((c) => !overlap(c, picture)),
        smallestControl: Math.round(Math.min(...controls.map((c) => Math.min(c.w, c.h)))),
        scrolls: document.documentElement.scrollHeight > vh + 1 || document.documentElement.scrollWidth > vw + 1,
        touchClass: document.body.classList.contains('touch'),
      };
    });
    const layout = await measureLayout();
    await page.screenshot({ path: path.join(outDir, `${name}-${device}-layout.png`) });
    const wasPhone = await page.evaluate(() => { const was = document.body.classList.contains('phone'); document.body.classList.add('phone'); return was; });
    const phoneLayout = await measureLayout();
    await page.screenshot({ path: path.join(outDir, `${name}-${device}-layout-phone.png`) });
    await page.evaluate((was) => document.body.classList.toggle('phone', was), wasPhone);

    // Drive the game with the on-screen controls through pointer events, the
    // same events a finger produces.
    const pointer = async (selector, type, at = null) => page.evaluate(([sel, t, pos]) => {
      const el = document.querySelector(sel);
      const r = el.getBoundingClientRect();
      const x = r.left + r.width * (pos ? pos[0] : 0.5), y = r.top + r.height * (pos ? pos[1] : 0.5);
      el.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }));
    }, [selector, type, at]);

    const DPAD = { up: [0.5, 0.1], down: [0.5, 0.9], left: [0.1, 0.5], right: [0.9, 0.5] };
    const press = async (key, hold = 120) => {
      if (key === 'ok') {
        await pointer('.pad-left [data-key="ok"]', 'pointerdown');
        await sleep(hold);
        await pointer('.pad-left [data-key="ok"]', 'pointerup');
      } else {
        await pointer('#dpad', 'pointerdown', DPAD[key]);
        await sleep(hold);
        await pointer('#dpad', 'pointerup', DPAD[key]);
      }
    };

    // One real tap first, through the browser's own touch input, where the
    // profile has a touch screen.
    let realTap = 'not available';
    if (DEVICES[device].hasTouch) {
      const before = (await state(page)).keysSent;
      await page.locator('.pad-left [data-key="ok"]').tap();
      await sleep(300);
      realTap = (await state(page)).keysSent - before >= 2 ? 'delivered' : 'lost';
    }

    await toGameplay(press);
    const perf = await measure(page, 8, (down) => pointer('#dpad', down ? 'pointerdown' : 'pointerup', DPAD.left));
    await page.screenshot({ path: path.join(outDir, `${name}-${device}-gameplay.png`) });
    await context.close();

    const fits = (l) => l.controlsVisible && l.controlsClearOfPicture && !l.scrolls && l.touchClass && l.smallestControl >= 40 && l.scale >= 1;
    const phone = { controlsVisible: phoneLayout.controlsVisible, controlsClearOfPicture: phoneLayout.controlsClearOfPicture,
      smallestControl: phoneLayout.smallestControl, scrolls: phoneLayout.scrolls, scale: phoneLayout.scale };
    return { pass: fits(layout) && fits(phoneLayout) && perf.fps >= 15 && realTap !== 'lost', ...layout, phone, realTap, fpsTurning: perf.fps, heapMB: perf.heapMB, errors: log.length };
  },

  async controls(browser, name) {
    const init = () => {
      const pad = { id: 'Test pad (STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: 0,
        axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })) };
      window.__padButton = (index, down) => { pad.buttons[index] = { pressed: down, touched: down, value: down ? 1 : 0 }; };
      Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => [pad, null, null, null] });
    };
    const { context, page, log } = await open(browser, { init });
    await waitRunning(page);

    // Record every key the emulator is sent, by scan code.
    await page.evaluate(() => {
      window.__sent = [];
      const original = window.eka2l1.key.bind(window.eka2l1);
      window.eka2l1.key = (scancode, down) => { window.__sent.push([scancode, down]); original(scancode, down); };
    });
    const sentBy = async (code) => {
      await page.evaluate(() => { window.__sent.length = 0; });
      await page.keyboard.down(code); await sleep(80); await page.keyboard.up(code); await sleep(80);
      return page.evaluate(() => window.__sent.map(([scancode, down]) => `${scancode.toString(16)}${down ? '+' : '-'}`).join(' '));
    };
    const openControls = async () => { await page.click('#btn-menu'); await page.click('#m-controls'); };
    const closeDialog = (id) => page.evaluate((d) => document.getElementById(d).close(), id);

    // The game's own layout is chosen automatically: W walks, A strafes.
    await openControls();
    const layout = await page.evaluate(() => document.querySelector('#profile-select option:checked').textContent);
    const rows = await page.evaluate(() => document.querySelectorAll('#bindings tbody tr').length);
    const actions = await page.evaluate(() => [...document.querySelectorAll('#bindings tbody tr td:nth-child(2)')].map((td) => td.textContent).filter(Boolean).length);
    await closeDialog('controls');
    const w = await sentBy('KeyW');
    const a = await sentBy('KeyA');

    // Bind P to OK by keyboard, use it, then remove it.
    const before = await sentBy('KeyP');
    await openControls();
    await page.click('#bindings .chip.add[data-device="keyboard"][data-key="ok"]');
    await page.keyboard.press('KeyP');
    await page.waitForSelector('#bindings .chip[data-device="keyboard"][data-key="ok"][data-input="KeyP"]');
    await closeDialog('controls');
    const bound = await sentBy('KeyP');

    // The binding is remembered across a reload.
    await page.reload();
    await waitRunning(page);
    await page.evaluate(() => {
      window.__sent = [];
      const original = window.eka2l1.key.bind(window.eka2l1);
      window.eka2l1.key = (scancode, down) => { window.__sent.push([scancode, down]); original(scancode, down); };
    });
    const afterReload = await sentBy('KeyP');

    // Bind a gamepad button (R3) to the map key.
    await openControls();
    await page.click('#bindings .chip.add[data-device="gamepad"][data-key="9"]');
    await sleep(200);
    await page.evaluate(() => window.__padButton(11, true));
    await page.waitForSelector('#bindings .chip[data-device="gamepad"][data-key="9"][data-input="b11"]');
    await page.evaluate(() => window.__padButton(11, false));
    const padLabel = await page.evaluate(() => document.querySelector('#bindings .chip[data-device="gamepad"][data-key="9"][data-input="b11"]').textContent);

    // Reset returns the layout to its defaults.
    await page.click('#controls-reset');
    const resetHint = await page.evaluate(() => document.getElementById('controls-hint').textContent);
    await closeDialog('controls');
    const afterReset = await sentBy('KeyP');

    // The guide lists the game's actions.
    await page.click('#btn-menu'); await page.click('#m-guide');
    const guide = await page.evaluate(() => document.getElementById('guide-body').textContent);
    await context.close();

    const pass = /Shadowkey/.test(layout) && rows === 20 && actions >= 17 && w === '10+ 10-' && a === '34+ 34-'
      && before === '' && bound === 'a7+ a7-' && afterReload === 'a7+ a7-' && padLabel === 'R3' && /defaults/.test(resetHint)
      && afterReset === '' && /Move forward/.test(guide) && /Side step left/.test(guide);
    return { pass, layout, rows, actionsListed: actions, keyW: w, keyA: a, pBefore: before || 'nothing', pBound: bound, pAfterReload: afterReload,
      gamepadBinding: padLabel, pAfterReset: afterReset || 'nothing', guideHasActions: /Move forward/.test(guide), errors: log.length };
  },

  async display(browser, name) {
    // "Match the display, always in full" is chosen before the page loads, as
    // a visitor would have chosen it on an earlier visit: this part is about
    // the filters and the sizes as they are chosen, and on a machine busy
    // with other work a heavy filter makes the page lower the picture by
    // itself halfway through (its picture step: shell/adapt.js in the fork),
    // which is tried by itself further down.
    const inFull = () => {
      // Also run on the blank page a test starts from, which has no storage.
      if (!location.protocol.startsWith('http')) return;
      if (!localStorage.getItem('eka2l1.settings.v1')) localStorage.setItem('eka2l1.settings.v1', JSON.stringify({ display: { resolution: 'full' } }));
    };
    const { context, page, log } = await open(browser, { init: inFull });
    await waitRunning(page);
    await page.mouse.click(5, 5);
    await toGameplay(keyboardPress(page)); // a still scene, redrawn every frame

    const shot = async () => PNG.sync.read(await page.locator('#canvas').screenshot());
    const brightness = (png) => { let sum = 0; for (let i = 0; i < png.data.length; i += 4) sum += png.data[i] + png.data[i + 1] + png.data[i + 2]; return sum / (png.data.length / 4) / 3; };
    const difference = (x, y) => { let sum = 0; const n = Math.min(x.data.length, y.data.length); for (let i = 0; i < n; i += 4) sum += Math.abs(x.data[i] - y.data[i]) + Math.abs(x.data[i + 1] - y.data[i + 1]) + Math.abs(x.data[i + 2] - y.data[i + 2]); return sum / (n / 4) / 3; };

    await page.click('#btn-menu'); await page.click('#m-display');
    // No catalogue here, so no enhancement profile: its settings are not shown.
    const bare = await page.evaluate(() => ({ hidden: document.getElementById('enhance-settings').hidden, state: window.eka2l1Page.enhance }));
    const filters = await page.evaluate(() => [...document.querySelectorAll('#filter-select option')].map((option) => option.value));
    const resolutions = await page.evaluate(() => [...document.querySelectorAll('#resolution-select option')].map((option) => option.value));

    // Every filter, at the resolution that matches the display.
    await page.selectOption('#resolution-select', 'full');
    const results = {};
    let reference = null;
    let smooth = null;
    let previous = null;
    const failed = [];
    // At a whole-number scale "Sharp pixels, evened" is sharp pixels.
    const evenScale = await page.evaluate(() => Number.isInteger(window.eka2l1Page.surface.width / 176));
    for (const filter of filters) {
      await page.selectOption('#filter-select', filter);
      await page.evaluate(() => document.getElementById('display').close());
      await sleep(1500);
      const png = await shot();
      if (filter === 'nearest') reference = png;
      if (filter === 'linear') smooth = png;
      const lit = brightness(png);
      const diff = reference && filter !== 'nearest' ? difference(reference, png) : 0;
      // A shader that failed to compile falls back to plain smoothing, so a
      // shader filter must differ from that too.
      const versusSmooth = smooth && filter !== 'linear' && filter !== 'nearest' ? difference(smooth, png) : 1;
      results[filter] = `${lit.toFixed(0)}/${diff.toFixed(1)}/${versusSmooth.toFixed(2)}`;
      // A shader that does not compile leaves the one before it in place.
      const versusPrevious = previous ? difference(previous, png) : 1;
      previous = png;
      if (lit < 15 || (filter !== 'nearest' && diff < 0.05 && !(filter === 'sharp_bilinear' && evenScale)) || versusSmooth < 0.02 || versusPrevious < 0.02) failed.push(filter);
      if (filter === 'fsr' || filter === 'fsr_sharp' || filter === 'nearest') fs.writeFileSync(path.join(outDir, `${name}-display-${filter}.png`), PNG.sync.write(png));
      await page.click('#btn-menu'); await page.click('#m-display');
    }

    // Speed with the heaviest filter at display resolution.
    await page.selectOption('#filter-select', 'fsr_sharp');
    await page.evaluate(() => document.getElementById('display').close());
    const heavy = await measure(page, 8, (down) => (down ? page.keyboard.down('ArrowLeft') : page.keyboard.up('ArrowLeft')));
    await page.click('#btn-menu'); await page.click('#m-display');

    // Each resolution resizes the canvas.
    const sizes = {};
    let sizesOk = true;
    for (const resolution of resolutions) {
      await page.selectOption('#resolution-select', resolution);
      await sleep(900);
      const size = await page.evaluate(() => ({ want: window.eka2l1Page.surface, got: [document.getElementById('canvas').width, document.getElementById('canvas').height] }));
      sizes[resolution] = `${size.got[0]}x${size.got[1]}`;
      if (size.got[0] !== size.want.width || size.got[1] !== size.want.height) sizesOk = false;
      if (/^\d+$/.test(resolution) && size.got[0] !== 176 * Number(resolution)) sizesOk = false;
    }
    // On a device the page leaves alone, "Match the display" and "always in full" are one size.
    if (!resolutions.includes('full') || !(await page.evaluate(() => window.eka2l1Page.adapt.canvas.on)) && sizes.auto !== sizes.full) sizesOk = false;

    // The largest whole multiple, with sharp pixels: the page shows the canvas
    // pixel for pixel, so every game pixel is a square block of one size.
    await page.selectOption('#filter-select', 'nearest');
    await page.selectOption('#resolution-select', 'fit');
    await page.evaluate(() => document.getElementById('display').close());
    await sleep(1500);
    const whole = await page.evaluate(() => {
      const element = document.getElementById('canvas');
      const box = element.getBoundingClientRect();
      const ratio = window.devicePixelRatio;
      return { multiple: element.width / 176, rows: element.height / 208, shown: [box.width * ratio, box.height * ratio], backing: [element.width, element.height] };
    });
    const blocks = evenBlocks(await shot(), whole.multiple);
    sizes.fitShown = `${whole.multiple}x, shown ${whole.shown.map((n) => Number(n.toFixed(2))).join('x')}, even blocks ${blocks}`;
    if (!(Number.isInteger(whole.multiple) && whole.multiple >= 1 && whole.rows === whole.multiple
      && Math.abs(whole.shown[0] - whole.backing[0]) < 0.01 && Math.abs(whole.shown[1] - whole.backing[1]) < 0.01 && blocks === 1)) sizesOk = false;
    await page.click('#btn-menu'); await page.click('#m-display');

    // The picture step of a slow device (the fork's shell/adapt.js), taken
    // here by hand: with sharp pixels the canvas has the game's own size and
    // the browser enlarges it, and what the screen shows must be the picture
    // the full canvas shows. The game redraws its scene all the time, so two
    // pictures of the page are never of one frame: each canvas is compared,
    // with the emulator paused, with the emulator's own screenshot of that
    // frame enlarged as sharp pixels are.
    const unlikeGuest = async () => {
      await page.evaluate(() => window.eka2l1.pause());
      await sleep(600); // the last frame the game drew reaches the page
      const shown = await shot();
      const guest = PNG.sync.read(Buffer.from(await page.evaluate(async () => Array.from((await window.eka2l1.request('GET', '/v1/screenshot')).body))));
      await page.evaluate(() => window.eka2l1.resume());
      let sum = 0;
      for (let y = 0; y < shown.height; y++) {
        const from = Math.min(guest.height - 1, Math.floor(((y + 0.5) * guest.height) / shown.height));
        for (let x = 0; x < shown.width; x++) {
          const at = (y * shown.width + x) * 4;
          const source = (from * guest.width + Math.min(guest.width - 1, Math.floor(((x + 0.5) * guest.width) / shown.width))) * 4;
          for (let c = 0; c < 3; c++) sum += Math.abs(shown.data[at + c] - guest.data[source + c]);
        }
      }
      return { shown, differs: sum / (shown.width * shown.height) / 3 };
    };
    // Takes or drops the step as the page's watcher would, and has the page
    // apply its display again (any change in the dialog does). The dialog is
    // open before and after. Resolves to what "Resolution" then says.
    const step = async (canvas) => {
      await page.evaluate((state) => { window.eka2l1Page.adapt.canvas = state; }, canvas);
      await page.selectOption('#fill-select', 'stretch');
      await page.selectOption('#fill-select', 'none');
      const hint = await page.evaluate(() => document.getElementById('resolution-hint').textContent);
      await page.evaluate(() => document.getElementById('display').close());
      await sleep(1500);
      const picture = await unlikeGuest();
      const size = await page.evaluate(() => [document.getElementById('canvas').width, document.getElementById('canvas').height]);
      await page.click('#btn-menu'); await page.click('#m-display');
      return { hint, picture, size };
    };
    // What the page itself decided for this browser (on software rendering
    // the step is on from the start) is put back afterwards.
    const ownStep = await page.evaluate(() => ({ ...window.eka2l1Page.adapt.canvas }));
    await page.selectOption('#resolution-select', 'auto');
    const { picture: fullPicture, size: fullSize } = await step({ on: false, why: null, seen: 0 });
    const { hint: loweredHint, picture: loweredPicture, size: loweredSize } = await step({ on: true, why: 'graphics', seen: 2 });
    const sameBox = fullPicture.shown.width === loweredPicture.shown.width && fullPicture.shown.height === loweredPicture.shown.height;
    fs.writeFileSync(path.join(outDir, `${name}-display-lowered.png`), PNG.sync.write(loweredPicture.shown));
    await page.evaluate((state) => { window.eka2l1Page.adapt.canvas = state; }, ownStep);
    // The same picture in the same place: no further from the game's own
    // than the full canvas is, give or take the columns and rows that fall
    // on the other side of a game pixel's edge (half of 255ths a channel on
    // average, and never more than 2).
    const loweredOk = loweredSize[0] === 176 && loweredSize[1] === 208 && fullSize[0] > 176 && sameBox
      && loweredPicture.differs <= fullPicture.differs + 0.5 && loweredPicture.differs < 2
      && /^Chosen for this device: drawing the picture was holding the game back/.test(loweredHint) && /With "Sharp pixels" the picture on the screen is the same/.test(loweredHint);

    // The choice is kept for the next visit.
    await page.selectOption('#filter-select', 'fsr');
    await page.selectOption('#resolution-select', '4');
    await page.reload();
    await waitRunning(page);
    await sleep(1500);
    const kept = await page.evaluate(() => window.eka2l1Page.surface);
    await page.evaluate(() => { localStorage.removeItem('eka2l1.settings.v1'); });
    await context.close();

    // 3D resolution: two settings that exist only for a game whose catalogue
    // entry names an enhancement profile. The game of this suite has none and
    // the bare player has no catalogue, so the page is given one here: its
    // config.json, the index, an entry for the running game and the profile
    // are answered by this test. The profile names a program that does not
    // exist, so the emulator, which is the real one, takes it and hooks
    // nothing. What the page then does with the emulator's answers is what a
    // site's page does.
    const entry = { slug: 'suite-game', title: 'Suite game', uid: '0x101FD3F6', variantOf: null, status: 'ingame',
      enhance: { engine: 'suite', status: 'experimental', note: 'A note from the suite.' } };
    const catalogue = {
      'index.json': { games: [entry] },
      'games/suite-game.json': entry,
      'enhance/suite.json': { engine: 'suite', images: [{ name: 'no-such-program.app', hash: '0x00000000', hooks: [{ at: '0x0', do: 'begin' }] }] },
      'assets.json': {},
    };
    const site = await open(browser, { url: 'about:blank' });
    const json = (route, value) => route.fulfill({ status: value ? 200 : 404, contentType: 'application/json', body: JSON.stringify(value || {}) });
    await site.page.route('**/config.json', (route) => json(route, { catalog: '/suite-catalog/' }));
    await site.page.route('**/suite-catalog/**', (route) => json(route, catalogue[new URL(route.request().url()).pathname.replace('/suite-catalog/', '')]));
    await site.page.goto(`${base}/?${query}`);
    await waitRunning(site.page);
    const settled = () => site.page.waitForFunction(() => window.eka2l1Page.enhance && window.eka2l1Page.enhance.state !== 'loading', null, { timeout: 30000 });
    await settled();

    // Every request the page makes about it from here on.
    await site.page.evaluate(() => {
      window.__enhance = [];
      const original = window.eka2l1.request.bind(window.eka2l1);
      window.eka2l1.request = async (method, target, body = null) => {
        const said = `${method} ${target}${method === 'PATCH' ? ` ${JSON.stringify(body)}` : ''}`;
        let response;
        try {
          response = await original(method, target, body);
        } catch (error) {
          if (target.startsWith('/v1/enhance')) window.__enhance.push(`${said} (failed: ${error.message})`);
          throw error;
        }
        // A change refused as busy is asked again by the page: it counts once, when taken.
        if (target.startsWith('/v1/enhance') && response.status !== 409) window.__enhance.push(said);
        return response;
      };
    });
    const sent = () => site.page.evaluate(() => window.__enhance.splice(0).join(' | '));
    const offered = () => site.page.evaluate(() => ({
      shown: !document.getElementById('enhance-settings').hidden,
      beta: !document.getElementById('enhance-beta').hidden,
      scale: document.getElementById('enhance-select').value,
      filter: document.getElementById('enhance-filter-select').value,
      flat: document.getElementById('enhance-flat-select').value,
      flats: [...document.querySelectorAll('#enhance-flat-select option')].map((option) => option.value).join(','),
      scales: [...document.querySelectorAll('#enhance-select option')].map((option) => option.value).join(','),
      filters: [...document.querySelectorAll('#enhance-filter-select option')].map((option) => option.value).join(','),
      note: document.getElementById('enhance-note').textContent,
      notice: document.getElementById('enhance-state').textContent,
    }));
    const emulator = await site.page.evaluate(async () => {
      const response = await window.eka2l1.request('GET', '/v1/enhance');
      const status = response.ok ? response.json() : {};
      return { http: response.status, available: status.available, engine: status.engine, active: status.active, layer: status.scale !== undefined };
    });

    await site.page.click('#btn-menu'); await site.page.click('#m-display');
    await sleep(500);
    const first = await offered();
    await sent(); // what the page asked so far, the dialog's own question included
    await site.page.selectOption('#enhance-select', '4');
    await sleep(500);
    const chose4 = await sent();
    await site.page.selectOption('#enhance-filter-select', 'linear');
    await sleep(500);
    const choseSmooth = await sent();
    await site.page.selectOption('#enhance-flat-select', 'sharp');
    await sleep(500);
    const choseSharpFlat = await sent();
    await site.page.locator('#display').screenshot({ path: path.join(outDir, `${name}-display-3d.png`) });

    // Kept for the next visit, and sent to the emulator again there.
    await site.page.reload();
    await waitRunning(site.page);
    await settled();
    await site.page.click('#btn-menu'); await site.page.click('#m-display');
    await sleep(500);
    const again = await offered();
    const againSent = await site.page.evaluate(() => JSON.stringify(window.eka2l1Page.enhance.sent));
    await site.page.evaluate(() => document.getElementById('display').close());

    // An emulator from before these routes existed answers 404: the page
    // carries on and says so.
    await site.page.evaluate(() => {
      const original = window.eka2l1.request.bind(window.eka2l1);
      window.eka2l1.request = (method, target, body = null) => (target.startsWith('/v1/enhance')
        ? Promise.resolve({ ok: false, status: 404, type: 'application/json', text: () => '{}', json: () => ({}) }) : original(method, target, body));
    });
    await site.page.evaluate(() => window.eka2l1Page.restart());
    await waitRunning(site.page);
    await site.page.waitForFunction(() => window.eka2l1Page.enhance && window.eka2l1Page.enhance.launch === 2 && window.eka2l1Page.enhance.state !== 'loading', null, { timeout: 30000 });
    await site.page.click('#btn-menu'); await site.page.click('#m-display');
    await sleep(500);
    const without = await offered();
    const withoutAdvances = await framesAdvance(site.page);
    await site.page.evaluate(() => { localStorage.removeItem('eka2l1.settings.v1'); });
    await site.context.close();

    // The speed mode: for a game whose entry allows it ("speed": true) the
    // setting also offers the game's own size drawn by the graphics card, and
    // its default is "Automatic": the page switches that on by itself when
    // the diagnostics say the device sets the game's pace, unless the picture
    // is drawn without a graphics card. The diagnostics' answer is made up
    // here (a fast machine has no such finding); what the page does with it
    // is the page's own.
    const speedEntry = { ...entry, enhance: { ...entry.enhance, speed: true } };
    const speedCatalogue = { ...catalogue, 'index.json': { games: [speedEntry] }, 'games/suite-game.json': speedEntry };
    // In full, as the first page: this part is about the speed mode, and on a
    // busy machine the page would take its picture step first.
    const speedy = await open(browser, { url: 'about:blank', init: inFull });
    await speedy.page.route('**/config.json', (route) => json(route, { catalog: '/suite-catalog/' }));
    await speedy.page.route('**/suite-catalog/**', (route) => json(route, speedCatalogue[new URL(route.request().url()).pathname.replace('/suite-catalog/', '')]));
    await speedy.page.goto(`${base}/?${query}`);
    await waitRunning(speedy.page);
    await speedy.page.waitForFunction(() => window.eka2l1Page.enhance && window.eka2l1Page.enhance.state !== 'loading', null, { timeout: 30000 });
    // The suite's profile hooks nothing, and the page does not switch the
    // mode on by itself for a copy of the game the profile does not know
    // (`active: false`). So the emulator's answers are passed on as those of
    // one whose profile fits.
    await speedy.page.evaluate(() => {
      window.__enhance = [];
      // Requests about the enhancement that have not been answered yet, for
      // the test's word on a page that did not switch the mode on.
      window.__waiting = new Map();
      let asked = 0;
      const original = window.eka2l1.request.bind(window.eka2l1);
      window.eka2l1.request = async (method, target, body = null) => {
        const id = ++asked;
        if (target.startsWith('/v1/enhance')) window.__waiting.set(id, { what: `${method} ${target}`, since: performance.now() });
        const response = await original(method, target, body).finally(() => window.__waiting.delete(id));
        // What the emulator refused: a "busy" here is a request the page sent
        // while another was in flight, which the page must ask again.
        if (!response.ok && method !== 'GET') (window.__refused = window.__refused || []).push(`${method} ${target} ${response.status}`);
        // What the emulator took: a change it refused is asked again by the page, and counts once.
        if (response.ok && method === 'PATCH' && target.startsWith('/v1/enhance')) window.__enhance.push(JSON.stringify(body));
        if (!target.startsWith('/v1/enhance') || !response.ok) return response;
        const answer = { ...response.json(), active: true };
        return { ok: true, status: response.status, type: response.type, body: response.body, text: () => JSON.stringify(answer), json: () => answer };
      };
    });
    const speedSent = () => speedy.page.evaluate(() => window.__enhance.splice(0).join(' | '));
    const speedShown = () => speedy.page.evaluate(() => ({
      scale: document.getElementById('enhance-select').value,
      scales: [...document.querySelectorAll('#enhance-select option')].map((option) => `${option.value}=${option.textContent}`).join(','),
      hint: document.getElementById('enhance-hint').textContent,
      note: document.getElementById('enhance-note').textContent,
      flatDisabled: document.getElementById('enhance-flat-select').disabled,
      auto: window.eka2l1Page.enhance.auto.on,
      software: Boolean(window.eka2l1Page.support.webgl && window.eka2l1Page.support.webgl.software),
    }));
    await speedy.page.click('#btn-menu'); await speedy.page.click('#m-display');
    await sleep(500);
    const speedFirst = await speedShown();
    await speedSent();
    await speedy.page.selectOption('#enhance-select', 'speed');
    await sleep(500);
    const choseSpeed = await speedSent();
    const speedChosen = await speedShown();
    const speedAnswer = await speedy.page.evaluate(async () => (await window.eka2l1.request('GET', '/v1/enhance')).json().scale);
    await speedy.page.selectOption('#enhance-select', 'off');
    await sleep(500);
    const choseAutomatic = await speedSent();

    // Now the device "sets the pace": the speed section of the page's
    // diagnostics is made to say so. After two looks ten seconds apart the
    // page switches the speed mode on by itself, where a graphics card draws.
    await speedy.page.evaluate(() => {
      const speed = window.eka2l1Page.diag.sections.find((section) => section.id === 'speed');
      const collect = speed.collect.bind(speed);
      speed.collect = (ctx) => ({ ...(collect(ctx) || {}), pace: 'device', seconds: 30 });
      speed.findings = () => [{ code: 'cpu-bound', level: 'warn', title: 'This device holds the game back.', detail: 'Made up by the suite.', advice: '' }];
    });
    const switched = await speedy.page.waitForFunction(() => window.eka2l1Page.enhance.auto.on, null, { timeout: 40000 }).then(() => true, () => false);
    // When it did not: what the page's decision saw, as its own look reads it.
    const speedRefused = await speedy.page.evaluate(() => window.__refused || []).catch(() => []);
    const speedWhy = switched ? '' : await speedy.page.evaluate(async () => {
      const p = window.eka2l1Page;
      const { adaptFacts } = await import('./adapt.js');
      const { checkedFindings } = await import('./diag/core.js');
      const { SPEED_MODE } = await import('./speedmode.js');
      const ctx = p.diag.context();
      const sections = [];
      for (const section of p.diag.sections) {
        if (!SPEED_MODE.sections.includes(section.id) || !section.collect) continue;
        const data = await section.collect(ctx);
        if (data !== null && data !== undefined) sections.push({ id: section.id, data, findings: checkedFindings(section, data) });
      }
      // The page's own last look is in watch.facts; this is the same worked out
      // now, with the page's settings (the canvas is in full here).
      const stored = JSON.parse(localStorage.getItem('eka2l1.settings.v1') || '{}').display || {};
      const display = { resolution: stored.resolution, enhance: document.getElementById('enhance-select').value, filter: stored.filter, layer: 0 };
      const facts = adaptFacts({ adapt: p.adapt, enhance: p.enhance, support: p.support, collected: { sections, findings: sections.flatMap((entry) => entry.findings) }, display, lowerable: false });
      return JSON.stringify({ auto: p.enhance.auto, state: p.enhance.state, active: p.enhance.answer && p.enhance.answer.active, paused: p.paused, ended: Boolean(p.ended), hidden: document.hidden,
        rest: p.adapt.rest, measured: facts.measured, fps: facts.fps, speedOpen: facts.speedOpen, speed: facts.speed, watch: p.adapt.watch || null,
        waiting: [...window.__waiting.values()].map((item) => `${item.what} for ${Math.round((performance.now() - item.since) / 1000)} s`) });
    }).catch((error) => `could not be read: ${error.message}`);
    await sleep(1000);
    const autoSent = await speedSent();
    const speedAuto = await speedShown();
    const autoAdvances = await framesAdvance(speedy.page);
    // And the visitor switches it off.
    await speedy.page.selectOption('#enhance-select', 'never');
    await sleep(500);
    const choseNever = await speedSent();
    const speedNever = await speedShown();
    await speedy.page.locator('#display').screenshot({ path: path.join(outDir, `${name}-display-speed.png`) });
    await speedy.page.evaluate(() => { localStorage.removeItem('eka2l1.settings.v1'); });
    await speedy.context.close();

    // What the page chooses by itself for a device. Its two sources before a
    // game runs are made up here, as a browser would give them: the device
    // test is a worker, whose script this test answers (a result of so many
    // million steps a second), and the renderer's name is what WebGL says.
    // The emulator draws in a worker of its own and is the real one.
    const device = async ({ mips, renderer, speed = false }) => {
      const made = await open(browser, { url: 'about:blank' });
      const worker = `self.onmessage = (event) => { if (event.data && event.data.cmd === 'run') self.postMessage({ ok: true, engine: 'wasm', mips: ${mips}, bestMips: ${mips}, slices: 1, ms: event.data.ms }); };`;
      await made.page.route('**/diag/bench-worker.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: worker,
        headers: { 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' } }));
      await made.page.addInitScript((text) => {
        const real = WebGL2RenderingContext.prototype.getParameter;
        WebGL2RenderingContext.prototype.getParameter = function getParameter(parameter) {
          return parameter === this.RENDERER || parameter === 0x9246 ? text : real.call(this, parameter);
        };
      }, renderer);
      if (speed) {
        await made.page.route('**/config.json', (route) => json(route, { catalog: '/suite-catalog/' }));
        await made.page.route('**/suite-catalog/**', (route) => json(route, speedCatalogue[new URL(route.request().url()).pathname.replace('/suite-catalog/', '')]));
      }
      await made.page.goto(`${base}/?${query}`);
      await waitRunning(made.page);
      await made.page.waitForFunction(() => window.eka2l1Page.adapt && window.eka2l1Page.adapt.device.score !== null, null, { timeout: 30000 });
      return made;
    };
    // What the Display dialog shows of it, and what the page draws on.
    const chosen = async (made) => {
      // The canvas takes the size the page asked for with the next frame the
      // game presents, which on a busy machine drawing in software is a while.
      await made.page.waitForFunction(() => {
        const canvas = document.getElementById('canvas');
        const asked = window.eka2l1Page.surface;
        return Boolean(asked) && canvas.width === asked.width && canvas.height === asked.height;
      }, null, { timeout: 20000 }).catch(() => {});
      await made.page.click('#btn-menu'); await made.page.click('#m-display');
      await sleep(300);
      const seen = await made.page.evaluate(() => {
        const p = window.eka2l1Page;
        const canvas = document.getElementById('canvas');
        const stage = document.getElementById('stage').getBoundingClientRect();
        const ratio = window.devicePixelRatio || 1;
        return {
          device: p.adapt.device, step: p.adapt.canvas.on, lowered: Boolean(p.adapt.lowered), canvas: [canvas.width, canvas.height],
          // The canvas "Match the display" has always had: as many screen pixels as the picture takes in the stage.
          full: Math.round(176 * Math.min(Math.floor(stage.width * ratio + 0.01) / 176, Math.floor(stage.height * ratio + 0.01) / 208, 2400 / 208)),
          filter: document.getElementById('filter-select').value, resolution: document.getElementById('resolution-select').value,
          resolutions: [...document.querySelectorAll('#resolution-select option')].map((option) => option.value).join(','),
          fill: document.getElementById('fill-select').value, hint: document.getElementById('resolution-hint').textContent,
          software: Boolean(p.support.webgl.software),
          // What is kept for the next visit: the visitor's choices, never what the page chose by itself.
          stored: (() => {
            const display = JSON.parse(localStorage.getItem('eka2l1.settings.v1') || '{}').display;
            return display ? `${display.filter} ${display.resolution} ${display.enhance}` : 'nothing';
          })(),
        };
      });
      await made.page.evaluate(() => document.getElementById('display').close());
      return seen;
    };
    const choose = async (made, select, value) => {
      await made.page.click('#btn-menu'); await made.page.click('#m-display');
      await made.page.selectOption(select, value);
      await made.page.evaluate(() => document.getElementById('display').close());
      await sleep(900);
    };
    const chosenFor = /^Chosen for this device: this browser draws without a graphics card/;
    const unchosen = ['nothing', 'nearest auto off'];

    // A fast device with a graphics card: every default is what it always
    // was, nothing is said, and nothing is stored.
    const fast = await device({ mips: 2000, renderer: 'ANGLE (Suite, Made-up Graphics Card, OpenGL ES 3.2)' });
    const fastSeen = await chosen(fast);
    await sleep(SLOW_LOOKS_MS);
    const fastLater = await chosen(fast);
    await fast.context.close();
    const fastOk = !fastSeen.device.slow && !fastSeen.device.software && !fastSeen.software && !fastSeen.step && !fastSeen.lowered
      && fastSeen.filter === 'nearest' && fastSeen.resolution === 'auto' && fastSeen.fill === 'none' && fastSeen.resolutions === 'auto,fit,1,2,3,4,6'
      && fastSeen.canvas[0] === fastSeen.full && fastSeen.canvas[0] > 176 && !/Chosen for this device/.test(fastSeen.hint) && unchosen.includes(fastSeen.stored)
      && !fastLater.step && fastLater.canvas[0] === fastSeen.canvas[0] && !/Chosen for this device/.test(fastLater.hint)
      && !fast.log.some((line) => line.startsWith('[pageerror]'));

    // A slow device without a graphics card: the picture is drawn at the
    // game's own size from the start and the dialog says so; the visitor's
    // filter is kept and gets a canvas of its own size; "always in full"
    // undoes it, and is the visitor's choice from then on.
    const soft = await device({ mips: 80, renderer: 'ANGLE (Suite, Made-up SwiftShader Device, SwiftShader driver)' });
    const softSeen = await chosen(soft);
    await choose(soft, '#filter-select', 'fsr');
    const softFsr = await chosen(soft);
    await choose(soft, '#resolution-select', 'full');
    const softFull = await chosen(soft);
    await choose(soft, '#resolution-select', 'auto');
    await choose(soft, '#filter-select', 'nearest');
    const softAgain = await chosen(soft);
    const softAdvances = await framesAdvance(soft.page);
    // The diagnostics say what was done.
    const softFinding = await soft.page.evaluate(async () => {
      const found = (await window.eka2l1Page.diag.collect()).findings.find((finding) => finding.code === 'adapted-to-device');
      return found ? `${found.level}: ${found.detail}` : 'none';
    });
    await soft.page.locator('#stage').screenshot({ path: path.join(outDir, `${name}-display-device-slow.png`) });
    await soft.page.evaluate(() => { localStorage.removeItem('eka2l1.settings.v1'); });
    await soft.context.close();
    const softOk = softSeen.device.slow && softSeen.device.software && softSeen.step && softSeen.lowered
      && softSeen.filter === 'nearest' && softSeen.resolution === 'auto' && softSeen.resolutions === 'auto,full,fit,1,2,3,4,6'
      && softSeen.canvas[0] === 176 && softSeen.canvas[1] === 208 && chosenFor.test(softSeen.hint) && unchosen.includes(softSeen.stored)
      && softFsr.filter === 'fsr' && softFsr.canvas[0] === 528 && softFsr.canvas[1] === 624 && chosenFor.test(softFsr.hint)
      && softFull.resolution === 'full' && !softFull.lowered && softFull.canvas[0] === softFull.full && softFull.canvas[0] > 528 && !/Chosen for this device/.test(softFull.hint)
      && softAgain.resolution === 'auto' && softAgain.canvas[0] === 176 && softAgain.lowered && softAdvances > 0
      && /^info: This browser draws without a graphics card.*drawn at 176×208/.test(softFinding)
      && !soft.log.some((line) => line.startsWith('[pageerror]'));

    // A slow device with a graphics card and a game that allows the speed
    // mode: on at the page's first look, on the device test's word alone;
    // the picture is left as it is.
    const slow = await device({ mips: 80, renderer: 'ANGLE (Suite, Made-up Graphics Card, OpenGL ES 3.2)', speed: true });
    await slow.page.waitForFunction(() => window.eka2l1Page.enhance && window.eka2l1Page.enhance.state !== 'loading', null, { timeout: 30000 });
    await slow.page.evaluate(() => {
      // As above: the suite's profile hooks nothing, so the emulator's
      // answers are passed on as those of one whose profile fits.
      const original = window.eka2l1.request.bind(window.eka2l1);
      window.eka2l1.request = async (method, target, body = null) => {
        const response = await original(method, target, body);
        if (!target.startsWith('/v1/enhance') || !response.ok) return response;
        const answer = { ...response.json(), active: true };
        return { ok: true, status: response.status, type: response.type, body: response.body, text: () => JSON.stringify(answer), json: () => answer };
      };
    });
    // The step wants half a minute of play measured (its frames are counted
    // again half a minute later), so the first look that can take it comes
    // about 30 seconds into the game.
    const slowSwitched = await slow.page.waitForFunction(() => window.eka2l1Page.enhance.auto.on, null, { timeout: 30000 + SLOW_LOOKS_MS }).then(() => true, () => false);
    const slowSeen = await chosen(slow);
    const slowWhy = await slow.page.evaluate(() => `${window.eka2l1Page.enhance.auto.why}: ${document.getElementById('enhance-hint').textContent.slice(0, 22)}`);
    await slow.page.evaluate(() => { localStorage.removeItem('eka2l1.settings.v1'); });
    await slow.context.close();
    const slowOk = slowSeen.device.slow && !slowSeen.device.software && slowSwitched && slowWhy === 'device-slow: Switched on by itself:'
      && !slowSeen.step && !slowSeen.lowered && slowSeen.canvas[0] === slowSeen.full && slowSeen.resolutions === 'auto,fit,1,2,3,4,6'
      && !slow.log.some((line) => line.startsWith('[pageerror]'));
    const deviceOk = loweredOk && fastOk && softOk && slowOk;

    const patch = (scale) => `{"scale":${scale},"filter":"nearest","flat":"scaler"}`;
    const byItself = /^Switched on by itself/;
    const speedOk = speedFirst.scale === 'off' && speedFirst.auto === false
      && speedFirst.scales === 'off=Automatic,never=Off,speed=Game\'s own size, by the graphics card (faster),2=2×,3=3×,4=4×,auto=Match the display'
      && (speedFirst.software ? /software rendering/.test(speedFirst.hint) : /takes the 3D over/.test(speedFirst.hint))
      && choseSpeed === patch(1) && speedChosen.flatDisabled && /game's own 176×208/.test(speedChosen.hint) && !/^Beta/.test(speedChosen.note)
      && (!emulator.layer || speedAnswer === 1)
      && choseAutomatic === patch(0)
      // On a graphics card it comes on, says so, and the game goes on; without one it never does.
      && (speedFirst.software ? (!switched && autoSent === '' && !speedAuto.auto)
        : (switched && autoSent === patch(1) && speedAuto.auto && speedAuto.scale === 'off' && byItself.test(speedAuto.hint) && autoAdvances > 0))
      && choseNever === (speedFirst.software ? '' : patch(0)) && speedNever.scale === 'never' && !byItself.test(speedNever.hint)
      && !speedy.log.some((line) => line.startsWith('[pageerror]'));

    // The emulator of this build may or may not draw the 3D yet (`scale` in
    // its answer says which); the page has to say which it is.
    const notAvailable = /^Not available in this version/;
    const notice = emulator.layer ? !notAvailable.test(first.notice) : notAvailable.test(first.notice);
    const enhanceOk = bare.hidden && bare.state === null
      && emulator.http === 200 && emulator.available === true && emulator.engine === 'suite'
      && first.shown && first.beta && first.scale === 'off' && first.filter === 'nearest' && first.scales === 'off,2,3,4,auto' && first.filters === 'nearest,linear'
      && first.flat === 'scaler' && first.flats === 'scaler,smooth,sharp'
      && first.note.includes('A note from the suite.') && notice
      && chose4 === 'PATCH /v1/enhance {"scale":4,"filter":"nearest","flat":"scaler"}' && choseSmooth === 'PATCH /v1/enhance {"scale":4,"filter":"linear","flat":"scaler"}'
      && choseSharpFlat === 'PATCH /v1/enhance {"scale":4,"filter":"linear","flat":"sharp"}'
      && again.shown && again.scale === '4' && again.filter === 'linear' && again.flat === 'sharp' && againSent === '{"scale":4,"filter":"linear","flat":"sharp"}'
      && without.shown && without.scale === '4' && notAvailable.test(without.notice) && withoutAdvances > 0
      && !site.log.some((line) => line.startsWith('[pageerror]'));

    const pass = failed.length === 0 && sizesOk && heavy.fps >= 15 && kept.filter === 'fsr' && kept.width === 704 && enhanceOk && speedOk && deviceOk;
    return { pass, filters: filters.length, broken: failed.join(',') || 'none', brightnessVsNearestVsSmooth: JSON.stringify(results), sizes: JSON.stringify(sizes),
      fpsFsrSharp: heavy.fps, graphicsMsFsrSharp: heavy.graphicsMsPerFrame, keptAfterReload: `${kept.filter} ${kept.width}x${kept.height}`,
      enhanceHiddenWithoutProfile: bare.hidden && bare.state === null, enhanceEmulator: JSON.stringify(emulator),
      enhanceOffered: `${first.shown ? 'shown' : 'hidden'}${first.beta ? ', beta' : ''}: ${first.scales} / ${first.filters} / ${first.flats}`, enhanceNotice: first.notice || 'none',
      enhanceSent: `${chose4} | ${choseSmooth} | ${choseSharpFlat}`, enhanceKeptAfterReload: `${again.scale} ${again.filter} ${again.flat}, sent ${againSent}`,
      enhanceWithoutRoutes: `${without.notice || 'no notice'}; game ${withoutAdvances > 0 ? 'runs' : 'stopped'}`, enhanceOk,
      speedOffered: speedFirst.scales, speedSent: `${choseSpeed} | ${choseAutomatic} | by itself: ${autoSent || 'nothing'} | ${choseNever || 'nothing'}`,
      speedByItself: `${speedFirst.software ? 'software rendering' : 'a graphics card'}: ${switched ? 'switched on' : 'stayed off'}; "${speedAuto.hint.slice(0, 60)}"`, speedOk,
      ...(speedWhy ? { speedWhy } : {}),
      speedRefused: speedRefused.join(', ') || 'none',
      loweredPicture: `${loweredSize.join('x')} for ${fullSize.join('x')}; off the game's own picture by ${loweredPicture.differs.toFixed(2)} of 255 (the full canvas: ${fullPicture.differs.toFixed(2)})`, loweredOk,
      deviceFast: `canvas ${fastSeen.canvas.join('x')} (full ${fastSeen.full}), ${fastSeen.filter}, ${fastSeen.resolution} of ${fastSeen.resolutions}; step ${fastSeen.step || fastLater.step ? 'taken' : 'not taken'}`, fastOk,
      deviceSoftware: `canvas ${softSeen.canvas.join('x')}, with fsr ${softFsr.canvas.join('x')}, in full ${softFull.canvas.join('x')}, again ${softAgain.canvas.join('x')}; ${softSeen.resolutions}; finding ${softFinding.slice(0, 60)}`, softOk,
      deviceSlow: `speed mode ${slowSwitched ? 'on' : 'off'} (${slowWhy}), canvas ${slowSeen.canvas.join('x')} (full ${slowSeen.full})`, slowOk,
      errors: log.length + site.log.length + speedy.log.length + fast.log.length + soft.log.length + slow.log.length };
  },

  async urlload(browser, name) {
    // No parameters: the page offers the loader. Type the URLs and press the button.
    const { context, page, log } = await open(browser, { url: `${base}/` });
    await page.waitForSelector('#setup:not([hidden])', { timeout: 60000 });
    const playHidden = await page.evaluate(() => document.getElementById('btn-play').hidden);
    await page.fill('#fw-url', `${base}/local/NGAGE.ROM`);
    await page.fill('#game-url', `${base}/local/shadowkey.zip`);
    const t0 = Date.now();
    await page.click('#btn-load-url');
    await waitRunning(page);
    const loadMs = Date.now() - t0;
    const address = await page.evaluate(() => location.search);
    const linked = address.includes('game=') && address.includes('fw=');

    // The address now starts the game by itself.
    await page.reload();
    const again = await waitRunning(page);

    // A bad URL is reported, and the loader comes back.
    await page.click('#btn-menu'); await page.click('#m-load');
    await page.waitForSelector('#setup:not([hidden])');
    const fwAsked = await page.evaluate(() => !document.getElementById('fw-url-row').hidden);
    await page.fill('#game-url', `${base}/local/missing.zip`);
    await page.click('#btn-load-url');
    await page.waitForFunction(() => document.getElementById('status').classList.contains('error'), null, { timeout: 30000 });
    const badMessage = await page.evaluate(() => document.getElementById('status').textContent);
    const setupBack = await page.evaluate(() => !document.getElementById('setup').hidden);
    await context.close();

    // A site config offers one-click Play.
    const site = await open(browser, { url: 'about:blank' });
    await site.page.route('**/config.json', (route) => route.fulfill({ contentType: 'application/json',
      body: JSON.stringify({ title: 'Shadowkey', fw: '/local/NGAGE.ROM', game: '/local/shadowkey.zip' }) }));
    await site.page.goto(`${base}/`);
    await site.page.waitForSelector('#btn-play:not([hidden])', { timeout: 60000 });
    const playLabel = await site.page.evaluate(() => document.getElementById('btn-play').textContent);
    await site.page.click('#btn-play');
    await waitRunning(site.page);
    const playAdvances = await framesAdvance(site.page);
    await site.context.close();

    const pass = playHidden && linked && again.ms < 30000 && !fwAsked && /download failed \(404\)/.test(badMessage) && setupBack
      && playLabel === 'Play Shadowkey' && playAdvances > 0;
    return { pass, loadMs, addressUpdated: linked, reloadStartsGameMs: again.ms, firmwareAskedAgain: fwAsked, badUrlMessage: badMessage.slice(0, 60),
      loaderReturns: setupBack, playButton: playLabel, playRuns: playAdvances > 0, errors: log.length };
  },

  async saves(browser, name) {
    const { context, page, log } = await open(browser);
    await waitRunning(page);
    await page.mouse.click(5, 5);
    const press = keyboardPress(page);
    await toGameplay(press);

    const SAVE = 'C:/System/Apps/6R51/game00.sav';
    const readSave = () => page.evaluate(async (file) => {
      const res = await window.eka2l1.request('GET', '/v1/files?path=' + encodeURIComponent(file));
      return res.ok ? Array.from(res.body) : null;
    }, SAVE);
    const menuKey = async (code, wait = 700) => { await page.keyboard.down(code); await sleep(120); await page.keyboard.up(code); await sleep(wait); };

    // Save from the game's own menu: menu, Save Game, first slot, dismiss, back.
    const beforeSave = await readSave();
    await menuKey('Backspace', 1500);
    await menuKey('ArrowDown');
    await menuKey('Enter', 1500);
    await menuKey('Enter', 3000);
    await guestShot(page, path.join(outDir, `${name}-saves-guest.png`));
    await menuKey('Enter', 1500);
    await menuKey('Enter', 2000);
    const saved = await readSave();

    // Export through the Saves panel.
    await page.click('#btn-menu'); await page.click('#m-saves');
    await page.waitForSelector('#saves[open]');
    const listed = await page.evaluate(() => [...document.querySelectorAll('#save-list tbody tr td:first-child')].map((td) => td.textContent));
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#saves-export')]);
    const zipPath = path.join(outDir, `${name}-saves-export.zip`);
    await download.saveAs(zipPath);
    const zipList = execFileSync('unzip', ['-Z1', zipPath]).toString().trim().split('\n');
    const zipped = Array.from(execFileSync('unzip', ['-p', zipPath, 'System/Apps/6R51/game00.sav']));

    // Lose the save, then import the export.
    await page.evaluate(async () => {
      for (const file of ['game00.sav', 'current.sav']) {
        await window.eka2l1.request('DELETE', '/v1/files?path=' + encodeURIComponent('C:/System/Apps/6R51/' + file));
      }
    });
    const gone = await readSave();
    await page.setInputFiles('#save-import-file', zipPath);
    await page.waitForFunction(() => /Imported/.test(document.getElementById('saves-status').textContent), null, { timeout: 30000 });
    const importMessage = await page.evaluate(() => document.getElementById('saves-status').textContent);
    const restored = await readSave();

    // A zip that tries to write outside the save folder is refused.
    const evil = path.join(outDir, `${name}-saves-evil.zip`);
    fs.rmSync(evil, { force: true });
    const stage = fs.mkdtempSync(path.join(outDir, 'evil-'));
    fs.mkdirSync(path.join(stage, 'System', 'Data'), { recursive: true });
    fs.writeFileSync(path.join(stage, 'System', 'Data', 'x.dat'), 'x');
    // Python's zipfile rather than the zip command, which not every machine has.
    execFileSync('python3', ['-I', '-m', 'zipfile', '-c', evil, 'System'], { cwd: stage });
    fs.rmSync(stage, { recursive: true, force: true });
    await page.setInputFiles('#save-import-file', evil);
    await page.waitForFunction(() => /no files under/.test(document.getElementById('saves-status').textContent), null, { timeout: 30000 });
    const outside = await page.evaluate(async () => (await window.eka2l1.request('GET', '/v1/files?path=' + encodeURIComponent('C:/System/Data/x.dat'))).status);
    fs.rmSync(evil, { force: true });
    await page.evaluate(() => document.getElementById('saves').close());

    // The save is still there after a reload (stored by the import).
    await page.reload();
    await waitRunning(page);
    const afterReload = await readSave();
    await context.close();

    const same = (x, y) => Boolean(x && y && x.length === y.length && x.every((v, i) => v === y[i]));
    const pass = beforeSave === null && Boolean(saved) && saved.length > 1000 && listed.includes('6R51/game00.sav') && zipList.includes('System/Apps/6R51/game00.sav')
      && same(saved, zipped) && gone === null && same(saved, restored) && outside === 404 && same(saved, afterReload);
    return { pass, inGameSaveBytes: saved ? saved.length : 0, listedFiles: listed.length, zipEntries: zipList.length, exportMatches: same(saved, zipped),
      deleted: gone === null, importMessage: importMessage.slice(0, 40), importRestores: same(saved, restored), outsidePathRefused: outside === 404,
      survivesReload: same(saved, afterReload), errors: log.length };
  },

  async diagnostics(browser, name) {
    const { context, page, log } = await open(browser);
    // Chromium asks for these before a page may read the clipboard; Firefox
    // has no such permission to grant and lets a page read what it wrote.
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    await waitRunning(page);
    await page.mouse.click(5, 5);
    await toGameplay(keyboardPress(page));

    // Menu, Diagnostics: the dialog with the two sections every build has.
    await page.click('#btn-menu'); await page.click('#m-info');
    await page.waitForSelector('#info[open]');
    const dialog = () => page.evaluate(() => {
      const text = (selector) => { const node = document.querySelector(selector); return node ? node.textContent : null; };
      return {
        lead: text('#diag-lead'),
        sections: [...document.querySelectorAll('#info .diag-section')].map((node) => node.id),
        sessionTitle: text('#diag-session h3'),
        browserTitle: text('#diag-browser h3'),
        session: text('#diag-session .diag-body'),
        browser: text('#diag-browser .diag-body'),
        found: document.querySelectorAll('#diag-findings > *').length,
        shown: [...document.querySelectorAll('#diag-findings [data-code]')].map((node) => node.getAttribute('data-code')),
      };
    });
    const first = await dialog();
    // It refreshes by itself: the time the emulator has been up and the
    // frames it has drawn are in the session section.
    await sleep(3000);
    const second = await dialog();
    await page.locator('#info').screenshot({ path: path.join(outDir, `${name}-diagnostics.png`) });

    // The report, as docs/diagnostics.md describes it ("The report").
    const report = await page.evaluate(() => window.eka2l1Page.diag.report());
    const wrong = [];
    const check = (fine, what) => { if (!fine) wrong.push(what); };
    const isList = Array.isArray;
    const isObject = (value) => Boolean(value) && typeof value === 'object' && !isList(value);
    check(report.kind === 'eka2l1-web-diagnostics' && report.v === 1, 'kind and v');
    check(typeof report.generated === 'string' && Math.abs(Date.parse(report.generated) - Date.now()) < 120000, 'generated');
    check(isObject(report.page) && report.page.address === `${base}/` && report.page.hidden === false, 'page');
    check(isObject(report.game) && Boolean(report.game.uid) && String(report.game.name).includes(GAME) && 'slug' in report.game, 'game');
    const session = isObject(report.session) ? report.session : {};
    check(session.upS > 60 && session.running === true && session.paused === false && typeof session.emulatorAnswers === 'boolean'
      && session.samples > 10 && session.measuredS >= 10 && session.measuredS <= 31, 'session');
    check(isList(report.findings) && report.findings.every((finding) => isObject(finding) && typeof finding.code === 'string'
      && ['bad', 'warn', 'info'].includes(finding.level) && typeof finding.title === 'string' && typeof finding.section === 'string'), 'findings');
    const sections = isObject(report.sections) ? report.sections : {};
    check(isObject(sections.session) && isObject(sections.browser), 'sections session and browser');
    check(Object.values(sections).every((section) => isObject(section) && typeof section.title === 'string' && 'data' in section && isList(section.findings)), 'the form of a section');
    const listed = isList(report.findings) ? report.findings.map((finding) => `${finding.section}:${finding.code}`).sort().join() : null;
    check(listed === Object.entries(sections).flatMap(([id, section]) => (isList(section.findings) ? section.findings.map((code) => `${id}:${code}`) : [])).sort().join(),
      'the findings of the sections are the findings of the report');
    const data = isObject(sections.session) && isObject(sections.session.data) ? sections.session.data : {};
    check(data.state === 'running' && data.fpsAverage > 0 && data.fpsWorst >= 0 && data.frames > 0, 'the session section');
    check(isObject(sections.browser) && isObject(sections.browser.data) && sections.browser.data.ok === true && isList(sections.browser.data.required), 'the browser section');
    const series = isObject(report.series) ? report.series : {};
    check(['t', 'fps', 'running', 'hidden'].every((key) => isList(series[key]) && series[key].length === session.samples), 'series');
    check(JSON.stringify(JSON.parse(JSON.stringify(report))) === JSON.stringify(report), 'survives JSON');

    // "Copy report": the text the page hands to the clipboard is recorded,
    // and then read back from the clipboard itself.
    await page.evaluate(() => {
      window.__copied = null;
      const original = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = (text) => { window.__copied = text; return original(text); };
    });
    const note = () => page.evaluate(() => document.getElementById('info-note').textContent);
    await page.click('#info-copy');
    await page.waitForFunction(() => document.getElementById('info-note').textContent !== '', null, { timeout: 15000 }).catch(() => {});
    const copyNote = await note();
    const handed = await page.evaluate(() => window.__copied);
    const clipboard = await page.evaluate(() => Promise.race([
      navigator.clipboard.readText().catch((error) => `error: ${error.message}`),
      new Promise((resolve) => setTimeout(() => resolve('error: the browser did not answer'), 5000)),
    ]));

    // "Download report": a JSON file that holds the same report.
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.click('#info-download')]);
    const file = path.join(outDir, `${name}-diagnostics-report.json`);
    await download.saveAs(file);
    const downloadNote = await note();
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      wrong.push(`the downloaded file is not JSON (${error.message})`);
    }
    await page.evaluate(() => document.getElementById('info').close());
    const advancing = await framesAdvance(page);
    await context.close();

    const dialogOk = first.sections.includes('diag-session') && first.sections.includes('diag-browser') && first.sessionTitle === 'Session'
      && first.browserTitle === 'Browser and device' && /^Measured over the last \d+ seconds of play\.$/.test(first.lead) && first.found > 0
      && first.session.includes(GAME) && first.browser.length > 0;
    const refreshes = second.session !== first.session;
    const copied = /^Report copied/.test(copyNote) && typeof handed === 'string' && handed.length > 200 && clipboard === handed;
    const downloaded = /^diagnostics-\d{8}-\d{4}\.json$/.test(download.suggestedFilename()) && /^Report saved/.test(downloadNote) && Boolean(saved)
      && saved.kind === 'eka2l1-web-diagnostics' && saved.v === 1 && isObject(saved.game) && saved.game.uid === (report.game || {}).uid && isObject(saved.sections)
      && isObject(saved.sections.session);
    return { pass: dialogOk && refreshes && wrong.length === 0 && copied && downloaded && advancing > 0,
      sections: first.sections.map((id) => id.replace(/^diag-/, '')).join(','), lead: first.lead, refreshes, findingsShown: first.shown.join(',') || 'none',
      report: wrong.length ? `wrong: ${wrong.join(', ')}` : 'as documented', emulatorAnswers: session.emulatorAnswers, measuredS: session.measuredS,
      fpsAverage: typeof data.fpsAverage === 'number' ? Number(data.fpsAverage.toFixed(1)) : null,
      copy: copied ? `${handed.length} characters on the clipboard` : `note "${copyNote}", handed ${handed === null ? 'nothing' : `${handed.length} characters`}, clipboard ${String(clipboard).slice(0, 60)}`,
      download: downloaded ? download.suggestedFilename() : `${download.suggestedFilename()}, note "${downloadNote}"`,
      gameGoesOn: advancing > 0, errors: log.length };
  },

  // Keys never hold the page up. Handing a key to the guest takes the
  // emulator's lock, and the game's thread holds that lock while it waits for
  // the graphics thread; in Firefox a worker's gl.readPixels() does not return
  // while the page's thread is busy. A player that delivered keys on the
  // page's thread therefore froze for good in Firefox when a key arrived
  // during a pixel read (docs/emulator-port.md, "Keys and touches"). Here
  // keys are pressed as fast as a player's fingers never could while the
  // emulator's screenshot, which is a pixel read, is asked for without a
  // break; then the page's own key state is taken through a pause, a hidden
  // tab and a restart.
  //   --input-seconds N   how long the keys are pressed (default 30)
  //   --input-game SLUG   another game than Shadowkey (testdata/games/SLUG.zip)
  //   --input-direct      the old way, to see the test fail: the page's thread
  //                       delivers the keys itself (PATCH /v1/web/input)
  //   --input-no-shots    without the screenshots, to measure the delay of a key
  //                       in plain play (then the old way does not freeze either)
  async input(browser, name) {
    const seconds = args['input-seconds'] === undefined ? 30 : Number(args['input-seconds']);
    if (!(seconds > 0) || !Number.isFinite(seconds)) throw new Error(`--input-seconds must be a positive number, not ${args['input-seconds']}`);
    const url = args['input-game'] ? `${base}/?fw=/local/NGAGE.ROM&game=/local/games/${args['input-game']}.zip&persist=0` : `${base}/?${query}`;
    const { context, page, log } = await open(browser, { url });
    // A frozen page answers nothing, and closing it can take for ever too.
    const SILENT = 'the page did not answer';
    const answer = (work, arg, ms = 10000) => Promise.race([page.evaluate(work, arg), sleep(ms).then(() => { throw new Error(SILENT); })]);
    const input = (method = 'GET', body = null) => answer(async ([m, b]) => (await window.eka2l1.request(m, '/v1/web/input', b)).json(), [method, body]);
    const close = () => Promise.race([context.close().catch(() => {}), sleep(8000)]);
    const percentile = (sorted, share) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] : null);
    const ms = (us) => (us === null ? null : Number((us / 1000).toFixed(2)));

    try {
      await waitRunning(page);
      await sleep(4000);
      const first = await input('PATCH', { reset: true, direct: Boolean(args['input-direct']) });
      if (first.error) throw new Error(`this player has no input queue to ask (PATCH /v1/web/input: ${first.error.message || first.error.code || JSON.stringify(first.error)})`);
      const framesBefore = (await state(page)).frames;

      // The stress, on the page: a heartbeat that shows when its thread stood
      // still, keys through the same call the page's own input uses, and the
      // emulator's screenshot in a loop.
      await answer(async (withShots) => {
        const { KEYS } = await import('./eka2l1-client.js');
        const emu = window.eka2l1;
        const keys = ['left', 'right', 'up', 'down'].map((key) => KEYS[key]);
        const stress = { beats: 0, worstGapMs: 0, lastBeat: performance.now(), sent: 0, shots: 0, shotFailures: 0, stop: false };
        window.__stress = stress;
        stress.beat = setInterval(() => {
          const now = performance.now();
          stress.worstGapMs = Math.max(stress.worstGapMs, now - stress.lastBeat);
          stress.lastBeat = now;
          stress.beats++;
        }, 50);
        let turn = 0;
        const down = new Set();
        stress.keys = setInterval(() => {
          const code = keys[turn++ % keys.length];
          // A key goes down only when it is up, as a real one does, so that
          // the emulator can tell when two events changed places.
          if (down.has(code)) return;
          down.add(code);
          emu.key(code, true);
          stress.sent++;
          // Every third press is over within the same task: shorter than any frame.
          const release = () => { emu.key(code, false); stress.sent++; down.delete(code); };
          if (turn % 3 === 0) release(); else setTimeout(release, 5 + (turn % 7) * 6);
        }, 12);
        if (!withShots) return;
        (async () => {
          while (!stress.stop) {
            const res = await emu.request('GET', '/v1/screenshot');
            if (res.status === 200) stress.shots++; else { stress.shotFailures++; await new Promise((resolve) => setTimeout(resolve, 100)); }
          }
        })();
      }, !args['input-no-shots']);

      // Watched from outside: the first sign of the freeze is that the page stops answering.
      let frozen = false;
      let seen = null;
      let answeredAt = Date.now();
      const startedAt = answeredAt;
      while (Date.now() - startedAt < seconds * 1000) {
        await sleep(1000);
        try {
          const asked = Date.now();
          seen = await answer(() => ({ beats: window.__stress.beats, worstGapMs: window.__stress.worstGapMs, sent: window.__stress.sent, shots: window.__stress.shots, shotFailures: window.__stress.shotFailures }), null, 15000);
          answeredAt = asked;
        } catch (error) {
          // Only silence is the freeze; a page that crashed says so itself.
          if (error.message !== SILENT) throw error;
          frozen = true;
          break;
        }
      }
      if (frozen) {
        await close();
        const lastS = Math.round((answeredAt - startedAt) / 1000);
        return { pass: false, error: `the page's thread stopped answering ${lastS ? `${lastS} s` : 'within a second'} into the key presses and gave no answer for 15 s (${seen ? `${seen.sent} key events and ${seen.shots} screenshots before that` : 'none before that'})`, direct: first.direct };
      }

      await answer(() => new Promise((resolve) => {
        const stress = window.__stress;
        clearInterval(stress.keys);
        stress.stop = true;
        // The releases still on their timers, and what the queue holds.
        setTimeout(() => { clearInterval(stress.beat); resolve(); }, 600);
      }));
      seen = await answer(() => ({ beats: window.__stress.beats, worstGapMs: window.__stress.worstGapMs, sent: window.__stress.sent, shots: window.__stress.shots, shotFailures: window.__stress.shotFailures }));
      const after = await input();
      const framesDuring = (await state(page)).frames - framesBefore;
      const delays = [...after.delay.recentUs].sort((a, b) => a - b);
      const dropped = after.dropped.full + after.dropped.detached + after.dropped.stale;
      if (args['input-direct']) await input('PATCH', { direct: false });

      // The page's own key state (input.js): a key held when the game is
      // paused, hidden or restarted is released in the guest, and a key held
      // by two sources is released when both let go.
      const held = async () => (await input()).held;
      const settle = () => sleep(400);
      const LEFT = 0x0e;
      const lifecycle = {};

      await page.keyboard.down('ArrowLeft');
      await settle();
      lifecycle.down = (await held()).includes(LEFT);
      await page.click('#btn-pause');
      await sleep(800);
      lifecycle.releasedOnPause = !(await held()).includes(LEFT);
      await page.keyboard.up('ArrowLeft');
      await page.click('#btn-pause');
      await sleep(800);

      const setVisibility = (value) => page.evaluate((v) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => v === 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      }, value);
      await page.keyboard.down('ArrowLeft');
      await settle();
      await setVisibility('hidden');
      await sleep(800);
      lifecycle.releasedWhenHidden = !(await held()).includes(LEFT);
      await page.keyboard.up('ArrowLeft');
      await setVisibility('visible');
      await sleep(800);

      // Two sources on one key: the keyboard and the on-screen control.
      await page.keyboard.down('ArrowLeft');
      await page.evaluate(() => window.eka2l1Page.input.press('test', 'left'));
      await page.keyboard.up('ArrowLeft');
      await settle();
      lifecycle.heldByTheSecondSource = (await held()).includes(LEFT);
      await page.evaluate(() => window.eka2l1Page.input.release('test', 'left'));
      await settle();
      lifecycle.releasedByBoth = !(await held()).includes(LEFT);

      await page.keyboard.down('ArrowLeft');
      await settle();
      await page.click('#btn-menu');
      await page.click('#m-restart');
      await page.waitForFunction(() => window.eka2l1Page.app && document.getElementById('status').textContent === window.eka2l1Page.app.name, null, { timeout: 60000 });
      await page.keyboard.up('ArrowLeft');
      await sleep(3000);
      // The keys reach the game that was started again, which has none down.
      const beforeTap = (await input()).delivered;
      await page.keyboard.down('ArrowRight');
      await settle();
      await page.keyboard.up('ArrowRight');
      await settle();
      const last = await input();
      lifecycle.keysReachTheRestartedGame = last.delivered - beforeTap === 2 && last.held.length === 0;
      // The game goes on: it draws, or, on a still screen (a game given with
      // --input-game may draw only when something changes), its code runs.
      let advancing = await framesAdvance(page);
      let goesOn = advancing > 0 ? 'it draws' : null;
      if (!goesOn) {
        const executed = () => answer(async () => {
          const res = await window.eka2l1.request('GET', '/v1/web/diag');
          return res.status === 200 ? ((res.json().speed || {}).instructions || 0) : 0;
        });
        const before = await executed();
        await sleep(3000);
        advancing = (await state(page)).frames > 0 ? await framesAdvance(page, 100) : 0;
        if (advancing > 0) goesOn = 'it draws';
        else if ((await executed()) > before) goesOn = 'a still screen, its code runs';
      }
      // A game that closed says so in the status line (Civilization does when it is restarted).
      const statusLine = goesOn ? '' : (await state(page)).status;
      await close();

      const wrong = Object.entries(lifecycle).filter(([, fine]) => !fine).map(([what]) => what);
      // The route keeps the last 512 delays; its classes count the whole run.
      const p95 = percentile(delays, 0.95);
      const under = (us) => Number((after.delay.classes.filter((c) => c.underUs !== null && c.underUs <= us).reduce((sum, c) => sum + c.count, 0) / Math.max(1, after.delay.count)).toFixed(4));
      const pass = seen.worstGapMs < 1000 && (seen.shots > 0 || Boolean(args['input-no-shots'])) && framesDuring > 0 && after.thread && after.queued === 0 && after.held.length === 0
        && after.posted === seen.sent && after.delivered + dropped === after.posted && dropped === 0 && after.unpaired === 0 && under(100000) >= 0.95
        && wrong.length === 0 && Boolean(goesOn);
      return { pass, seconds, direct: after.direct, keyEvents: seen.sent, delivered: after.delivered, dropped, screenshots: seen.shots, framesDuring,
        outOfOrder: after.unpaired, pageWorstGapMs: Math.round(seen.worstGapMs), delayMeanMs: ms(after.delay.meanUs), delayMaxMs: ms(after.delay.maxUs),
        shareUnder1Ms: under(1000), shareUnder16Ms: under(16000), shareUnder100Ms: under(100000), last512MedianMs: ms(percentile(delays, 0.5)), last512P95Ms: ms(p95),
        keyState: wrong.length ? `wrong: ${wrong.join(', ')}` : 'released at a pause and when hidden; two sources share a key; keys reach the restarted game',
        gameGoesOn: goesOn || `no: it neither draws nor runs (status: "${statusLine}")`, errors: log.length };
    } catch (error) {
      await close();
      throw error;
    }
  },
};

// --- runner ------------------------------------------------------------------

const browsers = String(args.browsers || 'chrome,firefox').split(',');
const tests = String(args.tests || 'support,boot,gameplay,persist,session,gamepad,touch,controls,display,urlload,saves,diagnostics,input').split(',');
const touchDevices = String(args.devices || 'phone,phone-landscape,iphone,tablet,tablet-landscape').split(',');

const results = [];
for (const browserName of browsers) {
  const config = BROWSERS[browserName];
  const browser = await config.launch();
  const version = browser.version();

  for (const test of tests) {
    // Touch layouts run once per device profile where the browser can emulate
    // them, and once on a desktop-sized window otherwise.
    const variants = test === 'touch' ? (config.mobileEmulation ? touchDevices : ['desktop']) : [null];
    for (const device of variants) {
      const label = device ? `${test}:${device}` : test;
      const started = Date.now();
      let outcome;
      try {
        outcome = await TESTS[test](browser, browserName, device);
      } catch (error) {
        outcome = { pass: false, error: String(error && error.message ? error.message : error).split('\n')[0] };
      }
      const record = { browser: `${browserName} ${version}`, test: label, seconds: Math.round((Date.now() - started) / 1000), ...outcome };
      results.push(record);
      console.log(`${record.pass ? 'PASS' : 'FAIL'}  ${record.browser}  ${label}  ${JSON.stringify(outcome)}`);
      fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
    }
  }

  // A page whose thread froze (what the input test looks for) can keep the browser from closing.
  await Promise.race([browser.close().catch(() => {}), sleep(10000)]);
}

const lines = ['| Browser | Test | Result | Details |', '|---|---|---|---|'];
for (const r of results) {
  const { browser, test, pass, seconds, ...rest } = r;
  lines.push(`| ${browser} | ${test} | ${pass ? 'pass' : 'FAIL'} | ${Object.entries(rest).map(([k, v]) => `${k}: ${v}`).join('; ')} |`);
}
fs.writeFileSync(path.join(outDir, 'summary.md'), lines.join('\n') + '\n');
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed; details in ${outDir}`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
