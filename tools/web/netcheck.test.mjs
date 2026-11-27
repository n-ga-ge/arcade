// Tests for netcheck.mjs: node --test tools/web/netcheck.test.mjs (or npm test).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { addSample, askUntil, carried, checkScript, checkSession, connected, event, eventNames, exitCode, sessionFiles, FLOW_LEAST_MS, FLOW_SAMPLE_MS, FLOW_WINDOW_MS, flowing, flowOf, FrameQueue, gameDetail, gameLevel, groups, hasGame, HELPERS, hosting, inquired, LEVELS, loadSession, parseGames, PARTS, RELAY_BATCH_CHARS, RELAY_BATCH_FRAMES, relayStats, sessionFile, sessionSlugs, summaryLines, summaryMarkdown, tierLevel, TRACE_PIECE, traffic, verdict, wholeTrace } from './netcheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SESSIONS = path.join(ROOT, 'tools', 'web', 'net-sessions');
const KEYS = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalog', 'schema.json'), 'utf8')).$defs.key.enum;

// An answer of GET /v1/net, as far as the helpers read it.
const state = (more = {}) => ({ link: { up: true, self: 1 }, peers: [], listeners: [], connections: [], events: [], totals: { inquiries: 0 }, ...more });
const conn = (more = {}) => ({ id: 1, protocol: 'rfcomm', port: 21, state: 'open', txBytes: 0, rxBytes: 0, initiator: true, peer: 2, ...more });

test('the helpers read /v1/net', () => {
  const listen = { op: 'listen', protocol: 'rfcomm', port: 21, result: 0 };
  assert.equal(event('listen', 'rfcomm', 0)(state({ events: [listen] })), true);
  assert.equal(event('listen', 'rfcomm', 0)(state({ events: [{ ...listen, result: -5 }] })), false);
  assert.equal(event('listen', 'rfcomm', 0)({}), false);

  // Service discovery is the phone's, not the game's.
  const sdp = { protocol: 'l2cap', port: 1 };
  assert.equal(hosting(state({ listeners: [sdp] })), false);
  assert.equal(hosting(state({ listeners: [sdp, { protocol: 'rfcomm', port: 21 }] })), true);
  assert.equal(connected(state({ connections: [conn({ protocol: 'l2cap', port: 1 })] })), false);
  assert.equal(connected(state({ connections: [conn({ state: 'closed' })] })), false);
  assert.equal(connected(state({ connections: [conn()] })), true);

  assert.equal(inquired(state()), false);
  assert.equal(inquired(state({ totals: { inquiries: 2 } })), true);
  assert.equal(inquired({}), false);

  const busy = state({ connections: [conn({ txBytes: 100, rxBytes: 20 }), conn({ id: 2, port: 22, txBytes: 5, rxBytes: 7 }), conn({ id: 3, state: 'closed', txBytes: 1000 }), conn({ id: 4, protocol: 'l2cap', port: 1, txBytes: 50 })] });
  assert.equal(carried(busy), 132);
  // Closed connections count for the traffic: the total must not fall when one closes.
  assert.deepEqual(traffic(busy), { tx: 1105, rx: 27 });
  assert.deepEqual(traffic({}), { tx: 0, rx: 0 });

  assert.deepEqual(Object.keys(HELPERS).sort(), ['carried', 'connected', 'event', 'flowing', 'gamePort', 'hosting', 'inquired', 'open']);
});

