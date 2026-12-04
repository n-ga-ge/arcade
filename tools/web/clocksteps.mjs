#!/usr/bin/env node
// How a browser's millisecond clock steps: Date.now() read in a loop for six
// tenths of a second in a cross-origin isolated page, as the player's is,
// with performance.now() taken at every reading.
//
// The emulator makes the guest's clocks from Date.now() and rests a guest
// thread that waits on them in a loop until just before the next step, which
// it expects a millisecond after the last one it saw, on the fine clock
// (the fork's common/webdiag/spin.h). This says whether a browser's clocks
// are like that: how far apart the steps are, whether they keep their place
// within the fine clock's millisecond, and how fine the fine clock is.
//
//   node tools/web/clocksteps.mjs [--browser chrome|firefox] [--prefs JSON]
//
//   --browser NAME   Playwright's Chromium (default) or Firefox
//   --prefs JSON     Firefox preferences for the run, for instance
//                    '{"privacy.resistFingerprinting": true}', which makes
//                    both clocks step a sixtieth of a second at a time
//
// Prints one line of JSON: `isolated`, the `steps` of Date.now() and their
// `sizes` in milliseconds, `watched` (the steps the loop saw as they came:
// of the smallest size, and the reading before no more than a twentieth of
// a millisecond earlier; the others came while the thread was stopped, and
// say how the machine ran this loop, not how the clock steps), and of those
// `gapMs` (the fine clock's time between two that follow each other: least,
// tenth, median, ninetieth, most) and `phaseMs` (where in the fine clock's
// millisecond they came, likewise); `fineStepMs` is the fine clock's own
// steps. Exit status 0, or 2 when the command line is wrong. It needs no
// dev server: the page is made up.
import { chromium, firefox } from 'playwright';

const args = { browser: 'chrome', prefs: '{}' };
for (let i = 2; i < process.argv.length; i += 2) {
  const name = process.argv[i].replace(/^--/, '');
  if (!process.argv[i].startsWith('--') || !(name in args) || i + 1 >= process.argv.length) {
    console.error('usage: node tools/web/clocksteps.mjs [--browser chrome|firefox] [--prefs JSON]');
    process.exit(2);
  }
  args[name] = process.argv[i + 1];
}
if (!['chrome', 'firefox'].includes(args.browser)) {
  console.error(`unknown browser: ${args.browser}`);
  process.exit(2);
}
let prefs;
try {
  prefs = JSON.parse(args.prefs);
} catch (error) {
  console.error('--prefs must be JSON');
  process.exit(2);
}

// A loopback address is a secure context, which isolation needs; nothing
// has to listen there, the page is answered here. (Not a port a browser
// refuses to go to: Firefox does not open port 9.)
const ADDRESS = 'http://127.0.0.1:49999/';
const browser = args.browser === 'firefox' ? await firefox.launch({ headless: true, firefoxUserPrefs: prefs }) : await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  await context.route(ADDRESS, (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
    body: '<!doctype html><title>clock</title>',
  }));
  const page = await context.newPage();
  await page.goto(ADDRESS);
  const result = await page.evaluate(() => {
    const steps = [];
    const fine = [];
    let last = Date.now();
    let lastFine = performance.now();
    const until = lastFine + 600;
    let readings = 0;
    let before = lastFine;
    for (;;) {
      const now = Date.now();
      const at = performance.now();
      readings++;
      if (at !== lastFine) {
        if (fine.length < 4000) fine.push(at - lastFine);
        lastFine = at;
      }
      if (now !== last) {
        steps.push([at, now - last, at - before]);
        last = now;
      }
      before = at;
      if (at > until) break;
    }
    const round = (value) => Math.round(value * 1000) / 1000;
    const spread = (values) => {
      const sorted = [...values].sort((a, b) => a - b);
      const at = (share) => round(sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]);
      return sorted.length ? { least: at(0), tenth: at(0.1), median: at(0.5), ninetieth: at(0.9), most: round(sorted[sorted.length - 1]) } : null;
    };
    // The steps the loop was there for, and the gaps between neighbours.
    const smallest = Math.min(...steps.map((step) => step[1]));
    const watched = steps.map((step, i) => ({ at: step[0], seen: step[2] <= 0.05 && step[1] === smallest, i })).filter((step) => step.seen);
    const gaps = watched.slice(1).filter((step, n) => step.i === watched[n].i + 1).map((step, n) => step.at - steps[step.i - 1][0]);
    const phases = watched.map((step) => step.at - Math.floor(step.at));
    return {
      isolated: self.crossOriginIsolated,
      readings,
      steps: steps.length,
      sizes: [...new Set(steps.map((step) => step[1]))].sort((a, b) => a - b).slice(0, 8),
      watched: watched.length,
      gapMs: spread(gaps),
      phaseMs: spread(phases),
      fineStepMs: spread(fine),
    };
  });
  console.log(JSON.stringify({ browser: args.browser, version: browser.version(), prefs, ...result }));
} finally {
  await browser.close();
}
