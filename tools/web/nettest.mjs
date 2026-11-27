// Multiplayer test of the player: the emulated Bluetooth between two pages.
//
//   node tools/web/nettest.mjs --out <dir> [options]
//
// Two pages of a headless browser each run an emulator, and this script is
// the relay between them: it takes every frame one emulator hands its page
// (Module.eka2l1OnNetSend) and gives it to the other
// (_eka2l1_web_net_receive), in order, every frame that waited in one call
// to the page (a busy game sends a hundred a second each way), and tells both that the link is up and
// who is in the room (_eka2l1_web_net_link, _eka2l1_web_net_peer). No relay
// server and none of the page's own multiplayer code is involved, so this
// tests the emulator's side alone: the exports, the Bluetooth sockets, device
// inquiry and service discovery. What each emulator makes of it is read from
// the control API, GET /v1/net.
//
// Tiers:
//   0  Two linked emulators learn each other's Bluetooth address and name, and
//      again after one's link went down and came back, after the page's
//      Restart on one of them, and when a guest starts long after the others
//      announced themselves. Needs no game knowledge: any game that starts
//      will do.
//   1  One page, not linked: Barakel started with Multiplayer:Yes, and Rayman 3
//      with "Host Game" chosen, listen on an RFCOMM channel (the emulator's
//      log of guest operations shows it), keep drawing, raise no error in the
//      page and start no link thread. Before Bluetooth worked without a link
//      the first stopped the emulator ("RuntimeError: null function") and the
//      second panicked, because the phone's Bluetooth switch read as off.
//      These are the session files with a `solo` part.
//   2  One game hosted on page A and joined on page B by the key scripts of
//      its session file (tools/web/net-sessions/<slug>.mjs; the README there
//      has the format): the host listens on a port that is not service
//      discovery (L2CAP port 1), both sides hold open connections, and with
//      both guests paused the bytes one end sent on each are the bytes the
//      other end received; no sequence error and no malformed frame was
//      counted; and when A is told that B left, A's connections close with
//      KErrDisconnected (-36) while its game keeps drawing, or, back on a
//      menu that is a still picture, draws again when keys are pressed. Guest
//      screenshots of both pages are written (tier2-a.png, tier2-b.png, and
//      tier2-a-after.png once B has left): look at them, the counters cannot
//      tell a match from an error message. When it misses or fails, both
//      pages' consoles, GET /v1/net and whole socket trace are kept too
//      (tier2-attempt1-a.log, -a-net.json, -a-trace.txt, and b's), and the
//      message has both pages' last events.
//   3  Tier 2 again, but nothing is done by this script: page A hosts a room
//      in the player's own Multiplayer dialog, page B opens the invite link
//      (room=CODE), and the frames cross the room relay of the dev server
//      (/net/). This is the whole path a visitor's game takes, short of the
//      deployed relay. B leaves by closing its tab. Screenshots are
//      tier3-a.png, tier3-b.png and tier3-a-after.png. Needs a player with
//      the Multiplayer dialog and a dev server with the relay.
//
// Tiers 2 and 3 also say how far the two games got ("reached"), in the words
// of the catalogue's multiplayer.status:
//   broken    the host did not listen, or the joiner did not reach it
//   connects  the host saw the joiner (the session's `joined`)
//   plays     both hold an open connection of the game, the session's
//             `playing` held (a session without one shows a connection, not a
//             game) and every check of the tier passed
// A tier passes when all its checks pass, whatever the catalogue says.
//
// With --all or --games the test runs tiers 2 and 3 for one game after the
// other, each with its own browsers and pages and its own time limit, writes
// each game's files to <out>/<slug>/, and judges every game against its
// catalogue entry instead: a game passes when it reaches at least its
// multiplayer.status, one listed as broken passes while it stays broken, one
// listed as untested (or not at all) always passes, and a game that did
// better than listed is marked BETTER, so that its entry can be updated. A
// game that could not be tried (missing files, a session file that does not
// load, pages that did not start, the time limit) fails whatever is listed.
// The table is printed at the end and is "games" in nettest.json.
//
//   --out DIR          results: nettest.json, the pages' consoles, screenshots
//   --tier LIST        which tiers to run, e.g. 0 or 0,2 (default: 0,1,2,3; with
//                      --all or --games 2,3, and only those two)
//   --game SLUG        the game for tiers 0, 2 and 3 (default: rayman-3); tiers
//                      2 and 3 need its session file. An N-Gage 2.0 game (the
//                      catalogue entry's "platform") is started on the phone:
//                      the device zip, the N-Gage application, 2 GB of memory
//   --session FILE     the session file to use for --game instead of the one
//                      in tools/web/net-sessions/: to try one that is not
//                      there yet (without --game, the game is the file's name)
//   --all              tiers 2 and 3 for every game that has a session file
//                      with host and join scripts
//   --games LIST       the same for these games only, e.g. rayman-3,call-of-duty
//   --summary FILE     with --all or --games: append the table to FILE as
//                      Markdown (a CI job's summary)
//   --browser NAME     chrome-software (default, Playwright's Chromium drawing
//                      on the CPU), chrome (the toolchain's Chrome on the GPU)
//                      or firefox (Playwright's Firefox): both pages, unless
//                      --joiner-browser names another for page B
//   --joiner-browser NAME   page B in a browser of its own, e.g. firefox: two
//                      players in different browsers
//   --site URL         tier 3 against a deployed site instead of a dev server:
//                      the pages are URL/play/?g=<game> and the relay is the
//                      site's own, e.g. --site https://n-ga.ge --tier 3
//   --port N           port for the dev server this tool starts (default: a free one)
//   --bin DIR          web build to test (default: eka2l1/build/web/bin of this
//                      checkout, else of $ARCADE_MAIN)
//   --assets DIR       folder with NGAGE.ROM and games/<slug>.zip (default:
//                      testdata/ of this checkout, else of $ARCADE_MAIN)
//   --time-limit SEC   give up after this long (default 2400); with --all or
//                      --games: for each game (default 900), and the run goes
//                      on with the next
//   --enhance PAGES    tiers 0 and 2, and --serve: on these pages (a, b or
//                      ab) the game's enhancement profile is loaded and its 3D
//                      drawn by the graphics card at the game's own size, the
//                      game's rasteriser skipped (the player's speed mode,
//                      docs/enhancements.md); a:2 for another size. Two games
//                      must stay in step when one of them is played that way
//   --log FILTER       the emulator's log filter (default *:warn), e.g. "*:info";
//                      the log is part of each page's console
//   --verbose          print the pages' consoles while it runs
//
// To work out a key script, or to look at what two linked games do, run it as
// a server instead of a test:
//
//   --serve PORT       start the pages, link them, then take commands over
//                      HTTP on 127.0.0.1:PORT until /quit
//   --pages N          with --serve: one page only, or three (a hosts, b and c
//                      join: ids 1, 2 and 3, named Ann, Bo and Cy)
//   --unlinked         with --serve: do not bring the link up
//   --relay            with --serve: this script is not the relay. Page a
//                      hosts a room in the player's own Multiplayer dialog and
//                      the others open its invite link, as in tier 3, so the
//                      frames cross the dev server's relay and the page's own
//                      code is in play: the device chooser is the page's
//                      dialog. /link, /unlink, /leave, /wire, /inject and
//                      /member have nothing to act on then
//   --phone PAGES      with --serve: these pages (e.g. c, or bc) are a phone's:
//                      its screen size and touch (Chromium's device emulation)
//
//   curl 'http://127.0.0.1:PORT/key?page=a&name=ok&hold=200&wait=1000'
//   curl 'http://127.0.0.1:PORT/shot?page=b&name=lobby'     guest screenshot -> DIR/lobby.png
//   curl 'http://127.0.0.1:PORT/net?page=a'                 GET /v1/net of that emulator
//   curl 'http://127.0.0.1:PORT/frames?page=a&ms=2000'      frames presented in that time
//   curl 'http://127.0.0.1:PORT/link'  /unlink              bring the link up or down on both
//   curl 'http://127.0.0.1:PORT/leave?page=a'               tell page a that the other left (with three pages
//                                                           &who=c names the one; without, b for a and a for the rest)
//   curl 'http://127.0.0.1:PORT/gone?page=c'                page c leaves the room: its link goes down, the others
//                                                           are told, nothing is carried to or from it (with --relay
//                                                           its tab is closed); /back?page=c puts it in again
//   curl 'http://127.0.0.1:PORT/choice?page=c'              GET /v1/net/choice: the device a game asks the player
//                                                           to choose (with more than one other member in the room)
//   curl 'http://127.0.0.1:PORT/choose?page=c&peer=1'       answer it for the player, or &cancel=1 (the page's own
//                                                           dialog is not involved: see /ui for that)
//   curl 'http://127.0.0.1:PORT/pageshot?page=c&name=list'  the page as the browser shows it -> DIR/list.png (with
//                                                           its dialogs; does not hold the page up as /shot does)
//   curl 'http://127.0.0.1:PORT/ui?page=c&click=%23cd-cancel'   a real click on an element of the page; &tap= a touch
//                                                           (a page of --phone), &press=ArrowDown a key of the keyboard,
//                                                           &pad=13 a gamepad with these buttons down (&pad= none: let go),
//                                                           &text=%23cd-list what an element says
//   curl 'http://127.0.0.1:PORT/restart?page=a'             the page's own Restart
//   curl 'http://127.0.0.1:PORT/undrawn?page=a&mode=1'      act as a page the browser does not draw: 1 no
//                                                           animation frames, 2 also without the timer that
//                                                           stands in for them, 0 normal again
//   curl 'http://127.0.0.1:PORT/console?page=a'             the last lines of its console
//   curl 'http://127.0.0.1:PORT/trace?page=a'               GET /v1/net/trace, all of it (&name=x: into DIR/x.txt)
//   curl 'http://127.0.0.1:PORT/evidence?name=x'            what a tier keeps when it misses, of every page:
//                                                           DIR/x-a.log, x-a-net.json, x-a-trace.txt, and b's
//   curl 'http://127.0.0.1:PORT/wire?page=a&clear=1'        the frames its emulator sent, as hex, oldest first
//                                                           (the format is in docs/multiplayer.md); clear=1 forgets them
//   curl 'http://127.0.0.1:PORT/inject?page=a&from=2&hex=b701...'   give its emulator a frame made by hand, as from
//                                                           member 2: with --pages 1 and /member?page=a&id=2 the
//                                                           script can play a phone, e.g. ask the game's service
//                                                           discovery any question
//   curl 'http://127.0.0.1:PORT/supply?page=a'              put the session file's `files` for that page on its
//                                                           drive and start its game again
//   curl 'http://127.0.0.1:PORT/play?part=host'             replay one part of the game's session file (host,
//                                                           join, start, play, playJoiner, afterLeave, solo) on
//                                                           the page it belongs to (a joiner's part on b, or with
//                                                           &page=c on c). The server keeps one session, so what
//                                                           one part notes a later part and /check still see; it
//                                                           makes a new one when the file changed (a module it
//                                                           imports is not read again: start over for that)
//   curl 'http://127.0.0.1:PORT/check'                      what the session's tests (joined, playing) and the
//                                                           helpers say about both pages now
//   curl 'http://127.0.0.1:PORT/reload?page=a'              the page again from the start: a new emulator
//   curl 'http://127.0.0.1:PORT/api?page=a&method=GET&target=/v1/session'   a control API call
//   python3 -I tools/re/dbg.py --control-port PORT --page b threads         the debugger on one of the pages
//   curl 'http://127.0.0.1:PORT/quit'
//
// Two more forms need no --out and start nothing:
//
//   --list             the games with a session file and what each has
//   --matrix N         one line for a workflow: the games of --all (or of
//                      --games) split into at most N jobs, as
//                      matrix={"games":["a,b","c,d"]}
//
// Exit code 0 when every tier that ran passed (with --all or --games: when
// every game passed), 1 when one failed, 2 when the command line is wrong. A
// test run always ends: every wait has a limit, and the browsers and the dev
// server are stopped. A server run ends with /quit.
import { chromium, devices, firefox } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rawRequest, sendRaw } from './controlraw.mjs';
import { PLATFORM_FILES, gameQuery, platformOf } from './gamecheck.mjs';
import { FLOW_LEAST_MS, FLOW_SAMPLE_MS, FrameQueue, HELPERS, PARTS, TRACE_PIECE, addSample, askUntil, eventNames, exitCode, firstLine, flowOf, gameDetail, gameLevel, groups, hasGame, loadSession, parseGames, relayStats, sessionFile,
  sessionFiles, sessionSlugs, summaryLines, summaryMarkdown, tierLevel, traffic, verdict, wholeTrace } from './netcheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SESSIONS_DIR = path.join(ROOT, 'tools', 'web', 'net-sessions');