test('the flow is the traffic of the last seconds', () => {
  assert.equal(flowOf([]), null);
  assert.equal(flowOf([{ at: 0, tx: 0, rx: 0 }]), null);
  // Too close together to say anything.
  assert.equal(flowOf([{ at: 0, tx: 0, rx: 0 }, { at: FLOW_LEAST_MS - 1, tx: 500, rx: 500 }]), null);
  assert.deepEqual(flowOf([{ at: 0, tx: 0, rx: 100 }, { at: 4000, tx: 200, rx: 300 }]), { seconds: 4, sent: 50, received: 50 });
  // A sample older than the window is left out.
  assert.deepEqual(flowOf([{ at: 0, tx: 0, rx: 0 }, { at: 10000, tx: 9000, rx: 9000 }, { at: 10000 + FLOW_WINDOW_MS, tx: 9600, rx: 9000 }]), { seconds: 6, sent: 100, received: 0 });
  // A total that fell (a connection forgotten) is no negative rate.
  assert.deepEqual(flowOf([{ at: 0, tx: 500, rx: 0 }, { at: 2000, tx: 100, rx: 40 }]), { seconds: 2, sent: 0, received: 20 });

  assert.equal(flowing(20)(state()), false);
  assert.equal(flowing(20)(state({ flow: null })), false);
  assert.equal(flowing(20)(state({ flow: { seconds: 4, sent: 50, received: 19 } })), false);
  assert.equal(flowing(20)(state({ flow: { seconds: 4, sent: 20, received: 20 } })), true);
});

test('read every FLOW_SAMPLE_MS, the flow is known after a long wait too', () => {
  // A script that reads only at its steps: a wait of 8 s leaves one sample in
  // the window, so no rate (a step "press only while nothing flows" pressed).
  let alone = addSample([], { at: 0, tx: 0, rx: 0 });
  alone = addSample(alone, { at: 8000, tx: 4000, rx: 4000 });
  assert.equal(alone.length, 1);
  assert.equal(flowOf(alone), null);
  // With the test's own reads between, every read after the first seconds has a rate.
  assert.ok(FLOW_SAMPLE_MS <= FLOW_WINDOW_MS - FLOW_LEAST_MS, 'two reads always fall in the window, far enough apart');
  let samples = [];
  for (let at = 0, bytes = 0; at <= 60000; at += FLOW_SAMPLE_MS, bytes += 1000) {
    samples = addSample(samples, { at, tx: bytes, rx: bytes / 2 });
    if (at >= FLOW_LEAST_MS) assert.deepEqual(flowOf(samples), { seconds: Math.min(at, FLOW_WINDOW_MS) / 1000, sent: 500, received: 250 });
    assert.ok(samples.every((sample) => at - sample.at <= FLOW_WINDOW_MS), 'old samples are left out');
  }
  // A read in between (the script's own) changes nothing of that.
  samples = addSample(samples, { at: 60500, tx: 30250, rx: 15125 });
  assert.deepEqual(flowOf(samples), { seconds: 4.5, sent: 500, received: 250 });
});

test('a test that read an unknown flow is asked again, others are not', () => {
  const unknown = state({ flow: null, listeners: [{ protocol: 'rfcomm', port: 21 }] });
  assert.deepEqual(askUntil(flowing(10), unknown), [false, true]);
  assert.deepEqual(askUntil(hosting, unknown), [true, false]);
  assert.deepEqual(askUntil(inquired, unknown), [false, false], 'a test of something else is not asked again');
  // Read inside a test of its own, as Space Impact's.
  assert.deepEqual(askUntil((s) => hosting(s) && flowing(10)(s), unknown), [false, true]);
  const known = state({ flow: { seconds: 4, sent: 50, received: 50 } });
  assert.deepEqual(askUntil(flowing(10), known), [true, false]);
  assert.deepEqual(askUntil(flowing(100), known), [false, false]);
});

