// The catalogue as the front page sees it: loading /catalog/index.json, the
// status and multiplayer vocabulary, searching, filtering and ordering. No DOM
// in here.

export const CATALOG_URL = '/catalog/';
export const SOURCE_URL = 'https://github.com/n-ga-ge/arcade';

// Best first: this is also the default order of the page and of the filter.
export const STATUSES = [
  { id: 'ingame', label: 'Playable', means: 'Gets into the game and can be played.' },
  { id: 'menu', label: 'Menus only', means: 'The main menu works, but the game itself does not start.' },
  { id: 'boots', label: 'Boots', means: 'Shows its own first screens and gets no further.' },
  { id: 'broken', label: 'Not working', means: 'Does not start, or crashes.' },
];
// What a game runs on. The original N-Gage is the default of an entry.
export const PLATFORMS = [
  { id: 'ngage', label: 'N-Gage' },
  { id: 'ngage2', label: 'N-Gage 2.0' },
];
const PLATFORM_IDS = new Set(PLATFORMS.map((platform) => platform.id));
export const isPlatform = (id) => PLATFORM_IDS.has(id);
export const platformOf = (id) => PLATFORMS.find((platform) => platform.id === id) || PLATFORMS[0];

// A game nobody has looked at yet is in the catalogue but not on the page: the
// site only lists games it can say something about.
const UNTESTED = { id: 'untested', label: 'Untested', means: 'Nobody has tried it in the web build yet.' };
const RANK = new Map(STATUSES.map((status, i) => [status.id, i]));
const BY_ID = new Map([...STATUSES, UNTESTED].map((status) => [status.id, status]));

export const statusOf = (id) => BY_ID.get(id) || UNTESTED;

// The words for a level a test run reached or expected. The runner can report
// levels the catalogue has no word for (nothing shown at all), so fall back to
// what it said.
export const levelLabel = (id) => (BY_ID.has(id) ? BY_ID.get(id).label : id ? String(id) : 'nothing');

export const CI = {
  pass: { id: 'pass', label: 'CI passing' },
  fail: { id: 'fail', label: 'CI failing' },
  none: { id: 'none', label: 'CI not run', means: 'No automated run has been recorded for this game.' },
};

// The browsers a game is tested in besides Chromium, whose result is the
// run's own (`ci`); status.json keeps theirs under `ci.browsers` by name. One
// the page has no word for is shown by that name.
const BROWSER_LABELS = { firefox: 'Firefox' };
const BROWSER_NAME = /^[a-z][a-z0-9-]{0,30}$/;

// The runs in those browsers, as far as the status has them: [{ id, label,
// pass, reached, seconds, error, shot, same }], in the order of their names.
// `same` says there is nothing to add to what Chromium's run says: both
// passed, or both failed with the same words, at the same level.
export function otherBrowsers(ci) {
  const runs = ci && ci.browsers && typeof ci.browsers === 'object' ? ci.browsers : {};
  return Object.keys(runs).filter((id) => BROWSER_NAME.test(id) && runs[id] && typeof runs[id] === 'object').sort().map((id) => {
    const run = runs[id];
    const pass = run.pass === true;
    const error = run.error ? String(run.error) : '';
    return {
      id,
      label: Object.hasOwn(BROWSER_LABELS, id) ? BROWSER_LABELS[id] : id,
      pass,
      reached: run.reached || null,
      seconds: Number.isFinite(run.seconds) ? run.seconds : null,
      error,
      shot: typeof run.shot === 'string' && /^shots\/[a-z0-9-]+\/[a-z0-9-]+\.png$/.test(run.shot) ? run.shot : null,
      same: pass === (ci.pass === true) && (run.reached || null) === (ci.reached || null) && (pass || error === (ci.error ? String(ci.error) : '')),
    };
  });
}

// Whether a game passed. The status says so itself (`passAll`: in every
// browser; tools/ci/status.py is where that rule lives); one written before
// there were two browsers has only the Chromium run's `pass`.
export const ciPasses = (ci) => Boolean(ci) && (typeof ci.passAll === 'boolean' ? ci.passAll : ci.pass === true);