const OPTIONS = { out: 'value', tier: 'value', game: 'value', session: 'value', all: 'flag', games: 'value', summary: 'value', browser: 'value', 'joiner-browser': 'value', site: 'value', port: 'value',
  bin: 'value', assets: 'value', 'time-limit': 'value', serve: 'value', pages: 'value', unlinked: 'flag', relay: 'flag', phone: 'value', log: 'value', verbose: 'flag', list: 'flag', matrix: 'value', enhance: 'value' };
const BROWSER_NAMES = ['chrome-software', 'chrome', 'firefox'];

function usage(message) {
  console.error(`${message}\nusage: node tools/web/nettest.mjs --out <dir> [--tier 0,1,2,3] [--game SLUG] [--session FILE] [--all | --games a,b] [--summary FILE] [--browser ${BROWSER_NAMES.join('|')}] [--joiner-browser ${BROWSER_NAMES.join('|')}] [--site URL] [--port N] [--bin DIR] [--assets DIR] [--time-limit SEC] [--log FILTER] [--verbose] [--serve PORT [--pages 1|3] [--unlinked] [--relay] [--phone PAGES]]\n       node tools/web/nettest.mjs --list | --matrix N [--games a,b]`);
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
const listing = Boolean(args.list || args.matrix !== undefined);
if (!args.out && !listing) usage('--out is required');
for (const name of ['browser', 'joiner-browser']) {
  if (args[name] && !BROWSER_NAMES.includes(args[name])) usage(`unknown browser: ${args[name]} (--${name} takes ${BROWSER_NAMES.join(', ')})`);
}
for (const name of ['port', 'time-limit', 'serve', 'matrix']) {
  if (args[name] !== undefined && !(Number(args[name]) > 0)) usage(`--${name} must be a positive number`);
}
if (args.pages !== undefined && !['1', '2', '3'].includes(args.pages)) usage('--pages must be 1, 2 or 3');
if ((args.pages !== undefined || args.relay || args.phone !== undefined) && args.serve === undefined) usage('--pages, --relay and --phone go with --serve');
if (args.phone !== undefined && !/^[abc]{1,3}$/.test(args.phone)) usage('--phone takes the pages, as c or bc');
if (args.relay && (args.unlinked || args.pages === '1')) usage('--relay needs two or three pages, and they are linked by the room');
if (args.enhance !== undefined && !/^(a|b|ab)(:[1-8])?$/.test(args.enhance)) usage('--enhance takes the pages (a, b or ab), optionally with a size, as a:2');
// One game after the other, each judged against its catalogue entry.
const several = Boolean(args.all || args.games);
if (args.all && args.games) usage('--all and --games exclude each other');
for (const name of ['game', 'session', 'serve']) {
  if (several && args[name] !== undefined) usage(`--${name} does not go with --${args.all ? 'all' : 'games'}`);
}
if (args.summary && !several) usage('--summary goes with --all or --games');
let gamesGiven = null;
try {
  if (args.games) gamesGiven = parseGames(args.games);
} catch (error) {
  usage(error.message);
}
const tiers = String(args.tier === undefined ? (several ? '2,3' : '0,1,2,3') : args.tier).split(',').map((text) => text.trim());
if (!tiers.length || tiers.some((tier) => !['0', '1', '2', '3'].includes(tier))) usage(`--tier takes 0, 1, 2 and 3: ${args.tier}`);
if (several && tiers.some((tier) => tier !== '2' && tier !== '3')) usage(`--${args.all ? 'all' : 'games'} runs tiers 2 and 3 only: ${args.tier}`);
const site = args.site ? args.site.replace(/\/+$/, '') : null;
if (site && !/^https?:\/\//.test(site)) usage(`--site takes the address of a site: ${args.site}`);
if (site && (args.serve || tiers.some((tier) => tier !== '3'))) usage('--site runs tier 3 only: add --tier 3');
const game = args.game || (args.session ? path.basename(args.session).replace(/\.mjs$/, '') : 'rayman-3');
// The name becomes part of file names and of a URL.
if (!/^[a-z0-9-]+$/.test(game)) usage(`not a game name: ${game}${args.game ? '' : ' (name the game with --game)'}`);

// Set by tools/env.sh. A worktree has neither the web build nor testdata/; the
// main checkout does.
const MAIN = process.env.ARCADE_MAIN || ROOT;
const firstWith = (file, ...folders) => folders.find((folder) => fs.existsSync(path.join(folder, file))) || folders[0];
const binDir = path.resolve(args.bin || firstWith('eka2l1_web.wasm', path.join(ROOT, 'eka2l1', 'build', 'web', 'bin'), path.join(MAIN, 'eka2l1', 'build', 'web', 'bin')));
const assetsDir = path.resolve(args.assets || firstWith('NGAGE.ROM', path.join(ROOT, 'testdata'), path.join(MAIN, 'testdata')));
const outRoot = path.resolve(args.out || '.');
// Where the files of the game under way go: <out>, or <out>/<slug> when
// several games run.
let outDir = outRoot;
const browserName = args.browser || 'chrome-software';
const joinerName = args['joiner-browser'] || browserName;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const START_MS = 150000; // a game from an empty page to its first frame
const ANSWER_MS = 30000; // one question to a page
const KERR_DISCONNECTED = -36;

// --- what the games need ---------------------------------------------------------
//
// A game's key scripts are in its session file, tools/web/net-sessions/
// <slug>.mjs (the README there has the format). They are in the catalogue's
// form, { key, hold, wait, repeat }, with two additions: `until`, a test of
// the emulator's GET /v1/net that ends the repeats of a step as soon as it
// holds, and `page`, which presses a step on the other page. A script starts
// once the game has drawn its first frame. Two emulators on a loaded machine
// run at half speed and lose a key press now and then, so the scripts avoid
// presses that do harm when one before them was lost, and each stage is
// checked in /v1/net before the next begins. A tier whose script missed is
// tried a second time with fresh pages.

const { gamePort, hosting, open } = HELPERS;

// The key names a script may use: the catalogue's.
const KEY_NAMES = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalog', 'schema.json'), 'utf8')).$defs.key.enum;

// The catalogue entry of a game, or null when it has none (or it cannot be read).
const entries = new Map();
function entryOf(slug) {
  if (!entries.has(slug)) {
    let entry = null;
    try {
      entry = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalog', 'games', `${slug}.json`), 'utf8'));
    } catch { /* a game that is not in the catalogue is started as an original N-Gage game */ }
    entries.set(slug, entry && typeof entry === 'object' ? entry : null);
  }
  return entries.get(slug);
}

// How long a game may take from an empty page to its first frame: what its
// entry allows the per-game test, and more, since two emulators start here.
function startMs(slug) {
  const entry = entryOf(slug);
  const own = entry && entry.test && entry.test.timeoutMs > 0 ? entry.test.timeoutMs : 0;
  return Math.max(START_MS, Math.round(own * 1.5));
}

// The session file of a game: the one given with --session for the game it
// was given for, else the one in the folder.
const sessionPath = (slug) => (args.session && slug === game ? path.resolve(args.session) : sessionFile(SESSIONS_DIR, slug));
const sessionOf = (slug, cache = null) => loadSession(sessionPath(slug), KEY_NAMES, cache);

// The files a game is started from, each with what to do when it is missing.
function filesOf(slug) {
  return [
    ...Object.values(PLATFORM_FILES[platformOf(entryOf(slug))]).map((file) => [path.join(assetsDir, ...file.split('/')), `fetch it with tools/assets/fetch.py --fw ${slug} or pass --assets`]),
    [path.join(assetsDir, 'games', `${slug}.zip`), 'fetch it with tools/assets/fetch.py, pack it with tools/games/pack.py, or pass --assets'],
  ];
}

// --- the run ---------------------------------------------------------------------

const started = Date.now();
const results = []; // the tiers of --game
const games = []; // the games of --all or --games
let browser = null;
let joinerBrowser = null; // page B's own browser, with --joiner-browser
const versions = { browser: null, joiner: null };
let server = null;
let serverPort = 0;
let ended = false;
// The game under way when several run: what ends it early (the time limit, a
// browser that went away) is written to `aborted`, and every question to one
// of its pages then fails, so that what is left of it stops by itself.
let current = { aborted: null, players: new Set(), tier: null };

// A page, a browser or the dev server that did not answer in time: the
// machine's doing, which says nothing about a game.
class NoAnswer extends Error {}

function withTimeout(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new NoAnswer(`${what}: no answer in ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function end(code) {
  if (ended) return;
  ended = true;
  try {
    fs.mkdirSync(outRoot, { recursive: true });
    fs.writeFileSync(path.join(outRoot, 'nettest.json'), JSON.stringify({
      pass: code === 0, seconds: Math.round((Date.now() - started) / 1000),
      browser: browserName, browserVersion: versions.browser, joinerBrowser: joinerName, joinerBrowserVersion: versions.joiner,
      bin: site ? null : binDir, site,
      ...(several ? { games } : { game, ...(results.some((tier) => 'reached' in tier) ? judged(game, results) : {}), tiers: results }),
    }, null, 2) + '\n');
  } catch (error) {
    console.error(`could not write the result to ${outRoot}: ${error.message}`);
    code = code || 1;
  }
  await quitBrowsers();
  if (server) server.kill('SIGKILL');
  process.exit(code);
}

process.on('exit', () => { if (server) server.kill('SIGKILL'); });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => { console.error(`interrupted by ${signal}`); end(1); });
}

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

// Starts tools/web/devserver.py and resolves to its port once it serves, the
// way gametest.mjs does.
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

    // "serving ..." is the server's own word that it has the port: an answer
    // on the port could come from somebody else's server, with another build.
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

// What the tiers 2 and 3 that ran say about a game, against its catalogue
// entry: how far it got, what the entry says, and whether that is better.
function judged(slug, tierResults) {
  const reached = gameLevel(tierResults.filter((tier) => 'reached' in tier));
  const { listed, better } = verdict(entryOf(slug), reached);
  return { listed, reached, better };
}

const LAUNCH = { headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };
const BROWSERS = {
  'chrome-software': () => chromium.launch({ ...LAUNCH, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }),
  chrome: async () => chromium.launch({ ...LAUNCH, executablePath: toolchainChrome(), args: ['--use-gl=angle', '--use-angle=gl-egl', '--enable-gpu', '--ignore-gpu-blocklist'] }),
  firefox: () => firefox.launch({ ...LAUNCH, firefoxUserPrefs: { 'media.autoplay.default': 0, 'gfx.webrender.all': true } }),
};

// Starts the browser of page A and, when --joiner-browser names another, the
// one of page B. `gone(what)` is called when one of them goes away by itself.
async function launch(gone) {
  browser = await withTimeout(BROWSERS[browserName](), 60000, `starting ${browserName}`);
  versions.browser = browser.version();
  const mine = browser;
  mine.on('disconnected', () => { if (!ended && browser === mine) gone('the browser went away'); });
  if (joinerName !== browserName) {
    joinerBrowser = await withTimeout(BROWSERS[joinerName](), 60000, `starting ${joinerName}`);
    const theirs = joinerBrowser;
    theirs.on('disconnected', () => { if (!ended && joinerBrowser === theirs) gone("the joiner's browser went away"); });
  }
  versions.joiner = (joinerBrowser || browser).version();
}

// Closing can hang when a browser is stuck; the exit kills what is left.
async function quitBrowsers() {
  const old = [joinerBrowser, browser];
  joinerBrowser = null;
  browser = null;
  for (const one of old) if (one) await Promise.race([one.close().catch(() => {}), sleep(5000)]);
}

// --- one page with one emulator ----------------------------------------------------

class Player {
  constructor(label, id, name) {
    this.label = label; // 'a', 'b' or (in the server mode) 'c', for file names and messages
    this.role = label === 'a' ? 'host' : 'joiner'; // what a script step's `page` calls it
    this.run = current; // the game it belongs to
    this.samples = []; // its traffic at the last reads of /v1/net, for the flow
    this.lastRead = 0; // when /v1/net was last read
    this.sampler = null; // the timer that reads it while nothing else does
    this.id = id; // its id in the room, as a relay would give it
    this.name = name; // the device name the other side's game shows
    this.context = null;
    this.page = null;
    this.console = [];
    this.errors = []; // uncaught errors in the page: any one fails the tier
    this.crashed = false; // its process died: the browser's or the machine's doing
    this.other = null; // the page a script step's `page` means: the joiner (b) for the host, the host for a joiner
    this.others = []; // every other page of the room: where this one's frames go
    this.away = false; // it left the room (/gone): nothing is carried to or from it
    this.sent = 0; // frames the emulator handed its page
    this.wire = []; // the last of them, as hex, for /wire
    this.muted = false; // the relay loses what this page sends
    this.queues = new Map(); // other page -> the frames of this one on their way to it, in order (FrameQueue)
    this.codes = null;
    this.slug = null;
  }

  // Resolves when every frame this page's emulator sent so far has been
  // handed over: the page has passed them all to this script (it waits for a
  // call under way to end), and the queues have delivered them. Waits at
  // most `ms` for the page.
  async settled(ms = 10000) {
    const deadline = Date.now() + ms;
    while (this.page && Date.now() < deadline) {
      const left = await this.ask(() => { const relay = window.__nettestOut; return relay ? relay.out.length + (relay.busy ? 1 : 0) : 0; }, null, 'the frames on their way').catch(() => 0);
      if (!left) break;
      await sleep(50);
    }
    await Promise.all([...this.queues.values()].map((queue) => queue.drained()));
  }

  // The frames on their way from this page to `other`.
  queueTo(other) {
    if (!this.queues.has(other)) {
      this.queues.set(other, new FrameQueue((frames) => other.receive(this.id, frames), {
        failed: (error, count) => other.record(`[nettest] could not deliver ${count} frame${count === 1 ? '' : 's'}: ${firstLine(error)}`),
      }));
    }
    return this.queues.get(other);
  }

  record(line) {
    if (args.verbose) console.log(`  ${this.label}: ${line.slice(0, 300)}`);
    this.console.push(line.length > 600 ? `${line.slice(0, 600)}…` : line);
    if (this.console.length > 2000) this.console.shift();
  }

  // A question to the page. `stopped`: also of a game that was stopped, for
  // the last look at it.
  ask(fn, arg, what = 'the page', stopped = false) {
    if (this.run.aborted && !stopped) return Promise.reject(new Error(this.run.aborted));
    if (!this.page) return Promise.reject(new Error(`page ${this.label} is closed`));
    return withTimeout(this.page.evaluate(fn, arg), ANSWER_MS, `${what} (page ${this.label})`);
  }

  // A fresh browser context per page, so that each is the visible tab of its
  // own window: the player pauses the emulator of a hidden tab.
  // `query` is added to the address; `settings` is what the page finds saved
  // from an earlier visit (the player's name in a room, for tier 3).
  async open(slug, query = '', settings = null) {
    if (this.run.aborted) throw new Error(this.run.aborted);
    this.slug = slug;
    this.run.players.add(this);
    // A page of --phone has a phone's screen and its touch; the others a window's.
    const phone = (args.phone || '').includes(this.label);
    this.context = await (this.label !== 'a' && joinerBrowser ? joinerBrowser : browser).newContext(phone ? { ...devices['Pixel 7'] } : { viewport: { width: 900, height: 700 } });
    this.page = await this.context.newPage();
    this.page.on('console', (message) => this.record(`[${message.type()}] ${message.text()}`));
    this.page.on('pageerror', (error) => { this.record(`[pageerror] ${error.message}`); this.errors.push(firstLine(error)); });
    this.page.on('crash', () => { this.record('[crash]'); this.crashed = true; this.errors.push("the page's process died"); });

    // The page's end of the relay: the frames its emulator sent since the
    // last call, oldest first, each [destination, bytes as base64].
    await this.page.exposeFunction('__nettestSend', (frames) => {
      const going = new Map(); // other page -> its frames of this call, in order
      for (const [dst, base64] of frames) {
        this.sent++;
        // The last frames this emulator sent, for /wire of the server mode.
        this.wire.push({ dst, hex: Buffer.from(base64, 'base64').toString('hex') });
        if (this.wire.length > 256) this.wire.shift();
        if (this.muted || this.away) continue;
        for (const other of this.others) {
          if (!other.page || other.away || (dst !== 0 && dst !== other.id)) continue;
          if (!going.has(other)) going.set(other, []);
          going.get(other).push(base64);
        }
      }
      // One queue per direction: a frame is handed over after the ones before
      // it, all that wait in one call (netcheck.mjs, FrameQueue).
      for (const [other, list] of going) this.queueTo(other).pushAll(list);
    });

    if (settings) {
      await this.page.addInitScript((saved) => {
        try { localStorage.setItem('eka2l1.settings.v1', JSON.stringify(saved)); } catch { /* the page then uses its defaults */ }
      }, settings);
    }
    const log = args.log ? `&log=${encodeURIComponent(args.log)}` : '';
    // On a site the page takes the game's platform from the catalogue itself.
    // Here an N-Gage 2.0 game names the phone's files instead of the ROM, as
    // in the per-game test, and the page then starts with a phone's memory.
    const url = site ? `${site}/play/?g=${slug}&persist=0${log}${query}`
      : `http://127.0.0.1:${serverPort}/${gameQuery(entryOf(slug), slug)}${log}${query}`;
    const response = await this.page.goto(url, { timeout: 60000 });
    if (!response || !response.ok()) throw new Error(`page ${this.label} did not load (HTTP ${response ? response.status() : 'no response'})`);
  }

  // Resolves when the game has presented a frame. With `bridge` this script
  // becomes the page's relay; without, the page's own multiplayer code keeps
  // the emulator's frames.
  async running(timeoutMs = START_MS, bridge = true) {
    timeoutMs = Math.max(timeoutMs, startMs(this.slug));
    const opened = Date.now();
    for (;;) {
      const state = await this.ask(() => {
        const p = window.eka2l1Page || null;
        const status = document.getElementById('status');
        const up = Boolean(p && p.emu && p.emu.module);
        return { status: status ? status.textContent : '', error: Boolean(status && status.classList.contains('error')),
          app: p && p.app ? p.app.name : null, frames: up ? p.emu.frames() : -1 };
      }).catch(() => ({ status: '', error: false, app: null, frames: -1 }));
      if (this.run.aborted) throw new Error(this.run.aborted);
      if (state.error) throw new Error(`page ${this.label} reported: ${state.status}`);
      if (this.errors.length) throw new Error(`page ${this.label}: ${this.errors[0]}`);
      if (state.app && state.frames > 0) break;
      if (Date.now() - opened > timeoutMs) throw new Error(`${this.slug} did not start on page ${this.label} within ${Math.round(timeoutMs / 1000)} s (status: "${state.status}")`);
      await sleep(250);
    }
    // The key table is beside the page's script, which on a site is in the
    // player's per-build folder.
    this.codes = await this.ask(async () => {
      const app = document.querySelector('script[type="module"][src*="app.js"]');
      return (await import(new URL('eka2l1-client.js', app ? app.src : location.href).href)).KEYS;
    }, null, 'key table');

    // The emulator's frames for the other player leave through this callback.
    // The module is reached the way the page itself holds it; the page's own
    // sources are not involved.
    const supported = await this.ask((own) => {
      const module = window.eka2l1.module;
      if (typeof module._eka2l1_web_net_link !== 'function') return false;
      if (!own) return true;
      // One call to the script at a time, with every frame that came while
      // the one before was under way: a call per frame cost the page's main
      // thread more than a busy game leaves it.
      // window.__nettestOut is read by settled().
      const relay = { out: [], busy: false };
      window.__nettestOut = relay;
      const flush = () => {
        if (relay.busy || !relay.out.length) return;
        relay.busy = true;
        new Promise((resolve) => resolve(window.__nettestSend(relay.out.splice(0)))).catch(() => {}).finally(() => { relay.busy = false; flush(); });
      };
      module.eka2l1OnNetSend = (dst, bytes) => {
        let binary = '';
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        relay.out.push([dst, btoa(binary)]);
        flush();
      };
      return true;
    }, bridge, 'installing the send callback');
    if (!supported) throw new Error('this build has no multiplayer exports (_eka2l1_web_net_link)');
    this.sample();
  }

  // Reads /v1/net every FLOW_SAMPLE_MS while no other read did, so that the
  // flow a session's test reads is always that of the last seconds.
  sample() {
    if (this.sampler) return;
    let reading = false; // one read at a time: a page that stalls is not asked again and again
    this.sampler = setInterval(() => {
      if (reading || !this.page || this.run.aborted || Date.now() - this.lastRead < FLOW_SAMPLE_MS - 250) return;
      reading = true;
      this.net().catch(() => {}).finally(() => { reading = false; });
    }, FLOW_SAMPLE_MS / 2);
    this.sampler.unref();
  }

  // Hands frames that member `src` sent to this page's emulator, in order,
  // each as one frame: a list of base64 texts (or one).
  receive(src, frames) {
    return this.ask(([from, list]) => {
      const module = window.eka2l1.module;
      const most = list.reduce((longest, text) => Math.max(longest, text.length), 1);
      const at = module._malloc(most); // base64 is longer than its bytes
      try {
        for (const text of list) {
          const binary = atob(text);
          // Made again for each frame: the memory may have grown.
          const heap = new Uint8Array(module.wasmMemory.buffer, at, binary.length);
          for (let i = 0; i < binary.length; i++) heap[i] = binary.charCodeAt(i);
          module._eka2l1_web_net_receive(from, at, binary.length);
        }
      } finally {
        module._free(at);
      }
    }, [src, Array.isArray(frames) ? frames : [frames]], 'delivering frames');
  }

  // The link comes up for this page, as member `id` under `name`; or down.
  link(up = true) {
    return this.ask(([id, name]) => {
      const module = window.eka2l1.module;
      const size = module.lengthBytesUTF8(name) + 1;
      const at = module._malloc(size);
      module.stringToUTF8(name, at, size);
      module._eka2l1_web_net_link(id, at);
      module._free(at);
    }, [up ? this.id : 0, this.name], 'link');
  }

  peer(id, present) {
    return this.ask(([peer, there]) => window.eka2l1.module._eka2l1_web_net_peer(peer, there ? 1 : 0), [id, present], 'peer');
  }

  async net() {
    const text = await this.ask(async () => {
      const response = await window.eka2l1.request('GET', '/v1/net');
      return response.status === 200 ? new TextDecoder().decode(response.body) : null;
    }, null, 'GET /v1/net');
    if (!text) throw new Error(`page ${this.label}: GET /v1/net failed (a build without multiplayer?)`);
    const state = JSON.parse(text);
    // Not part of /v1/net: the traffic between this read and those of the
    // last seconds (netcheck.mjs), for a session's tests.
    const at = Date.now();
    this.lastRead = at;
    this.samples = addSample(this.samples, { at, ...traffic(state) });
    state.flow = flowOf(this.samples);
    return state;
  }

  // GET /v1/net/trace, all of it, in pieces: through /api it would be cut.
  // Null from a build without it. `stopped`: see ask().
  trace(stopped = false) {
    return wholeTrace((after, max) => this.ask(async (target) => {
      const response = await window.eka2l1.request('GET', target);
      return response.status === 200 ? new TextDecoder().decode(response.body) : null;
    }, `/v1/net/trace?after=${after}&max=${max}`, 'GET /v1/net/trace', stopped), TRACE_PIECE);
  }

  // What is needed to find out why a tier missed, into files named
  // <name>-<page>: the console (.log), GET /v1/net (-net.json) and the whole
  // socket trace (-trace.txt). Returns the names written; never throws.
  async keep(name, stopped = true) {
    const written = [];
    const write = (file, text) => {
      try {
        fs.writeFileSync(path.join(outDir, file), text);
        written.push(file);
      } catch (error) {
        console.error(`could not write ${file}: ${error.message}`);
      }
    };
    write(`${name}-${this.label}.log`, `${this.console.join('\n')}\n`);
    if (!this.page) return written;
    const state = await this.ask(async () => {
      const response = await window.eka2l1.request('GET', '/v1/net');
      return response.status === 200 ? new TextDecoder().decode(response.body) : null;
    }, null, 'GET /v1/net', stopped).catch((error) => JSON.stringify({ error: firstLine(error) }));
    if (state) write(`${name}-${this.label}-net.json`, `${state}\n`);
    const trace = await this.trace(stopped).catch((error) => `# ${firstLine(error)}\n`);
    write(`${name}-${this.label}-trace.txt`, trace === null ? '# this build has no GET /v1/net/trace\n' : trace);
    return written;
  }

  frames() {
    return this.ask(() => window.eka2l1Page.emu.frames(), null, 'frames');
  }

  // The device a game asks the player to choose: GET /v1/net/choice, or null
  // from a build without it.
  choice() {
    return this.ask(async () => {
      const response = await window.eka2l1.request('GET', '/v1/net/choice');
      return response.ok ? response.json() : null;
    }, null, 'GET /v1/net/choice');
  }

  // The answer to it, given to the emulator as the page's dialog gives it:
  // { peer } or { cancel: true }. The request's number is read first.
  async choose(answer) {
    const waiting = await this.choice();
    if (!waiting || !waiting.request) return { status: 409, body: 'no request waits for a choice' };
    return this.ask(async (body) => {
      const response = await window.eka2l1.request('POST', '/v1/net/choice', body);
      return { status: response.status, body: response.text() };
    }, { request: waiting.request, ...answer }, 'POST /v1/net/choice');
  }

  // The page as the browser shows it, dialogs and all. Unlike shot() it does
  // not keep the page's main thread, which carries the link, busy.
  async pageShot(name) {
    if (!this.page) throw new Error(`page ${this.label} is closed`);
    const file = path.join(outDir, `${name}.png`);
    await withTimeout(this.page.screenshot({ path: file }), ANSWER_MS, `page screenshot (page ${this.label})`);
    return file;
  }

  // A gamepad for the page: the standard layout with the buttons of `down`
  // pressed. The first call replaces navigator.getGamepads for good.
  pad(down) {
    return this.ask((buttons) => {
      const state = { id: 'nettest pad', index: 0, connected: true, mapping: 'standard', timestamp: performance.now(), axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 17 }, (unused, index) => ({ pressed: buttons.includes(index), touched: buttons.includes(index), value: buttons.includes(index) ? 1 : 0 })) };
      window.__nettestPad = state;
      if (!window.__nettestPadInstalled) {
        window.__nettestPadInstalled = true;
        navigator.getGamepads = () => [window.__nettestPad];
      }
    }, down, 'gamepad');
  }

  // Makes the emulator act as in a page the browser does not draw (a tab in
  // the background, a covered window): see eka2l1_web_debug_animation_frames.
  // False when the build has no such switch.
  undrawn(mode) {
    return this.ask((value) => {
      const module = window.eka2l1.module;
      if (typeof module._eka2l1_web_debug_animation_frames !== 'function') return false;
      module._eka2l1_web_debug_animation_frames(value);
      return true;
    }, mode, 'undrawn');
  }

  // Frames presented within `ms`.
  async framesIn(ms) {
    const first = await this.frames();
    await sleep(ms);
    return (await this.frames()) - first;
  }

  visible() {
    return this.ask(() => document.visibilityState, null, 'visibility');
  }

  async session() {
    return this.ask(async () => {
      const response = await window.eka2l1.request('GET', '/v1/session');
      return response.ok ? response.json() : null;
    }, null, 'GET /v1/session');
  }

  async press(key, hold = 200) {
    if (!(key in this.codes)) throw new Error(`no such key: ${key}`);
    await this.ask(([code]) => window.eka2l1.key(code, true), [this.codes[key]], 'key down');
    await sleep(hold);
    await this.ask(([code]) => window.eka2l1.key(code, false), [this.codes[key]], 'key up');
  }

  // Replays a key script here; a step with `page` is pressed on the page of
  // that name, which is this one or the other.
  async play(script) {
    for (const step of script) {
      const who = !step.page || step.page === this.role ? this : this.other;
      if (!who || !who.page) throw new Error(`a step for the ${step.page}'s page, and there is none`);
      for (let i = 0; i < (step.repeat || 1); i++) {
        if (step.until) {
          // A test that read the flow while it was unknown (a page's first
          // seconds) is asked again once there is a rate.
          const [held, unknown] = askUntil(step.until, await who.net());
          if (held) break;
          if (unknown) {
            await sleep(FLOW_LEAST_MS + 100);
            if (step.until(await who.net())) break;
          }
        }
        if (step.key) await who.press(step.key, step.hold || 200);
        await sleep(step.wait === undefined ? 1000 : step.wait);
        for (const player of [this, who]) {
          if (player.errors.length) throw new Error(`page ${player.label}: ${player.errors[0]}`);
        }
        if (this.run.aborted) throw new Error(this.run.aborted);
      }
    }
  }

  // The page's own Restart: the guest is torn down and the game launched again.
  // Returns when the new guest has drawn; whether the game then carries on is
  // the game's affair (Rayman 3 does not: it stays on its loading picture
  // after a Restart, with or without multiplayer).
  async restart() {
    await withTimeout(this.page.evaluate(() => window.eka2l1Page.restart()), 120000, `restart (page ${this.label})`);
    const before = await this.frames();
    const deadline = Date.now() + startMs(this.slug);
    while ((await this.frames()) - before < 2) {
      if (Date.now() > deadline) throw new Error(`${this.slug} drew nothing after a restart on page ${this.label}`);
      await sleep(250);
    }
  }

  // Puts files on the guest's drive (a session's `files` for this page: a
  // save, for a game whose Bluetooth play needs progress) and starts the game
  // again, since a game reads its save when it starts.
  async supply(files) {
    for (const [guestPath, bytes] of Object.entries(files)) {
      const status = await this.ask(async ([target, base64]) => {
        const body = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        return (await window.eka2l1.request('PUT', target, body)).status;
      }, [`/v1/files?path=${encodeURIComponent(guestPath)}`, Buffer.from(bytes).toString('base64')], `PUT ${guestPath}`);
      if (status !== 200) throw new Error(`page ${this.label}: ${guestPath} was not written (status ${status})`);
    }
    await this.restart();
  }

  // Stops or resumes the guest. While it is stopped it sends nothing.
  emulator(verb) {
    return this.ask(async (what) => (await window.eka2l1.request('POST', `/v1/emulator/${what}`)).status, verb, verb);
  }

  // The emulator's own screenshot of the guest's screen. `stopped`: see ask().
  async shot(name, stopped = false) {
    const bytes = await this.ask(async () => {
      const response = await window.eka2l1.request('GET', '/v1/screenshot');
      return response.status === 200 ? Array.from(response.body) : null;
    }, null, 'screenshot', stopped);
    if (!bytes) return null;
    const file = path.join(outDir, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(bytes));
    return file;
  }

  saveConsole(name) {
    fs.writeFileSync(path.join(outDir, `${name}.log`), this.console.join('\n') + '\n');
  }

  async close() {
    const context = this.context;
    if (this.sampler) clearInterval(this.sampler);
    this.sampler = null;
    this.context = null;
    this.page = null;
    this.run.players.delete(this);
    if (context) await Promise.race([context.close().catch(() => {}), sleep(5000)]);
  }
}