test('the relay hands over every frame that waited in one call, in order', async () => {
  const calls = [];
  let release = null;
  // A page that takes its time: each call waits until it is let go.
  const queue = new FrameQueue((frames) => { calls.push(frames); return new Promise((resolve) => { release = resolve; }); });
  queue.push('f1');
  assert.deepEqual(calls, [['f1']], 'the first frame goes at once');
  queue.push('f2');
  queue.push('f3');
  queue.push('f4');
  assert.equal(calls.length, 1, 'one call at a time');
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls[1], ['f2', 'f3', 'f4'], 'what waited goes in the next call, in order');
  const drained = queue.drained();
  let done = false;
  drained.then(() => { done = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(done, false, 'not drained while a call is under way');
  release();
  await drained;
  assert.equal(queue.busy, null);
  assert.deepEqual(queue.stats, { frames: 4, calls: 2, lost: 0, maxBacklog: 3, maxWaitMs: queue.stats.maxWaitMs });
  await queue.drained();

  // A call that fails loses its frames, says so, and the next goes on.
  const told = [];
  const failing = new FrameQueue(async (frames) => { if (frames[0] === 'bad') throw new Error('page closed'); }, { failed: (error, count) => told.push([error.message, count]) });
  failing.push('bad');
  failing.push('good');
  await failing.drained();
  assert.deepEqual(told, [['page closed', 1]]);
  assert.equal(failing.stats.lost, 1);
  assert.equal(failing.stats.frames, 1);

  // A call carries at most RELAY_BATCH_FRAMES frames and RELAY_BATCH_CHARS
  // characters, but always one frame however long.
  const sizes = [];
  let hold = null;
  const limited = new FrameQueue((frames) => { sizes.push(frames.length); return new Promise((resolve) => { hold = resolve; }); });
  limited.push('x');
  for (let i = 0; i < RELAY_BATCH_FRAMES + 5; i++) limited.push('y');
  const big = 'z'.repeat(RELAY_BATCH_CHARS);
  limited.push(big);
  limited.push(big);
  for (let i = 0; i < 5; i++) {
    hold();
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(sizes, [1, RELAY_BATCH_FRAMES, 5, 1, 1]);
  hold();
  await limited.drained();

  // How long a frame waited: from its push to the start of its call.
  let clock = 1000;
  let letGo = null;
  const timed = new FrameQueue(() => new Promise((resolve) => { letGo = resolve; }), { now: () => clock });
  timed.push('a');
  timed.push('b');
  clock = 1250;
  letGo();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(timed.stats.maxWaitMs, 250);
  letGo();
  await timed.drained();

  // Frames that came in one call from a page go in one call to the other.
  const together = [];
  const batched = new FrameQueue(async (frames) => { together.push(frames); });
  batched.pushAll(['p', 'q', 'r']);
  batched.pushAll([]);
  await batched.drained();
  assert.deepEqual(together, [['p', 'q', 'r']]);

  assert.deepEqual(relayStats([queue, failing, timed]), { frames: 7, calls: 5, lost: 1, maxBacklog: 3, maxWaitMs: 250, framesPerCall: 1.4 });
  assert.deepEqual(relayStats([]), { frames: 0, calls: 0, lost: 0, maxBacklog: 0, maxWaitMs: 0, framesPerCall: 0 });
});

test('the socket trace is read whole, in pieces', async () => {
  const lines = Array.from({ length: 4500 }, (unused, i) => `${i + 1} 100 200 send rfcomm 21 4 0 4 01020304`);
  const asked = [];
  // The emulator's answer: the lines after `after`, at most `max` of them.
  const route = (all) => async (after, max) => {
    asked.push([after, max]);
    return all.filter((line) => Number(line.split(' ')[0]) > after).slice(0, max).join('\n') + '\n';
  };
  assert.equal(await wholeTrace(route(lines)), `${lines.join('\n')}\n`);
  assert.deepEqual(asked, [[0, TRACE_PIECE], [2000, TRACE_PIECE], [4000, TRACE_PIECE]]);
  // A trace that is exactly pieces long ends with an empty piece.
  asked.length = 0;
  assert.equal(await wholeTrace(route(lines.slice(0, 4)), 2), `${lines.slice(0, 4).join('\n')}\n`);
  assert.deepEqual(asked, [[0, 2], [2, 2], [4, 2]]);
  // A build without the trace, and an empty one.
  assert.equal(await wholeTrace(async () => null), null);
  assert.equal(await wholeTrace(async () => ''), '');
  // A guest started again between two pieces answers from its new start:
  // what was read is kept, the new trace's lines that repeat old numbers are not.
  let pieces = [['1 a', '2 b'].join('\n'), ['1 x', '2 y', '3 z'].join('\n')];
  assert.equal(await wholeTrace(async () => pieces.shift(), 2), '1 a\n2 b\n3 z\n');
  pieces = [['1 a', '2 b'].join('\n'), null];
  assert.equal(await wholeTrace(async () => pieces.shift(), 2), '1 a\n2 b\n');
});

test('the last events, short, for a message', () => {
  const events = Array.from({ length: 12 }, (unused, i) => ({ op: 'send', protocol: 'rfcomm', port: 21, result: i }));
  assert.equal(eventNames(state({ events })), JSON.stringify(events.slice(-10).map((e) => `send rfcomm 21 ${e.result}`)));
  assert.equal(eventNames(state({ events: [{ op: 'inquiry', result: 0 }] }), 3), '["inquiry 0"]');
  assert.equal(eventNames(null), '[]');
});

test('a script is checked step by step', () => {
  const ok = [{ wait: 1000 }, { key: 'ok', hold: 300, wait: 0, repeat: 3, until: hosting }, { key: '5', page: 'joiner' }];
  checkScript(ok, KEYS, 'host');
  assert.throws(() => checkScript({}, KEYS, 'host'), /host is not a list of steps/);
  assert.throws(() => checkScript([null], KEYS, 'host'), /host\[0\] is not an object/);
  assert.throws(() => checkScript([{ wait: 1 }, { key: 'enter' }], KEYS, 'host'), /host\[1\]: unknown key "enter"/);
  assert.throws(() => checkScript([{ key: 'ok', holdMs: 300 }], KEYS, 'join'), /join\[0\]: unknown field "holdMs"/);
  assert.throws(() => checkScript([{ key: 'ok', hold: 5 }], KEYS, 'join'), /"hold" must be a whole number of at least 20/);
  assert.throws(() => checkScript([{ key: 'ok', repeat: 0 }], KEYS, 'join'), /"repeat" must be a whole number of at least 1/);
  assert.throws(() => checkScript([{ key: 'ok', wait: 1.5 }], KEYS, 'join'), /"wait" must be a whole number/);
  assert.throws(() => checkScript([{ key: 'ok', until: 'hosting' }], KEYS, 'join'), /"until" must be a function/);
  assert.throws(() => checkScript([{ key: 'ok', page: 'b' }], KEYS, 'play'), /"page" is "host" or "joiner"/);
  // One page only: there is no other to press on.
  assert.throws(() => checkScript([{ key: 'ok', page: 'joiner' }], KEYS, 'solo.script', false), /there is one page/);
});

test('a session is what a session file must return', () => {
  const joined = event('accept', 'rfcomm', 0);
  const full = { host: [{ key: 'ok' }], join: [{ key: 'ok' }], joined, start: [], play: [], playJoiner: [], playing: flowing(10) };
  assert.equal(checkSession(full, KEYS), full);
  assert.equal(hasGame(full), true);
  const solo = { solo: { script: [{ key: 'ok' }], expect: joined, what: 'a listen' } };
  checkSession(solo, KEYS);
  assert.equal(hasGame(solo), false);
  checkSession({ ...full, ...solo }, KEYS);

  assert.throws(() => checkSession(null, KEYS, 'x.mjs'), /x\.mjs: the function did not return an object/);
  assert.throws(() => checkSession({}, KEYS, 'x.mjs'), /needs host, join and joined \(or solo\)/);
  assert.throws(() => checkSession({ host: [], join: [] }, KEYS, 'x.mjs'), /host, join and joined go together; it has only host and join/);
  assert.throws(() => checkSession({ ...solo, play: [] }, KEYS, 'x.mjs'), /play without host, join and joined/);
  assert.throws(() => checkSession({ ...full, playng: flowing(10) }, KEYS, 'x.mjs'), /unknown part "playng"/);
  assert.throws(() => checkSession({ ...full, joined: true }, KEYS, 'x.mjs'), /"joined" must be a function/);
  assert.throws(() => checkSession({ ...full, playing: 2000 }, KEYS, 'x.mjs'), /"playing" must be a function/);
  assert.throws(() => checkSession({ ...full, play: [{ key: 'fire' }] }, KEYS, 'x.mjs'), /x\.mjs: play\[0\]: unknown key "fire"/);
  assert.throws(() => checkSession({ solo: { script: [], expect: joined } }, KEYS, 'x.mjs'), /solo\.what must say/);
  assert.throws(() => checkSession({ solo: { script: [], what: 'a listen' } }, KEYS, 'x.mjs'), /solo\.expect must be a function/);
  assert.throws(() => checkSession({ solo: { script: [], expect: joined, what: 'x', until: joined } }, KEYS, 'x.mjs'), /solo: unknown field "until"/);
  // Every script part belongs to a page.
  assert.deepEqual(PARTS, { host: 'host', join: 'joiner', start: 'host', play: 'host', playJoiner: 'joiner', afterLeave: 'host' });
  // The keys that make the host's still screen draw after the joiner left:
  // the joiner is gone, so no step may be pressed there.
  checkSession({ ...full, afterLeave: [{ key: 'ok', hold: 120, wait: 3000 }] }, KEYS);
  assert.throws(() => checkSession({ ...full, afterLeave: [{ key: 'ok', page: 'joiner' }] }, KEYS, 'x.mjs'), /x\.mjs: afterLeave\[0\]: "page" has no meaning here/);
  assert.throws(() => checkSession({ ...full, afterLeave: [{ key: 'enter' }] }, KEYS, 'x.mjs'), /afterLeave\[0\]: unknown key "enter"/);
  assert.throws(() => checkSession({ ...solo, afterLeave: [] }, KEYS, 'x.mjs'), /afterLeave without host, join and joined/);
});

test('a session may give the pages files', () => {
  const full = { host: [{ key: 'ok' }], join: [{ key: 'ok' }], joined: event('accept', 'rfcomm', 0) };
  const save = Buffer.from([1, 2, 3]);
  checkSession({ ...full, files: { host: { 'C:/System/Apps/GAME/GAME.SAV': save } } }, KEYS);
  checkSession({ ...full, files: { host: { 'C:/a.sav': save }, joiner: { 'C:/a.sav': new Uint8Array([4]), 'C:/b/c.dat': save } } }, KEYS);
  const bad = (files, message) => assert.throws(() => checkSession({ ...full, files }, KEYS, 'x.mjs'), message);
  bad([], /x\.mjs: files is not an object/);
  bad({}, /files names no page \(host, joiner\)/);
  bad({ a: { 'C:/a.sav': save } }, /files: unknown page "a"/);
  bad({ host: {} }, /files\.host must map a path/);
  bad({ host: { 'E:/a.sav': save } }, /"E:\/a\.sav" is not a path on the guest's drive C:/);
  bad({ host: { 'C:/../roms/x': save } }, /is not a path on the guest's drive C:/);
  bad({ host: { 'C:/a.sav?x=1': save } }, /is not a path on the guest's drive C:/);
  bad({ host: { 'C:/System/Apps/GAME/': save } }, /is not a path on the guest's drive C:/);
  bad({ host: { 'C://a.sav': save } }, /is not a path on the guest's drive C:/);
  bad({ joiner: { 'C:/a.sav': 'AAAA' } }, /files\.joiner: "C:\/a\.sav" must be the file's bytes/);
  bad({ joiner: { 'C:/a.sav': new Uint8Array(0) } }, /must be the file's bytes/);
  // Files are for a hosted and joined game: a page alone starts from nothing.
  assert.throws(() => checkSession({ solo: { script: [], expect: () => true, what: 'x' }, files: { host: { 'C:/a.sav': save } } }, KEYS, 'x.mjs'), /files without host, join and joined/);
});

test('files given as a function are read only when the test needs them', () => {
  const full = { host: [{ key: 'ok' }], join: [{ key: 'ok' }], joined: event('accept', 'rfcomm', 0) };
  const save = Buffer.from([1, 2, 3]);
  let reads = 0;
  const session = { ...full, files: () => { reads++; return { joiner: { 'C:/a.sav': save } }; } };
  // Loading and checking the session does not read them (a save kept in the
  // private repository, which may not be checked out).
  checkSession(session, KEYS);
  assert.equal(reads, 0);
  assert.deepEqual(sessionFiles(session, 'x.mjs'), { joiner: { 'C:/a.sav': save } });
  assert.equal(reads, 1);
  assert.equal(sessionFiles(full, 'x.mjs'), null);
  assert.deepEqual(sessionFiles({ ...full, files: { host: { 'C:/a.sav': save } } }), { host: { 'C:/a.sav': save } });
  // What it returns is checked as files, and why it could not is passed on.
  assert.throws(() => sessionFiles({ ...full, files: () => ({ host: {} }) }, 'x.mjs'), /x\.mjs: files\.host must map a path/);
  assert.throws(() => sessionFiles({ ...full, files: () => { throw new Error('the save private/tests/net/x.sav is not here'); } }), /is not here/);
});

test('session files load, and say why when they do not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netcheck-'));
  try {
    const write = (name, text) => { fs.writeFileSync(path.join(dir, name), text); return path.join(dir, name); };
    const good = write('good.mjs', "export default ({ event, hosting }) => ({ host: [{ key: 'ok', until: hosting }], join: [{ key: 'ok' }], joined: event('accept', 'rfcomm', 0) });\n");
    const session = await loadSession(good, KEYS);
    assert.equal(hasGame(session), true);
    assert.equal(session.host[0].until, hosting);

    await assert.rejects(loadSession(path.join(dir, 'none.mjs'), KEYS), /there is no session file .*none\.mjs/);
    await assert.rejects(loadSession(write('syntax.mjs', 'export default ( => {};\n'), KEYS), /syntax\.mjs does not load/);
    await assert.rejects(loadSession(write('table.mjs', 'export default { host: [] };\n'), KEYS), /the default export must be a function/);
    await assert.rejects(loadSession(write('throws.mjs', 'export default ({ nothing }) => ({ host: nothing.x });\n'), KEYS), /throws\.mjs: its function threw/);
    await assert.rejects(loadSession(write('half.mjs', 'export default () => ({ host: [], join: [] });\n'), KEYS), /half\.mjs: host, join and joined go together/);

    // A file that changed is read again.
    const file = write('changes.mjs', "export default ({ hosting }) => ({ host: [{ wait: 1 }], join: [], joined: hosting });\n");
    assert.equal((await loadSession(file, KEYS)).host[0].wait, 1);
    fs.writeFileSync(file, "export default ({ hosting }) => ({ host: [{ wait: 2 }], join: [], joined: hosting });\n");
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    assert.equal((await loadSession(file, KEYS)).host[0].wait, 2);

    // With a cache one session lasts while the file stays as it is, so what
    // its functions keep between parts lasts too (the server mode's /play).
    const marks = write('marks.mjs', "export default ({ carried }) => { let before = null; return { host: [{ wait: 1, until: (s) => { before = carried(s); return false; } }], join: [], joined: () => before !== null }; };\n");
    const cache = new Map();
    const first = await loadSession(marks, KEYS, cache);
    first.host[0].until({ connections: [] });
    const again = await loadSession(marks, KEYS, cache);
    assert.equal(again, first);
    assert.equal(again.joined({}), true, 'the mark is still there');
    // Without one every load is a new session, as a tier wants.
    assert.equal((await loadSession(marks, KEYS)).joined({}), false);
    fs.utimesSync(marks, new Date(), new Date(Date.now() + 9000));
    const changed = await loadSession(marks, KEYS, cache);
    assert.notEqual(changed, first, 'a changed file makes a new session');
    assert.equal(changed.joined({}), false);

    // Shared modules and other files are not sessions.
    write('_shared.mjs', 'export const menu = [];\n');
    write('README.md', '');
    write('Upper.mjs', '');
    assert.deepEqual(sessionSlugs(dir), ['changes', 'good', 'half', 'marks', 'syntax', 'table', 'throws']);
    assert.deepEqual(sessionSlugs(path.join(dir, 'missing')), []);
    assert.equal(sessionFile(dir, 'good'), good);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('every session file in the folder loads and names a game of the catalogue', async () => {
  const slugs = sessionSlugs(SESSIONS);
  assert.ok(slugs.includes('rayman-3') && slugs.includes('call-of-duty'), 'the two first sessions are there');
  for (const slug of slugs) {
    const session = await loadSession(sessionFile(SESSIONS, slug), KEYS);
    const entryFile = path.join(ROOT, 'catalog', 'games', `${slug}.json`);
    assert.ok(fs.existsSync(entryFile), `${slug}.mjs: there is no catalog/games/${slug}.json`);
    const entry = JSON.parse(fs.readFileSync(entryFile, 'utf8'));
    assert.ok(entry.multiplayer && entry.multiplayer.modes.includes('bluetooth'), `${slug}: the catalogue entry lists no Bluetooth play`);
    // A game listed as playing needs the test that shows a game.
    if (hasGame(session) && entry.multiplayer.status === 'plays') assert.equal(typeof session.playing, 'function', `${slug}: listed as "plays", but the session has no "playing" test`);
  }
});

test('the level of a tier and of a game', () => {
  assert.deepEqual(LEVELS, ['broken', 'connects', 'plays']);
  assert.equal(tierLevel({ joined: false, playing: false, clean: false }), 'broken');
  assert.equal(tierLevel({ joined: true, playing: false, clean: false }), 'connects');
  // A connection without the "playing" test shows no game, however clean.
  assert.equal(tierLevel({ joined: true, playing: false, clean: true }), 'connects');
  // A game with a problem (bytes that differ, a close that never came) does not play.
  assert.equal(tierLevel({ joined: true, playing: true, clean: false }), 'connects');
  assert.equal(tierLevel({ joined: true, playing: true, clean: true }), 'plays');

  assert.equal(gameLevel([{ reached: 'plays' }, { reached: 'plays' }]), 'plays');
  assert.equal(gameLevel([{ reached: 'plays' }, { reached: 'connects' }]), 'connects');
  assert.equal(gameLevel([{ reached: 'broken' }, { reached: 'plays' }]), 'broken');
  // A tier that could not be carried out leaves the game without a level.
  assert.equal(gameLevel([{ reached: 'plays' }, { reached: null }]), null);
  assert.equal(gameLevel([{ reached: 'fine' }]), null);
  assert.equal(gameLevel([]), null);
});

test('the verdict against the catalogue entry', () => {
  const entry = (status) => ({ multiplayer: { modes: ['bluetooth'], status } });
  assert.deepEqual(verdict(entry('plays'), 'plays'), { listed: 'plays', expect: 'plays', pass: true, better: false });
  assert.deepEqual(verdict(entry('plays'), 'connects'), { listed: 'plays', expect: 'plays', pass: false, better: false });
  assert.deepEqual(verdict(entry('plays'), 'broken'), { listed: 'plays', expect: 'plays', pass: false, better: false });
  assert.deepEqual(verdict(entry('connects'), 'connects'), { listed: 'connects', expect: 'connects', pass: true, better: false });
  assert.deepEqual(verdict(entry('connects'), 'plays'), { listed: 'connects', expect: 'connects', pass: true, better: true });
  assert.deepEqual(verdict(entry('connects'), 'broken'), { listed: 'connects', expect: 'connects', pass: false, better: false });
  // Listed as broken: passes while it stays broken, and says when it does better.
  assert.deepEqual(verdict(entry('broken'), 'broken'), { listed: 'broken', expect: 'broken', pass: true, better: false });
  assert.deepEqual(verdict(entry('broken'), 'connects'), { listed: 'broken', expect: 'broken', pass: true, better: true });
  // Untested, or no field: nothing is expected, anything beyond broken is news.
  assert.deepEqual(verdict(entry('untested'), 'broken'), { listed: 'untested', expect: null, pass: true, better: false });
  assert.deepEqual(verdict(entry('untested'), 'plays'), { listed: 'untested', expect: null, pass: true, better: true });
  assert.deepEqual(verdict({}, 'connects'), { listed: null, expect: null, pass: true, better: true });
  assert.deepEqual(verdict(null, 'broken'), { listed: null, expect: null, pass: true, better: false });
  assert.deepEqual(verdict({ multiplayer: null }, 'broken'), { listed: null, expect: null, pass: true, better: false });
  // A run that could not be carried out never passes, whatever is listed.
  for (const status of ['plays', 'connects', 'broken', 'untested']) {
    assert.deepEqual(verdict(entry(status), null), { listed: status, expect: status === 'untested' ? null : status, pass: false, better: false });
  }
  assert.equal(verdict(entry('broken'), 'fine').pass, false);
});

test('the games of a run and the jobs of the workflow', () => {
  assert.deepEqual(parseGames('rayman-3, call-of-duty,,rayman-3'), ['rayman-3', 'call-of-duty']);
  assert.throws(() => parseGames(' , '), /at least one game/);
  assert.throws(() => parseGames('rayman-3,../x'), /not a game name: \.\.\/x/);
  assert.throws(() => parseGames('Rayman'), /not a game name/);

  const seven = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  assert.deepEqual(groups(seven, 1), [seven]);
  assert.deepEqual(groups(seven, 3), [['a', 'b'], ['c', 'd'], ['e', 'f', 'g']]);
  // Never more jobs than games, never an empty one, every game once.
  assert.deepEqual(groups(['a', 'b'], 4), [['a'], ['b']]);
  assert.deepEqual(groups(seven, 0), [seven]);
  assert.deepEqual(groups([], 4), []);
  for (let count = 1; count <= 9; count++) assert.deepEqual(groups(seven, count).flat(), seven);
});

// A game as nettest.mjs records it.
const game = (slug, more = {}) => ({ slug, title: slug.toUpperCase(), listed: 'plays', expect: 'plays', reached: 'plays', pass: true, better: false, seconds: 240,
  tiers: [{ tier: 2, pass: true, reached: 'plays', detail: 'fine' }, { tier: 3, pass: true, reached: 'plays', detail: 'fine' }], ...more });

test('the summary of a run over several games', () => {
  const stuck = { tier: 3, pass: false, reached: 'broken', detail: 'the host opened no listener; events [] (see tier3-a.png and tier3-b.png)' };
  const games = [
    game('rayman-3'),
    game('call-of-duty', { reached: 'broken', pass: false, tiers: [game('x').tiers[0], stuck] }),
    game('snakes', { listed: 'connects', expect: 'connects', better: true }),
    game('xanadu', { listed: 'untested', expect: null, reached: null, pass: false, tiers: [], error: 'time limit of 900 s reached' }),
  ];
  for (const one of games) one.detail = gameDetail(one);
  assert.equal(games[0].detail, 'tier 2: plays; tier 3: plays');
  assert.equal(games[1].detail, 'tier 2: plays; tier 3: broken, the host opened no listener; events [] (see tier3-a.png and tier3-b.png)');
  assert.equal(games[3].detail, 'time limit of 900 s reached');
  // A long finding is cut, a tier that could not be carried out says so.
  assert.equal(gameDetail({ tiers: [{ tier: 2, pass: false, reached: null, detail: 'x'.repeat(500) }] }, 40).length, 'tier 2: '.length + 40);
  assert.match(gameDetail({ tiers: [{ tier: 2, pass: false, reached: null, detail: 'no page' }] }), /^tier 2: not carried out, no page$/);

  const lines = summaryLines(games);
  assert.equal(lines.length, 6);
  assert.match(lines[0], /^game +listed +reached +result +time +what$/);
  assert.match(lines[1], /^rayman-3 +plays +plays +PASS +240 s  tier 2: plays; tier 3: plays$/);
  assert.match(lines[2], /^call-of-duty +plays +broken +FAIL /);
  assert.match(lines[3], /^snakes +connects +plays +BETTER /);
  assert.match(lines[4], /^xanadu +untested +- +FAIL +240 s  time limit of 900 s reached$/);
  assert.equal(lines[5], '2 of 4 passed, 2 failed; 1 did better than listed: update multiplayer.status in the catalogue');
  assert.equal(summaryLines([game('rayman-3')]).pop(), '1 of 1 passed');

  const markdown = summaryMarkdown([game('a', { title: 'A | B', detail: 'one\ntwo' })], 'Heading');
  assert.match(markdown, /^### Heading\n\n\| Game \| Listed \| Reached \| Result \| Time \| What \|\n\|---\|---\|---\|---\|---\|---\|\n/);
  assert.match(markdown, /\| A \\\| B \(`a`\) \| plays \| plays \| PASS \| 240 s \| one two \|\n\n1 of 1 passed\n$/);

  assert.equal(exitCode(games), 1);
  assert.equal(exitCode([games[0], games[2]]), 0);
  // No game is no pass.
  assert.equal(exitCode([]), 1);
});