// How a game can be played with others, in the order the page lists the ways.
// Only Bluetooth is something this site can carry between two visitors.
const MODES = ['bluetooth', 'arena', 'hotseat'];
// `online` is set for an N-Gage 2.0 game, whose N-Gage Arena the player's
// page answers; the original N-Gage's Arena is gone.
export const modeText = (mode, players, online = null) => ({
  bluetooth: players ? `Bluetooth, up to ${players} players` : 'Bluetooth',
  arena: online ? 'N-Gage Arena, online: between the players of a room on this site' : 'N-Gage Arena: not available, its servers are gone',
  hotseat: 'Several players on one device',
}[mode]);

// How far Bluetooth play gets on this site, in the words that follow
// "Bluetooth play on this site:".
const MULTIPLAYER = {
  untested: 'not tried yet',
  broken: 'not working',
  connects: 'two players reach each other',
  plays: 'works',
};
export const multiplayerWords = (status) => MULTIPLAYER[status];

// The entry's `multiplayer` field, or null when the game has none (most
// catalogues written before the field existed, and single-player games).
function multiplayerOf(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.modes)) return null;
  const modes = MODES.filter((mode) => raw.modes.includes(mode));
  if (!modes.length) return null;
  const out = {
    modes,
    bluetooth: modes.includes('bluetooth'),
    players: Number.isInteger(raw.players) && raw.players >= 2 && raw.players <= 8 ? raw.players : null,
    menu: typeof raw.menu === 'string' ? raw.menu : '',
    status: Object.hasOwn(MULTIPLAYER, raw.status) ? raw.status : 'untested',
    online: modes.includes('arena') && Object.hasOwn(MULTIPLAYER, raw.online) ? raw.online : null,
    statusNote: typeof raw.statusNote === 'string' ? raw.statusNote : '',
  };
  // Two visitors can play it together here: over Bluetooth, or online.
  out.together = out.bluetooth || Boolean(out.online);
  return out;
}

// Case and accents do not matter when searching ("pokemon" finds "Pokémon").
const fold = (text) => String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function normalise(raw, version) {
  const ci = raw.ci && typeof raw.ci === 'object' ? raw.ci : null;
  const game = {
    slug: String(raw.slug),
    title: String(raw.title || raw.slug),
    uid: raw.uid ? String(raw.uid) : '',
    platform: isPlatform(raw.platform) ? raw.platform : 'ngage',
    status: statusOf(raw.status).id,
    statusNote: raw.statusNote ? String(raw.statusNote) : '',
    publisher: raw.publisher ? String(raw.publisher) : '',
    year: Number.isFinite(raw.year) ? raw.year : null,
    genre: raw.genre ? String(raw.genre) : '',
    variantOf: raw.variantOf ? String(raw.variantOf) : null,
    hasControls: Boolean(raw.hasControls),
    multiplayer: multiplayerOf(raw.multiplayer),
    ci,
    ciState: !ci ? CI.none : ciPasses(ci) ? CI.pass : CI.fail,
    // As the game's own picture below: the address carries the run it is from.
    ciBrowsers: otherBrowsers(ci).map((run) => ({
      ...run,
      shotUrl: run.shot ? CATALOG_URL + run.shot + (version ? `?v=${encodeURIComponent(version)}` : '') : null,
    })),
    shot: null,
    base: null,
    variants: [],
  };
  if (ci && typeof ci.shot === 'string' && ci.shot && !/^[a-z][a-z0-9+.-]*:|^\/\//i.test(ci.shot)) {
    // A new CI run replaces the picture under the same name, so the address
    // carries the run it came from and a cached copy is not shown for it.
    game.shot = CATALOG_URL + ci.shot.replace(/^\/+/, '') + (version ? `?v=${encodeURIComponent(version)}` : '');
  }
  game.playUrl = `/play/?g=${encodeURIComponent(game.slug)}`;
  // The game's own page, which tools/site/steps/50-games.py writes: notes, keys, multiplayer.
  game.pageUrl = `/games/${encodeURIComponent(game.slug)}/`;
  game.haystack = fold([game.title, game.publisher, game.genre, game.year || '', game.slug.replace(/-/g, ' '), game.platform === 'ngage2' ? 'N-Gage 2.0' : ''].join(' '));
  return game;
}