// Two pages with the same game, each the other's relay.
// --enhance: the game's 3D drawn by the graphics card on this page.
async function enhancePage(player, slug) {
  const wanted = /^(a|b|ab)(?::([1-8]))?$/.exec(args.enhance || '');
  if (!wanted || !wanted[1].includes(player.label)) return;
  const engine = ((entryOf(slug) || {}).enhance || {}).engine;
  if (!engine) throw new Error(`--enhance: the catalogue entry of ${slug} names no enhancement profile`);
  const profile = fs.readFileSync(path.join(ROOT, 'catalog', 'enhance', `${engine}.json`), 'utf8');
  const answer = await player.ask(async ([body, scale]) => {
    const put = await window.eka2l1.request('PUT', '/v1/enhance/profile', body);
    if (!put.ok) return { error: `the profile was refused (HTTP ${put.status})` };
    const patch = await window.eka2l1.request('PATCH', '/v1/enhance', JSON.stringify({ scale }));
    return patch.ok ? patch.json() : { error: `PATCH /v1/enhance was refused (HTTP ${patch.status})` };
  }, [profile, Number(wanted[2] || 1)], 'the enhancement');
  if (answer.error) throw new Error(`--enhance, page ${player.label}: ${answer.error}`);
  console.log(`  page ${player.label}: ${engine} profile loaded, 3D drawn by the graphics card at ${answer.scale}x${answer.active ? '' : ' (the game\'s code is not loaded yet)'}`);
}

