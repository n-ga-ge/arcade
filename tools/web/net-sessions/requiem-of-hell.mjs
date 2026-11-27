// Requiem of Hell: Multiplayer > Host Game / Join Game. Two heroes in the
// host's world, here the first fight of a new game.
//
// Both Host Game and Join Game open "Load Game" and take only a slot that
// holds a save, so each page is given one (`files`). Host Game and Start on
// the save load the host's world, which goes on while it waits, and listen on
// RFCOMM 21. Join Game and Start on the save run inquiries and list the host
// ("Select Host", "Search completed!"); Select asks its service discovery,
// connects to channel 21 and hangs up, and listens on 21 and 22 itself
// ("Waiting for the game to start"). The host connects back to both at once,
// and the joiner sends its hero, about 8300 bytes, while the host asks "Bo is
// trying to join the game" (Accept / Reject). Nothing more is sent until the
// host accepts; then the joiner's hero stands in the host's world on both
// screens and the two send about 3800 bytes a second from the host and 2000
// from the joiner, also while one of them has the pause menu open.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A save made for the test: a new game started by the catalogue's key script
// (the hero Lindal), saved in the first slot at the first fight (pause menu,
// Save Game, Save, OK). The game keeps all its slots in
// C:/System/Apps/6R23/heros.dat, 88 KiB. A game's data, so it is kept in the
// private repository (n-ga.ge/private, tests/net/), checked out as private/
// in the main checkout and fetched by the multiplayer workflow
// (tools/ci/fetch-net-saves.sh). It is read only when the test puts it on the
// pages, so the session loads, and is checked, without it.
const SAVE = 'tests/net/requiem-of-hell.sav';
function save() {
  const roots = [process.env.ARCADE_MAIN, path.resolve(fileURLToPath(import.meta.url), '../../../..')].filter(Boolean);
  for (const root of roots) {
    const file = path.join(root, 'private', SAVE);
    if (fs.existsSync(file)) return fs.readFileSync(file);
  }
  throw new Error(`the save private/${SAVE} is not here: it comes from the private repository (clone it as private/, or run tools/ci/fetch-net-saves.sh with FORGE_TOKEN and FORGE_URL)`);
}
const PATH = 'C:/System/Apps/6R23/heros.dat';

export default ({ event, hosting, inquired, connected, flowing, open, gamePort }) => {
  // The intro movie ("Press Key 7 To Skip": held) runs before the main menu
  // (Start New Game, Continue, Multiplayer, Options, Exit) and again when the
  // menu is left alone for some tens of seconds; 7 does nothing on the menu.
  // So 7 held three times makes the menu of whatever was showing, cursor on
  // Start New Game. Multiplayer is two down; OK selects, the left soft key
  // is Start, Select and Accept.
  const menu = (wait) => [
    { wait },
    { key: '7', hold: 2000, wait: 2500, repeat: 3 },
    { key: 'down', hold: 150, wait: 1000, repeat: 2 }, // Multiplayer
    { key: 'ok', hold: 150, wait: 3000 }, // -> Host Game, Join Game
  ];
  // The host has sent 18 bytes before Accept, then 3800 a second.
  const fromHost = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.txBytes, 0);
  const accepted = (state) => fromHost(state) >= 2000;
  return {
    files: () => ({ host: { [PATH]: save() }, joiner: { [PATH]: save() } }),
    host: [
      ...menu(30000),
      { key: 'ok', hold: 150, wait: 3000 }, // Host Game -> Load Game, the save in slot 1
      { key: 'lsk', hold: 150, wait: 8000, repeat: 2, until: hosting }, // Start -> "Loading", the host's world
    ],
    join: [
      ...menu(5000),
      { key: 'down', hold: 150, wait: 1000 }, // Join Game
      { key: 'ok', hold: 150, wait: 3000 }, // -> Load Game
      { key: 'lsk', hold: 150, wait: 12000, until: inquired }, // Start -> "Select Host", the host's name
      { key: 'lsk', hold: 150, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // Select -> "Waiting for the game to start"
    ],
    joined: event('accept', 'rfcomm', 0),
    // "Bo is trying to join the game": Accept, once the connections back are
    // open. The joiner loads the host's world.
    start: [
      { wait: 1000, repeat: 15, until: connected }, // the connections back
      { wait: 3000 }, // the question
      { key: 'lsk', hold: 150, wait: 10000, repeat: 2, until: accepted }, // Accept -> the joiner loads
    ],
    // Both heroes stand where the host's stands. The joiner steps right, the
    // host strikes: each screen shows the other hero.
    play: [{ key: '5', hold: 150, wait: 1000 }],
    playJoiner: [{ key: 'right', hold: 400, wait: 1500 }],
    // 3800 and 2000 bytes a second here; before Accept nothing.
    playing: flowing(300),
  };
};
