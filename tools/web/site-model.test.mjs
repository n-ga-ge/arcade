// Tests for what the front page makes of a game's CI status (site/js/model.js):
// node --test tools/web/site-model.test.mjs (or npm test).
import assert from 'node:assert/strict';
import test from 'node:test';
import { ciPasses, otherBrowsers } from '../../site/js/model.js';

const chromium = { pass: true, expect: 'ingame', reached: 'ingame', seconds: 80, shot: 'shots/x.png', passAll: true };

test('a status without other browsers is what it was', () => {
  assert.deepEqual(otherBrowsers(chromium), []);
  assert.equal(ciPasses(chromium), true);
  assert.equal(ciPasses({ ...chromium, pass: false, passAll: false }), false);
  assert.equal(ciPasses(null), false);
  // A status from before the verdict was written has only Chromium's word.
  assert.equal(ciPasses({ pass: true }), true);
  assert.equal(ciPasses({ pass: false }), false);
  assert.equal(ciPasses({ pass: true, passAll: 'yes' }), true);
  for (const odd of [null, undefined, {}, { browsers: null }, { browsers: 'firefox' }, { browsers: { firefox: null } }, { browsers: { firefox: 'pass' } }]) {
    assert.deepEqual(otherBrowsers(odd), [], JSON.stringify(odd));
  }
});

test('Firefox agreeing with Chromium has nothing to add', () => {
  const ci = { ...chromium, browsers: { firefox: { pass: true, expect: 'ingame', reached: 'ingame', seconds: 95, shot: null } } };
  assert.deepEqual(otherBrowsers(ci), [{ id: 'firefox', label: 'Firefox', pass: true, reached: 'ingame', seconds: 95, error: '', shot: null, same: true }]);
  assert.equal(ciPasses(ci), true);
});

test('a game that fails in Firefox fails, and the page has what Firefox reached', () => {
  const ci = { ...chromium, passAll: false, browsers: { firefox: { pass: false, expect: 'ingame', reached: 'menu', seconds: 70, error: 'expected ingame, reached menu', shot: 'shots/firefox/x.png' } } };
  const [run] = otherBrowsers(ci);
  assert.equal(run.same, false);
  assert.equal(run.shot, 'shots/firefox/x.png');
  // A picture's place is a path below the catalogue and nothing else.
  for (const shot of ['https://example.org/x.png', '//example.org/x.png', '../x.png', 'shots/x.png', 'shots/firefox/../x.png', 7]) {
    assert.equal(otherBrowsers({ ...chromium, browsers: { firefox: { pass: false, shot } } })[0].shot, null, String(shot));
  }
  assert.equal(run.pass, false);
  assert.equal(run.reached, 'menu');
  assert.equal(run.error, 'expected ingame, reached menu');
  assert.equal(ciPasses(ci), false);
});

test('a run that did not happen in Firefox is not the same as one that passed', () => {
  const ci = { ...chromium, passAll: false, browsers: { firefox: { pass: false, expect: 'ingame', reached: null, seconds: null, error: 'the test did not run' } } };
  const [run] = otherBrowsers(ci);
  assert.deepEqual([run.same, run.pass, run.reached, run.seconds], [false, false, null, null]);
  assert.equal(ciPasses(ci), false);
});

test('two runs that fail agree only when they say the same', () => {
  const failed = { ...chromium, pass: false, reached: 'broken', error: 'the game crashed' };
  const [alike] = otherBrowsers({ ...failed, browsers: { firefox: { pass: false, reached: 'broken', error: 'the game crashed' } } });
  assert.equal(alike.same, true);
  // The same level for another reason is Firefox's own fault, and is shown.
  const [apart] = otherBrowsers({ ...failed, browsers: { firefox: { pass: false, reached: 'broken', error: 'the page does not show it' } } });
  assert.deepEqual([apart.same, apart.error], [false, 'the page does not show it']);
  const [unsaid] = otherBrowsers({ ...failed, browsers: { firefox: { pass: false, reached: 'broken' } } });
  assert.equal(unsaid.same, false);
});

test('a browser the page has no word for is shown by its name', () => {
  const ci = { ...chromium, browsers: { webkit: { pass: false, reached: 'boots' }, firefox: { pass: true, reached: 'ingame' }, 'Not A Name': { pass: false }, __proto__: { pass: false } } };
  assert.deepEqual(otherBrowsers(ci).map((run) => [run.id, run.label, run.pass]), [['firefox', 'Firefox', true], ['webkit', 'webkit', false]]);
});

test('the verdict is the status\'s own, whatever the page knows of the browsers', () => {
  // Chromium passed, and the status says the game did not: a browser failed.
  assert.equal(ciPasses({ ...chromium, passAll: false, browsers: { webkit: { pass: false } } }), false);
  assert.equal(ciPasses({ ...chromium, passAll: false }), false);
  assert.equal(ciPasses({ ...chromium, passAll: true, browsers: { firefox: { pass: true, reached: 'ingame' } } }), true);
});