// The pages of one room, the first its host: each learns who the others are.
function meet(host, ...joiners) {
  host.other = joiners[0] || null;
  host.others = joiners;
  for (const joiner of joiners) {
    joiner.other = host;
    joiner.others = [host, ...joiners.filter((other) => other !== joiner)];
  }
}

async function pair(slug) {
  const a = new Player('a', 1, 'Ann');
  const b = new Player('b', 2, 'Bo');
  meet(a, b);
  // One after the other: two emulators starting at once take longer than twice one.
  try {
    await a.open(slug);
    await a.running();
    await enhancePage(a, slug);
    await b.open(slug);
    await b.running();
    await enhancePage(b, slug);
  } catch (error) {
    // Nobody else knows these pages: an emulator left running would slow the next tier.
    await a.close();
    await b.close();
    throw error;
  }
  return [a, b];
}

// Two pages with the same game in one room of the dev server's relay, by the
// player's own means: A hosts in the Multiplayer dialog, B opens the invite link.
// `more` are further joiners (the server mode's page c), opened after b. With
// `lenient` a game that does not start leaves its page to be looked at.
async function pairThroughPage(slug, more = [], lenient = false) {
  const health = await fetch(`${site || `http://127.0.0.1:${serverPort}`}/net/health`).then((response) => response.ok, () => false);
  if (!health) throw new Error(site ? `${site} has no room relay at /net/` : 'the dev server has no room relay at /net/ (tools/web/relay.py)');
  const a = new Player('a', 1, 'Ann');
  const b = new Player('b', 2, 'Bo');
  meet(a, b, ...more);
  try {
    await a.open(slug, '', { multiplayer: { name: a.name } });
    await a.running(START_MS, false);
    if (!(await a.ask(() => Boolean(document.getElementById('m-multiplayer') && document.getElementById('mp-host'))))) throw new Error('this player has no Multiplayer dialog');
    await a.page.click('#btn-menu', { timeout: 10000 });
    await a.page.click('#m-multiplayer', { timeout: 10000 });
    await a.page.click('#mp-host', { timeout: 10000 });
    const code = await until(() => a.ask(() => document.getElementById('mp-room-code').textContent.trim()), (text) => /^[A-Z2-9]{6}$/.test(text), 20000, 200);
    if (!/^[A-Z2-9]{6}$/.test(code)) throw new Error(`hosting gave no room code (the dialog says: "${await a.ask(() => document.getElementById('mp-notice').textContent.trim())}")`);
    a.room = code;
    a.invite = await a.ask(() => document.getElementById('mp-link').value);
    await a.page.screenshot({ path: path.join(outDir, 'tier3-dialog.png') });
    await a.ask(() => document.getElementById('multiplayer').close());

    // One after the other: the relay numbers its members in that order.
    for (const joiner of [b, ...more]) {
      await joiner.open(slug, `&room=${code}`, { multiplayer: { name: joiner.name } });
      await joiner.running(START_MS, false).catch((error) => {
        if (!lenient) throw error;
        console.log(`${firstLine(error)}; the page can still be looked at`);
      });
    }
  } catch (error) {
    for (const player of [a, b, ...more]) await player.close();
    throw error;
  }
  return [a, b, ...more];
}

// The link comes up on every page, and each is told of the others.
async function linkUp(...players) {
  for (const player of players) await player.link(true);
  for (const player of players) {
    for (const other of players) if (other !== player) await player.peer(other.id, true);
  }
}

// Polls `read` until `ok(value)` or the time is up; returns the last value.
async function until(read, ok, ms, gap = 500) {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!ok(value) && Date.now() < deadline) {
    await sleep(gap);
    value = await read();
  }
  return value;
}