export async function loadCatalog(signal) {
  const response = await fetch(`${CATALOG_URL}index.json`, { signal });
  if (!response.ok) throw new Error(`the server answered ${response.status}`);
  let index;
  try {
    index = await response.json();
  } catch {
    throw new Error('the catalogue file is not valid JSON');
  }
  if (!index || !Array.isArray(index.games)) throw new Error('the catalogue file has no list of games');
  const commit = typeof index.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(index.commit) ? index.commit : null;
  const version = commit ? commit.slice(0, 12) : index.generated ? String(index.generated) : '';
  const games = index.games.filter((raw) => raw && raw.slug).map((raw) => normalise(raw, version))
    .filter((game) => game.status !== UNTESTED.id);
  const bySlug = new Map(games.map((game) => [game.slug, game]));
  for (const game of games) {
    const base = game.variantOf && game.variantOf !== game.slug ? bySlug.get(game.variantOf) : null;
    if (base) {
      game.base = base;
      base.variants.push(game);
    }
  }
  // Whether the catalogue knows of any game two visitors could play together:
  // without one the page has no multiplayer filter and asks for no rooms.
  const multiplayer = games.some((game) => game.multiplayer?.together);
  // A platform filter only means something with games of more than one.
  const platforms = new Set(games.map((game) => game.platform)).size > 1;
  // The commit's copy on GitHub, which a visitor can open; the forge's own ID
  // (commit) does not exist there, because the mirror rewrites every commit.
  const sourceCommit = typeof index.sourceCommit === 'string' && /^[0-9a-f]{40}$/i.test(index.sourceCommit) ? index.sourceCommit : null;
  return { games, bySlug, commit, sourceCommit, generated: parseDate(index.generated), multiplayer, platforms };
}

function parseDate(value) {
  if (value === null || value === undefined || value === '') return null;
  // Seconds since 1970 as well as an ISO string: whichever the CI script writes.
  const date = typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
// "The Sims" files under S, as on a shelf.
const sortTitle = (game) => game.title.replace(/^(the|a|an)\s+/i, '');
const byTitle = (a, b) => collator.compare(sortTitle(a), sortTitle(b)) || collator.compare(a.slug, b.slug);
const ORDERS = {
  '': (a, b) => RANK.get(a.status) - RANK.get(b.status) || byTitle(a, b),
  title: byTitle,
};
export const isOrder = (name) => Object.hasOwn(ORDERS, name);
export const isStatus = (id) => RANK.has(id);

// What the page shows for a search, status filter, multiplayer filter,
// platform filter and order, plus the numbers on the filters: how many of the
// games that pass the other filters have each status, how many can be played
// over Bluetooth, and how many run on each platform.
export function select(games, { q, status, sort, mp, platform = '' }) {
  // Every word typed has to appear somewhere in the title, publisher, genre or year.
  const words = fold(q).split(/\s+/).filter(Boolean);
  const searched = games.filter((game) => words.every((word) => game.haystack.includes(word)));
  const onPlatform = platform ? searched.filter((game) => game.platform === platform) : searched;
  const found = mp ? onPlatform.filter((game) => game.multiplayer?.together) : onPlatform;
  const counts = Object.fromEntries(STATUSES.map((entry) => [entry.id, 0]));
  for (const game of found) counts[game.status] += 1;
  const multiplayer = onPlatform.filter((game) => game.multiplayer?.together && (!status || game.status === status)).length;
  const platforms = Object.fromEntries(PLATFORMS.map((entry) => [`p-${entry.id}`, 0]));
  for (const game of searched) {
    if ((!mp || game.multiplayer?.together) && (!status || game.status === status)) platforms[`p-${game.platform}`] += 1;
  }
  const shown = (status ? found.filter((game) => game.status === status) : found).sort(ORDERS[isOrder(sort) ? sort : '']);
  return { shown, counts, found: found.length, multiplayer, platforms };
}