// --- the tiers ---------------------------------------------------------------------

// Each returns { pass, detail, ... }; throwing fails the tier with the message.
// A Miss is a key script that did not get the game where it should be, which
// on a loaded machine can be a lost key press: such a tier is run once more.
class Miss extends Error {}

const names = (events) => JSON.stringify((events || []).map((e) => `${e.op}${e.protocol ? ` ${e.protocol} ${e.port}` : ''} ${e.result}`));
const pageErrors = (...players) => players.flatMap((player) => [...player.errors, ...(player.console.some((line) => /RuntimeError/.test(line)) ? ['RuntimeError in the console'] : [])]);

async function tier0(slug) {
  const [a, b] = await pair(slug);
  try {
    const visible = [await a.visible(), await b.visible()];
    if (visible.some((state) => state !== 'visible')) throw new Error(`a page is not visible (${visible.join(', ')}): its emulator would be paused`);

    const before = [await a.net(), await b.net()];
    if (before.some((state) => state.link.up || state.link.thread)) throw new Error('an emulator that was never linked has a link, or a thread for one');

    await linkUp(a, b);
    const knows = (state, other) => (state.peers || []).some((peer) => peer.id === other.id && peer.address && peer.name === other.name);
    const has = (state, other, address) => (state.peers || []).some((peer) => peer.id === other.id && peer.address === address && peer.name === other.name);
    const na = await until(() => a.net(), (state) => knows(state, b), 15000);
    const nb = await until(() => b.net(), (state) => knows(state, a), 15000);

    const problems = [];
    if (!knows(na, b)) problems.push(`A does not know B: ${JSON.stringify(na.peers)}`);
    if (!knows(nb, a)) problems.push(`B does not know A: ${JSON.stringify(nb.peers)}`);
    if (!na.link.up || na.link.self !== a.id || !nb.link.up || nb.link.self !== b.id) problems.push('a link is not up under its own id');
    if (!has(na, b, nb.address)) problems.push(`A does not have ${nb.address} for B: ${JSON.stringify(na.peers)}`);
    if (!has(nb, a, na.address)) problems.push(`B does not have ${na.address} for A: ${JSON.stringify(nb.peers)}`);
    if (na.address === nb.address) problems.push('both emulators have the same Bluetooth address');

    // The link goes down and comes up again under the same guest, as when the
    // page loses its relay for a moment: A forgot the room and must learn it again.
    await a.link(false);
    const down = await until(() => a.net(), (state) => !state.link.up && !(state.peers || []).length, 10000);
    if (down.link.up || (down.peers || []).length) problems.push('A kept its room after the link went down');
    await a.link(true);
    await a.peer(b.id, true);
    const ua = await until(() => a.net(), (state) => has(state, b, nb.address), 15000);
    const ub = await until(() => b.net(), (state) => has(state, a, na.address), 15000);
    if (!has(ua, b, nb.address)) problems.push(`after its link came back A does not know B: ${JSON.stringify(ua.peers)}`);
    if (!has(ub, a, na.address)) problems.push(`after A's link came back B does not know A: ${JSON.stringify(ub.peers)}`);

    // The page's Restart builds a new guest, with a new Bluetooth device, while
    // the link stays up: both must find each other again.
    await a.restart();
    const ra = await until(() => a.net(), (state) => state.attached && state.address !== na.address && has(state, b, nb.address), 20000);
    const rb = await until(() => b.net(), (state) => has(state, a, ra.address), 20000);
    if (!ra.link.up || !ra.attached) problems.push('A lost the link over a restart');
    if (ra.address === na.address) problems.push('A kept its Bluetooth address over a restart');
    if (!has(ra, b, nb.address)) problems.push(`after its restart A does not know B: ${JSON.stringify(ra.peers)}`);
    if (!has(rb, a, ra.address)) problems.push(`after A's restart B does not have A's new address ${ra.address}: ${JSON.stringify(rb.peers)}`);

    // A guest that starts when the others announced themselves long ago, with
    // nobody there to hear it: the relay loses everything while the link
    // comes up, then works, and A starts over. A's announcement must be
    // answered although B said who it was before.
    await a.link(false);
    await b.link(false);
    a.muted = true;
    b.muted = true;
    await linkUp(a, b);
    await sleep(1500);
    await a.settled();
    await b.settled();
    const deaf = [await a.net(), await b.net()];
    if (deaf.some((state) => (state.peers || []).some((peer) => peer.address))) problems.push('an emulator learned an address through a relay that delivered nothing');
    a.muted = false;
    b.muted = false;
    await a.restart();
    const la = await until(() => a.net(), (state) => state.attached && has(state, b, nb.address), 20000);
    const lb = await until(() => b.net(), (state) => has(state, a, la.address), 20000);
    if (!has(la, b, nb.address)) problems.push(`a guest that started late does not learn who is there: ${JSON.stringify(la.peers)}`);
    if (!has(lb, a, la.address)) problems.push(`a guest that started late is not known to the others: ${JSON.stringify(lb.peers)}`);

    for (const [label, state] of [['A', la], ['B', lb]]) {
      if (state.totals.badFrames) problems.push(`${label} counted ${state.totals.badFrames} malformed frames`);
    }
    a.saveConsole('tier0-a');
    b.saveConsole('tier0-b');
    problems.push(...pageErrors(a, b).map((error) => `page error: ${error}`));

    return { pass: !problems.length, detail: problems.join('; ') || `A ${na.address} "${a.name}" and B ${nb.address} "${b.name}" know each other; again after A's link came back, after A restarted (as ${ra.address}) and after it started late (as ${la.address})`,
      a: { address: la.address, peers: la.peers, totals: la.totals }, b: { address: lb.address, peers: lb.peers, totals: lb.totals }, relayed: a.sent + b.sent };
  } finally {
    await a.close();
    await b.close();
  }
}

async function solo(slug, plan) {
  const player = new Player(slug, 1, 'Ann');
  try {
    await player.open(slug);
    await player.running();
    await player.play(plan.script);

    // The game called Bluetooth, and is still there some time later.
    const state = await until(() => player.net(), plan.expect, 15000);
    const found = plan.expect(state);
    if (!found && !pageErrors(player).length) {
      await player.shot(`tier1-${slug}`);
      player.saveConsole(`tier1-${slug}`);
      throw new Miss(`${slug}: the script did not get the game to its Bluetooth call (${plan.what}); events ${names(state.events)}`);
    }
    await sleep(8000);
    const frames = await player.framesIn(5000);
    const session = await player.session();
    const after = await player.net();
    await player.shot(`tier1-${slug}`);
    player.saveConsole(`tier1-${slug}`);

    const problems = [];
    if (!found) problems.push(`no Bluetooth operation in the events (${plan.what}): ${names(state.events)}`);
    if (frames < 2) problems.push(`the game stopped drawing (${frames} frames in 5 s)`);
    if (session && session.state && session.state !== 'running') problems.push(`the game is ${session.state}${session.lastExit && session.lastExit.fatal ? ` (${session.lastExit.fatal})` : ''}`);
    problems.push(...pageErrors(player).map((error) => `page error: ${error}`));
    if (after.link.thread) problems.push('an unlinked emulator started the link thread');

    const listening = (after.listeners || []).map((entry) => `${entry.protocol} ${entry.port}`).join(', ');
    return { pass: !problems.length, slug, frames, listeners: after.listeners, events: after.events,
      detail: `${slug}: ${problems.join('; ') || `listens on ${listening}; ${frames} frames in 5 s, no link thread`}` };
  } finally {
    await player.close();
  }
}

// The session files with a `solo` part.
async function soloPlans() {
  const plans = [];
  for (const slug of sessionSlugs(SESSIONS_DIR)) {
    const plan = await sessionOf(slug);
    if (plan.solo) plans.push([slug, plan.solo]);
  }
  return plans;
}

async function tier1() {
  const parts = [];
  const plans = await soloPlans();
  if (!plans.length) throw new Error(`no session file in ${path.relative(ROOT, SESSIONS_DIR)} has a solo part`);
  for (const [slug, plan] of plans) {
    // One emulator at a time.
    let part;
    for (let attempt = 1; attempt <= 2; attempt++) {
      part = await solo(slug, plan).catch((error) => ({ pass: false, slug, miss: error instanceof Miss, detail: firstLine(error).startsWith(slug) ? firstLine(error) : `${slug}: ${firstLine(error)}` }));
      part.attempts = attempt;
      if (!part.miss) break;
    }
    parts.push(part);
  }
  return { pass: parts.every((part) => part.pass), detail: parts.map((part) => part.detail).join(' | '), games: parts };
}

// `throughPage`: tier 3, where the page and the dev server's relay do what
// this script does in tier 2.
//
// The result and an error thrown from here say how far the two games got
// (`reached`, a level of netcheck.mjs); an error from before the two emulators
// met says nothing about the game and has none.
//
// When it misses or fails, the consoles, GET /v1/net and the whole socket
// trace of both pages are kept as <tier>-attempt<n>-a.log, -a-net.json,
// -a-trace.txt and the same for b (`attempt` is the tier's attempt, so that
// a second one does not overwrite the first), and the message has the last
// events of both.
async function tier2(slug, throughPage = false, attempt = 1) {
  const plan = await sessionOf(slug);
  if (!hasGame(plan)) throw new Error(`${path.relative(ROOT, sessionPath(slug))} has no host and join scripts`);
  const tier = throughPage ? 'tier3' : 'tier2';
  const evidence = `${tier}-attempt${attempt}`;
  let kept = null; // the files of the evidence, once written
  const keepEvidence = async () => {
    if (!kept) kept = [...await a.keep(evidence), ...await b.keep(evidence)];
    // The files written: a page that was closed (tier 3's joiner, after it
    // left) has its console only.
    return kept.join(', ');
  };

  const [a, b] = throughPage ? await pairThroughPage(slug) : await pair(slug);
  // What the two games showed so far, for the level of a run that stops here.
  const seen = { met: false, joined: false };
  // A game that ended is not a lost key press: the tier is not tried again.
  const gameOver = async () => {
    for (const player of [a, b]) {
      const state = await player.session().catch(() => null);
      if (state && state.state && state.state !== 'running') return `the ${player.role}'s game is ${state.state}${state.lastExit && state.lastExit.fatal ? ` (${state.lastExit.fatal})` : ''}`;
    }
    return null;
  };
  // `state`: the host's /v1/net that showed it, when there is one.
  const stuck = async (what, state = null) => {
    await a.shot(`${tier}-a`).catch(() => null);
    await b.shot(`${tier}-b`).catch(() => null);
    a.saveConsole(`${tier}-a`);
    b.saveConsole(`${tier}-b`);
    const host = state || await a.net().catch(() => null);
    const joiner = await b.net().catch(() => null);
    const files = await keepEvidence();
    const error = pageErrors(a, b)[0] || await gameOver();
    const seen = `host's last events ${eventNames(host)}, joiner's ${eventNames(joiner)}`;
    const see = `see ${tier}-a.png, ${tier}-b.png and ${files}`;
    return error ? new Error(`${what}: ${error}; ${seen} (${see})`) : new Miss(`${what}; ${seen} (${see})`);
  };
  try {
    if (!throughPage) await linkUp(a, b);
    const met = (state) => state.link.up && (state.peers || []).some((peer) => peer.address);
    const ma = await until(() => a.net(), met, 30000);
    const mb = await until(() => b.net(), met, 30000);
    if (!met(ma) || !met(mb)) throw new Error(`the two emulators did not meet${throughPage ? ` in room ${a.room}` : ''}: A ${JSON.stringify({ link: ma.link, peers: ma.peers })}, B ${JSON.stringify({ link: mb.link, peers: mb.peers })}`);
    if (throughPage && (ma.link.self !== a.id || mb.link.self !== b.id || ma.link.name !== a.name || mb.link.name !== b.name)) throw new Error(`the page linked the emulators under other ids or names: A ${JSON.stringify(ma.link)}, B ${JSON.stringify(mb.link)}`);

    // What the session gives the pages to start from, both at once: each game
    // starts again and shows its logos a second time. A file that cannot be
    // written says nothing about the game, so this comes before `seen.met`.
    const given = sessionFiles(plan, path.relative(ROOT, sessionPath(slug)));
    if (given) await Promise.all([[a, given.host], [b, given.joiner]].filter(([, files]) => files).map(([player, files]) => player.supply(files)));
    seen.met = true;

    // Host on A.
    await a.play(plan.host);
    const hosted = await until(() => a.net(), hosting, 20000);
    const listener = (hosted.listeners || []).find(gamePort);
    if (!listener) throw await stuck('the host opened no listener', hosted);

    // Join on B.
    await b.play(plan.join);
    const joined = await until(() => a.net(), plan.joined, 30000);
    if (!plan.joined(joined)) throw await stuck('the host did not see the joiner', joined);
    seen.joined = true;

    // Start, until each side holds an open connection that is the game's own.
    if (plan.start) await a.play(plan.start);
    const data = (state) => open(state).filter(gamePort);
    const ready = await until(() => a.net(), (state) => data(state).length > 0, 30000);
    if (!data(ready).length) throw await stuck('no connection stayed open between the two', ready);
    await until(() => b.net(), (state) => data(state).length > 0, 15000);
    if (plan.play) await a.play(plan.play);
    if (plan.playJoiner) await b.play(plan.playJoiner);
    // The traffic of the last seconds, on its way into the result.
    let flow = null;
    if (plan.playing) {
      const state = await until(() => a.net(), plan.playing, 30000);
      if (!plan.playing(state)) throw await stuck(`the two connected, but the match did not start (the session's "playing" does not hold; traffic ${JSON.stringify(state.flow)})`, state);
      // A test that held at the first look has no rate yet: read a little longer.
      flow = (await until(() => a.net(), (later) => Boolean(later.flow), 5000)).flow;
    }

    // Compare the two ends with both guests stopped: nothing is sent then, and
    // what was on its way has arrived.
    await a.emulator('pause');
    await b.emulator('pause');
    await sleep(1000);
    await a.settled();
    await b.settled();
    await sleep(500);
    const na = await a.net();
    const nb = await b.net();
    await a.shot(`${tier}-a`);
    await b.shot(`${tier}-b`);
    await a.emulator('resume');
    await b.emulator('resume');

    const problems = [];
    const ca = data(na);
    const cb = data(nb);
    if (!ca.length) problems.push('A has no open connection');
    if (!cb.length) problems.push('B has no open connection');
    let bytes = 0;
    for (const conn of ca) {
      const far = cb.find((other) => other.id === conn.id && other.initiator !== conn.initiator && other.protocol === conn.protocol && other.port === conn.port);
      if (!far) { problems.push(`A's connection ${conn.id} has no other end on B`); continue; }
      if (far.rxBytes !== conn.txBytes) problems.push(`A sent ${conn.txBytes} bytes on ${conn.protocol} ${conn.port}, B received ${far.rxBytes}`);
      if (far.txBytes !== conn.rxBytes) problems.push(`B sent ${far.txBytes} bytes on ${conn.protocol} ${conn.port}, A received ${conn.rxBytes}`);
      bytes += conn.txBytes + conn.rxBytes;
    }
    if (ca.length !== cb.length) problems.push(`A has ${ca.length} open connections, B has ${cb.length}`);
    if (ca.length && !bytes) problems.push('the connections are open but carried no data');
    for (const [label, state] of [['A', na], ['B', nb]]) {
      if (state.totals.seqErrors) problems.push(`${label} counted ${state.totals.seqErrors} sequence errors`);
      if (state.totals.badFrames) problems.push(`${label} counted ${state.totals.badFrames} malformed frames`);
    }

    // B leaves the room: as far as A is told, or by closing its tab. Only a
    // close after that counts: a game that drops the link to a player in its
    // lobby (Snakes) has closed connections with the same code before.
    const lastEvent = ((await a.net()).events || []).reduce((latest, e) => Math.max(latest, e.ms), 0);
    if (throughPage) await b.close();
    else await a.peer(b.id, false);
    const dropped = (state) => (state.events || []).some((e) => e.op === 'close' && e.result === KERR_DISCONNECTED && e.ms > lastEvent);
    const after = await until(() => a.net(), dropped, 15000);
    if (!dropped(after)) problems.push(`A's connection did not close with ${KERR_DISCONNECTED} after B left: ${names((after.events || []).slice(-6))}`);
    if (open(after).some((conn) => conn.peer === b.id)) problems.push('A still has an open connection to B after B left');
    await sleep(4000);
    let frames = await a.framesIn(5000);
    // A game that went back to a menu which is a still picture presents
    // nothing until something changes (Space Impact Evolution X). Whether it
    // is still there is then asked with two key presses, which move a menu's
    // cursor and put it back.
    // A session may name other keys (`afterLeave`): a game that shows a
    // message which takes OK only (Mile High Pinball's "Bo has quit the game!").
    let still = false;
    if (frames < 2) {
      const before = await a.frames();
      if (plan.afterLeave) {
        await a.play(plan.afterLeave);
      } else {
        // Held long: a game at a few frames a second misses a short press,
        // and Down and Up twice each still put the cursor back.
        await a.press('down', 300);
        await sleep(1000);
        await a.press('up', 300);
        await sleep(1000);
      }
      const answered = (await a.frames()) - before;
      if (answered >= 1) {
        still = true;
        frames = answered;
      } else {
        problems.push(`A stopped drawing after B left (${frames} frames in 5 s, and none when ${plan.afterLeave ? "the session's afterLeave keys" : 'keys'} were pressed)`);
      }
    }
    const session = await a.session();
    if (session && session.state && session.state !== 'running') problems.push(`A's game is ${session.state} after B left`);
    await a.shot(`${tier}-a-after`);
    a.saveConsole(`${tier}-a`);
    b.saveConsole(`${tier}-b`);
    problems.push(...pageErrors(a, b).map((error) => `page error: ${error}`));
    if (a.crashed || b.crashed) throw new Error(`the process of page ${a.crashed ? 'a' : 'b'} died`);
    if (problems.length) problems.push(`host's last events ${eventNames(after)}, joiner's ${eventNames(nb)}; see ${await keepEvidence()}`);
    // The script's own relay: frames carried, in how many calls, the longest
    // queue and wait.
    const relay = throughPage ? null : relayStats([...a.queues.values(), ...b.queues.values()]);

    const carried = ca.map((conn) => `${conn.protocol} ${conn.port}: A sent ${conn.txBytes}, received ${conn.rxBytes}`).join('; ');
    const reached = tierLevel({ joined: true, playing: Boolean(plan.playing), clean: !problems.length });
    return { pass: !problems.length, reached, listener, connectionsA: ca, connectionsB: cb, totalsA: na.totals, totalsB: nb.totals, flow,
      eventsA: after.events, eventsB: nb.events, framesAfter: frames, relayed: a.sent + b.sent, relay, room: a.room, invite: a.invite, ...(kept ? { evidence: kept } : {}),
      detail: problems.join('; ') || `${slug}${throughPage ? `, hosted in the page's dialog (room ${a.room}) and joined by its link, through ${site ? `the relay of ${site}` : "the dev server's relay"}` : ''}: the host listened on ${listener.protocol} ${listener.port}; open on both sides and equal at both ends: ${carried}; ${plan.playing ? `a game ran (the session's "playing" held${flow ? `, ${flow.sent} bytes a second sent and ${flow.received} received` : ''})` : 'the session has no "playing" test, so this shows a connection, not a game'}; closed with ${KERR_DISCONNECTED} when B left, ${still ? `then a still screen that drew ${frames} frames when ${plan.afterLeave ? "the session's afterLeave keys" : 'keys'} were pressed` : `${frames} frames in 5 s after`}${relay ? `; the relay carried ${relay.frames} frames in ${relay.calls} calls, at most ${relay.maxBacklog} waiting and for ${relay.maxWaitMs} ms` : ''}` };
  } catch (error) {
    // A dead page process, a page that stopped answering and a run that was
    // stopped are not the game's doing: such a tier was not carried out.
    const machine = error instanceof NoAnswer || a.crashed || b.crashed || a.run.aborted;
    if (seen.met && !machine && error && typeof error === 'object') error.reached = tierLevel({ joined: seen.joined, playing: false, clean: false });
    // A failure that did not come through stuck(): its evidence too (not
    // from a page that stopped answering: every question would wait).
    if (seen.met && !kept && !machine && error && typeof error === 'object' && typeof error.message === 'string') {
      const files = await keepEvidence().catch(() => null);
      if (files) error.message = `${error.message} (see ${files})`;
    }
    throw error;
  } finally {
    await a.close();
    await b.close();
  }
}

// --- the server mode ---------------------------------------------------------------

async function serve() {
  const count = Number(args.pages || 2);
  let a = new Player('a', 1, 'Ann');
  let b = count >= 2 ? new Player('b', 2, 'Bo') : null;
  let c = count >= 3 ? new Player('c', 3, 'Cy') : null;
  // Through the player's own dialog and the dev server's relay, or with this
  // script as the relay.
  const relayed = Boolean(args.relay);
  if (relayed) {
    [a, b, c = null] = await pairThroughPage(game, c ? [c] : [], true);
  } else {
    meet(a, ...[b, c].filter(Boolean));
    for (const player of [a, b, c]) {
      if (!player) continue;
      await player.open(game);
      await player.running().then(() => enhancePage(player, game)).catch((error) => console.log(`${firstLine(error)}; the page can still be looked at`));
    }
  }
  const players = { a, b, c };
  const all = () => [a, b, c].filter(Boolean);
  // One session for the whole server, made again only when its file changed:
  // what it keeps between parts (Catan's `mark`) lasts from /play to /play
  // and to /check, as from part to part in a tier.
  const sessions = new Map();
  const session = () => sessionOf(game, sessions);
  const inRoom = () => all().filter((player) => !player.away);
  const link = async () => {
    if (!relayed) await linkUp(...inRoom());
  };
  const notRelayed = (send) => {
    if (relayed) send({ error: 'with --relay the pages are linked by their room, not by this script' }, 400);
    return !relayed;
  };
  if (!args.unlinked) await link();

  const control = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const q = Object.fromEntries(url.searchParams);
    const player = players[q.page || 'a'];
    const send = (value, code = 200) => {
      response.writeHead(code, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value, null, 1) + '\n');
    };
    try {
      if (url.pathname === '/quit') { send({ ok: true }); await end(0); return; }
      if (url.pathname === '/link') { if (notRelayed(send)) { await link(); send({ ok: true }); } return; }
      if (url.pathname === '/unlink') { if (notRelayed(send)) { for (const p of all()) await p.link(false); send({ ok: true }); } return; }
      if (!player) { send({ error: `no page ${q.page}` }, 404); return; }
      if (url.pathname === '/key') {
        for (let i = 0; i < Number(q.repeat || 1); i++) {
          await player.press(q.name, Number(q.hold || 200));
          await sleep(Number(q.wait || 800));
        }
        send({ ok: true, frames: await player.frames() });
      } else if (url.pathname === '/shot') {
        send({ file: await player.shot(q.name || `shot-${player.label}`) });
      } else if (url.pathname === '/net') {
        send(await player.net());
      } else if (url.pathname === '/frames') {
        send({ frames: await player.framesIn(Number(q.ms || 2000)), errors: player.errors });
      } else if (url.pathname === '/leave') {
        if (!notRelayed(send)) return;
        const who = q.who ? players[q.who] : player.other;
        if (!who || who === player) { send({ error: `no other page ${q.who || ''}`.trim() }, 404); return; }
        await player.peer(who.id, false);
        send({ ok: true, left: who.label });
      } else if (url.pathname === '/gone') {
        // The page leaves the room, as when its player closes the tab: the
        // others are told at once, and nothing reaches it or comes from it.
        if (relayed) {
          await player.close();
        } else {
          player.away = true;
          await player.link(false);
          for (const other of inRoom()) await other.peer(player.id, false);
        }
        send({ ok: true });
      } else if (url.pathname === '/back') {
        if (!notRelayed(send)) return;
        player.away = false;
        await player.link(true);
        for (const other of inRoom()) {
          if (other === player) continue;
          await other.peer(player.id, true);
          await player.peer(other.id, true);
        }
        send({ ok: true });
      } else if (url.pathname === '/choice') {
        send(await player.choice());
      } else if (url.pathname === '/choose') {
        if (!q.peer && !q.cancel) { send({ error: 'name the member with peer=<id>, or cancel=1' }, 400); return; }
        send(await player.choose(q.cancel ? { cancel: true } : { peer: Number(q.peer) }));
      } else if (url.pathname === '/pageshot') {
        send({ file: await player.pageShot(q.name || `page-${player.label}`) });
      } else if (url.pathname === '/ui') {
        // The page worked as a person works it: a click, a touch, a key of the
        // keyboard, a gamepad. Nothing here reaches the game directly.
        if (!player.page) { send({ error: `page ${player.label} is closed` }, 500); return; }
        const out = { ok: true };
        if (q.click) await player.page.click(q.click, { timeout: 10000 });
        if (q.tap) await player.page.tap(q.tap, { timeout: 10000 });
        if (q.press) await player.page.keyboard.press(q.press);
        if (q.pad !== undefined) await player.pad(q.pad.split(',').filter(Boolean).map(Number));
        if (q.text) out.text = await player.page.locator(q.text).first().innerText({ timeout: 10000 }).catch(() => null);
        out.dialogs = await player.ask(() => [...document.querySelectorAll('dialog[open]')].map((dialog) => dialog.id), null, 'dialogs');
        out.focus = await player.ask(() => { const at = document.activeElement; return at ? `${at.tagName.toLowerCase()}${at.id ? `#${at.id}` : ''}${at.dataset && at.dataset.peer ? `[data-peer=${at.dataset.peer}]` : ''}` : null; }, null, 'focus');
        send(out);
      } else if (url.pathname === '/undrawn') {
        send({ ok: await player.undrawn(Number(q.mode || 0)) });
      } else if (url.pathname === '/restart') {
        await player.restart();
        send({ ok: true, frames: await player.frames() });
      } else if (url.pathname === '/trace') {
        // GET /v1/net/trace, all of it (through /api it is cut at 20000
        // characters); with name= into DIR/<name>.txt instead.
        const text = await player.trace();
        if (text === null) { send({ error: 'this build has no GET /v1/net/trace' }, 404); return; }
        if (q.name) {
          const file = path.join(outDir, `${path.basename(q.name)}.txt`);
          fs.writeFileSync(file, text);
          send({ file, lines: text.split('\n').length - 1 });
        } else {
          response.writeHead(200, { 'Content-Type': 'text/plain' });
          response.end(text);
        }
      } else if (url.pathname === '/evidence') {
        // What a tier keeps when it misses, of every page: DIR/<name>-a.log,
        // -a-net.json, -a-trace.txt, and the same for the others.
        const name = path.basename(q.name || 'evidence');
        const files = [];
        for (const one of all()) files.push(...await one.keep(name, false));
        send({ dir: outDir, files });
      } else if (url.pathname === '/console') {
        send(player.console.slice(-Number(q.lines || 40)));
      } else if (['/wire', '/inject', '/member'].includes(url.pathname) && !notRelayed(send)) {
        return;
      } else if (url.pathname === '/wire') {
        // The frames this page's emulator sent (docs/multiplayer.md has the format), oldest first.
        send(player.wire.slice(-Number(q.frames || 256)));
        if (q.clear && q.clear !== '0') player.wire = [];
      } else if (url.pathname === '/inject') {
        // A frame made by hand, as if member `from` had sent it; with --pages 1,
        // /member first says that there is such a member.
        await player.receive(Number(q.from || (player.other ? player.other.id : 2)), Buffer.from(q.hex || '', 'hex').toString('base64'));
        send({ ok: true });
      } else if (url.pathname === '/member') {
        await player.peer(Number(q.id || 2), q.present !== '0');
        send({ ok: true });
      } else if (url.pathname === '/play') {
        // One part of the session file, read again now, on the page it belongs to.
        const plan = await session();
        const script = q.part === 'solo' ? plan.solo && plan.solo.script : PARTS[q.part] && plan[q.part];
        if (!script) { send({ error: `${path.relative(ROOT, sessionPath(game))} has no part "${q.part}" (${[...Object.keys(PARTS), 'solo'].join(', ')})` }, 404); return; }
        // A joiner's part is page b's, or with page=c the second joiner's.
        const who = PARTS[q.part] === 'joiner' ? (q.page === 'c' ? c : b) : a;
        if (!who) { send({ error: `there is no page ${q.page === 'c' ? 'c' : 'b'}` }, 404); return; }
        await who.play(script);
        send({ ok: true, page: who.label, ...(await checks(plan)) });
      } else if (url.pathname === '/supply') {
        // The session's files for that page, then the game again from its start.
        const plan = await session();
        let files;
        try {
          files = sessionFiles(plan, path.relative(ROOT, sessionPath(game)))?.[player.role];
        } catch (error) { send({ error: firstLine(error) }, 500); return; }
        if (!files) { send({ error: `${path.relative(ROOT, sessionPath(game))} has no files for the ${player.role}` }, 404); return; }
        await player.supply(files);
        send({ ok: true, files: Object.keys(files), frames: await player.frames() });
      } else if (url.pathname === '/check') {
        send(await checks(await session().catch((error) => ({ error: firstLine(error) }))));
      } else if (url.pathname === '/reload') {
        // The page again from the start, in a new context; the link as it was
        // meant (with --relay: in the room again, by the invite link).
        if (relayed && player === a) { send({ error: 'with --relay page a made the room: it cannot be loaded again' }, 400); return; }
        await player.close();
        player.errors = [];
        player.samples = [];
        player.wire = [];
        player.away = false;
        if (relayed) {
          await player.open(game, `&room=${a.room}`, { multiplayer: { name: player.name } });
          await player.running(START_MS, false);
        } else {
          await player.open(game);
          await player.running();
          if (!args.unlinked) await link();
        }
        send({ ok: true, frames: await player.frames() });
      } else if (url.pathname === '/api' && q.raw) {
        // The answer as it is, and the request's body passed on. For tools
        // (tools/re/dbg.py --page b); the form below is for reading by eye.
        if (!player.page) { send({ error: `page ${player.label} is closed` }, 500); return; }
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        sendRaw(response, await rawRequest(player.page, q.method || 'GET', q.target, Buffer.concat(chunks)));
      } else if (url.pathname === '/api') {
        // Any control API request; the body of the answer as text.
        send(await player.ask(async ([method, target]) => {
          const result = await window.eka2l1.request(method, target);
          return { status: result.status, body: new TextDecoder().decode(result.body).slice(0, 20000) };
        }, [q.method || 'GET', q.target], 'api'));
      } else if (url.pathname === '/session') {
        send(await player.session());
      } else {
        send({ error: 'unknown command' }, 404);
      }
    } catch (error) {
      send({ error: firstLine(error) }, 500);
    }
  });
  // What a session's tests and the helpers say about the pages now.
  async function checks(plan) {
    const out = plan.error ? { session: plan.error } : {};
    const na = await a.net();
    const nb = b && b.page ? await b.net() : null;
    const nc = c && c.page ? await c.net() : null;
    for (const [label, state] of [['a', na], ['b', nb], ['c', nc]]) {
      if (!state) continue;
      out[label] = { hosting: hosting(state), connected: HELPERS.connected(state), inquired: HELPERS.inquired(state), carried: HELPERS.carried(state), flow: state.flow,
        events: (state.events || []).slice(-8).map((e) => `${e.op}${e.protocol ? ` ${e.protocol} ${e.port}` : ''} ${e.result}`) };
    }
    if (typeof plan.joined === 'function') out.joined = Boolean(plan.joined(na));
    if (typeof plan.playing === 'function') out.playing = Boolean(plan.playing(na));
    if (plan.solo) out.solo = Boolean(plan.solo.expect(na));
    return out;
  }
  control.listen(Number(args.serve), '127.0.0.1', () => console.log(`ready: commands on http://127.0.0.1:${args.serve}/ (see the top of tools/web/nettest.mjs)`));
}

// --- main --------------------------------------------------------------------------

// The tiers named, one after the other, for one game; each result goes to
// `sink` as soon as it is there. A tier whose key script missed is tried once
// more. Returns true when all passed.
async function runTiers(slug, sink, run) {
  const tierRun = { 0: () => tier0(slug), 1: tier1, 2: (attempt) => tier2(slug, false, attempt), 3: (attempt) => tier2(slug, true, attempt) };
  const prefix = several ? `${slug}  ` : '';
  let passed = true;
  for (const tier of ['0', '1', '2', '3'].filter((name) => tiers.includes(name))) {
    const since = Date.now();
    const level = tier === '2' || tier === '3';
    run.tier = tier;
    let result;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        result = await tierRun[tier](attempt);
      } catch (error) {
        result = { pass: false, miss: error instanceof Miss, detail: firstLine(error) };
        // How far the two games got; null when the tier could not be carried out.
        if (level) result.reached = error && error.reached !== undefined ? error.reached : null;
      }
      result.attempts = result.attempts || attempt;
      if (run.aborted) return false;
      if (!result.miss) break;
      if (attempt === 1) console.log(`      ${prefix}tier ${tier}: ${result.detail}; trying once more`);
    }
    const seconds = Math.round((Date.now() - since) / 1000);
    sink.push({ tier: Number(tier), seconds, ...result });
    passed = passed && result.pass;
    console.log(`${result.pass ? 'PASS' : 'FAIL'}  ${prefix}tier ${tier}${level ? `  ${result.reached === null ? 'not carried out' : result.reached}` : ''}  in ${seconds} s  ${result.detail}`);
  }
  return passed;
}

// One game of --all or --games: tiers 2 and 3 with browsers of its own,
// within its time limit, judged against its catalogue entry.
async function runGame(slug, limitMs) {
  const since = Date.now();
  const entry = entryOf(slug);
  const record = { slug, title: entry && typeof entry.title === 'string' ? entry.title : slug, tiers: [] };
  outDir = path.join(outRoot, slug);
  fs.mkdirSync(outDir, { recursive: true });
  const run = { aborted: null, players: new Set(), tier: null };
  current = run;

  let stop;
  const stopped = new Promise((resolve) => { stop = (what) => resolve(`${what}${run.tier ? ` in tier ${run.tier}` : ' before a tier began'}`); });
  const timer = setTimeout(() => stop(`time limit of ${Math.round(limitMs / 1000)} s reached`), limitMs);
  const work = (async () => {
    const plan = await sessionOf(slug);
    if (!hasGame(plan)) throw new Error(`${path.relative(ROOT, sessionPath(slug))} has no host and join scripts`);
    for (const [file, hint] of site ? [] : filesOf(slug)) {
      if (!fs.existsSync(file)) throw new Error(`missing ${file}: ${hint}`);
    }
    await launch(stop);
    await runTiers(slug, record.tiers, run);
  })();
  // What kept the game from being tried at all, if anything did.
  const error = await Promise.race([work.then(() => null, (problem) => firstLine(problem)), stopped]);
  clearTimeout(timer);
  if (error) {
    record.error = error;
    // From here on what is left of the run gets no answer from a page and
    // starts no other; only this last look at the two games does.
    run.aborted = error;
    for (const player of [...run.players]) {
      // A page that did not answer for its screenshot is not asked more: each
      // question would wait its full time.
      const answered = await player.shot(`stopped-${player.label}`, true).then(() => true, () => false);
      if (answered) await player.keep('stopped'); // stopped-a.log, -net.json, -trace.txt
      else player.saveConsole(`stopped-${player.label}`);
    }
  }
  for (const player of [...run.players]) await player.close();
  await quitBrowsers();
  // What is left of a run that was stopped ends at its next question to a page.
  await Promise.race([work.catch(() => {}), sleep(15000)]);

  const reached = error ? null : gameLevel(record.tiers);
  Object.assign(record, verdict(entry, reached), { reached, seconds: Math.round((Date.now() - since) / 1000) });
  record.detail = gameDetail(record);
  games.push(record);
  console.log(`${record.pass ? 'PASS' : 'FAIL'}  ${slug}  ${reached === null ? 'not carried out' : reached}${record.expect ? ` (listed ${record.listed})` : ` (listed ${record.listed || 'nowhere'}: nothing is expected)`} in ${record.seconds} s${record.better ? '  BETTER than listed' : ''}${error ? `  ${error}` : ''}`);
}

// --list and --matrix: what there is to run, without running it.
async function list() {
  const rows = [];
  for (const slug of sessionSlugs(SESSIONS_DIR)) {
    const entry = entryOf(slug);
    const row = { slug, title: entry && entry.title ? entry.title : '(not in the catalogue)', listed: entry && entry.multiplayer ? entry.multiplayer.status : null, parts: [], error: null };
    try {
      const plan = await sessionOf(slug);
      row.parts = [hasGame(plan) ? 'host and join' : null, hasGame(plan) && !plan.playing ? 'no "playing" test' : null, plan.afterLeave ? 'afterLeave' : null, plan.solo ? 'solo' : null].filter(Boolean);
      row.game = hasGame(plan);
    } catch (error) {
      row.error = firstLine(error);
    }
    rows.push(row);
  }
  if (args.matrix !== undefined) {
    const known = rows.filter((row) => row.game || row.error).map((row) => row.slug);
    const missing = (gamesGiven || []).filter((slug) => !rows.some((row) => row.slug === slug));
    if (missing.length) usage(`no session file for ${missing.join(', ')} in ${path.relative(ROOT, SESSIONS_DIR)}`);
    const chosen = gamesGiven || known;
    if (!chosen.length) usage(`no session file with host and join scripts in ${path.relative(ROOT, SESSIONS_DIR)}`);
    // One line, ASCII only: safe to pass through a job output.
    console.log(`matrix=${JSON.stringify({ games: groups(chosen, Number(args.matrix)).map((group) => group.join(',')) })}`);
    return;
  }
  const width = Math.max(4, ...rows.map((row) => row.slug.length));
  for (const row of rows) console.log(`${row.slug.padEnd(width)}  ${(row.listed || '-').padEnd(8)}  ${row.error ? `DOES NOT LOAD: ${row.error}` : row.parts.join(', ')}  ${row.title}`);
}

async function main() {
  if (listing) {
    await list();
    process.exit(0);
  }
  fs.mkdirSync(outRoot, { recursive: true });
  for (const [file, hint] of site ? [] : [[path.join(binDir, 'eka2l1_web.wasm'), 'build it with tools/ci/build-web.sh or pass --bin']]) {
    if (!fs.existsSync(file)) throw new Error(`missing ${file}: ${hint}`);
  }

  if (several) {
    // A game that was named and has no session file is a mistake in the
    // command; one whose file does not load is a game that fails.
    const known = sessionSlugs(SESSIONS_DIR);
    const missing = (gamesGiven || []).filter((slug) => !known.includes(slug));
    if (missing.length) usage(`no session file for ${missing.join(', ')} in ${path.relative(ROOT, SESSIONS_DIR)}`);
    let chosen = gamesGiven;
    if (!chosen) {
      chosen = [];
      for (const slug of known) {
        // Files with a solo part only are not games to host and join.
        if (await sessionOf(slug).then(hasGame, () => true)) chosen.push(slug);
      }
    }
    if (!chosen.length) usage(`no session file with host and join scripts in ${path.relative(ROOT, SESSIONS_DIR)}`);
    if (!site) serverPort = await startServer();
    const limitMs = Number(args['time-limit'] || 900) * 1000;
    console.log(`${chosen.length} game${chosen.length === 1 ? '' : 's'}, tier${tiers.length === 1 ? '' : 's'} ${tiers.join(' and ')}, ${browserName} hosting and ${joinerName} joining, at most ${limitMs / 1000} s each`);
    for (const slug of chosen) await runGame(slug, limitMs);
    console.log('');
    for (const line of summaryLines(games)) console.log(line);
    if (args.summary) {
      try {
        fs.appendFileSync(path.resolve(args.summary), `${summaryMarkdown(games, `Multiplayer between two pages (${browserName} hosting, ${joinerName} joining)`)}\n`);
      } catch (error) {
        console.error(`could not write the summary to ${args.summary}: ${error.message}`);
      }
    }
    await end(exitCode(games));
    return;
  }

  const needed = new Set();
  if (args.serve || tiers.includes('0') || tiers.includes('2') || tiers.includes('3')) needed.add(game);
  if (!args.serve && tiers.includes('1')) (await soloPlans()).forEach(([slug]) => needed.add(slug));
  for (const slug of site ? [] : needed) {
    for (const [file, hint] of filesOf(slug)) {
      if (!fs.existsSync(file)) throw new Error(`missing ${file}: ${hint}`);
    }
  }

  if (!site) serverPort = await startServer();
  await launch((what) => { console.error(what); end(1); });

  if (args.serve) {
    await serve();
    return;
  }

  const limit = Number(args['time-limit'] || 2400) * 1000;
  setTimeout(() => { console.error(`time limit of ${limit / 1000} s reached`); end(1); }, limit).unref();

  const passed = await runTiers(game, results, current);
  if (results.some((tier) => 'reached' in tier)) {
    const { listed, reached, better } = judged(game, results);
    console.log(`      ${game} reached ${reached === null ? 'nothing: a tier could not be carried out' : reached}; the catalogue lists ${listed || 'no multiplayer status'}${better ? ': BETTER than listed, update multiplayer.status' : ''}`);
  }
  await end(passed ? 0 : 1);
}

main().catch((error) => {
  console.error(firstLine(error));
  end(1);
});
