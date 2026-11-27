// The Elder Scrolls Travels: Shadowkey: Multiplayer Menu > Host Multiplayer /
// Join Multiplayer. Two players' characters in one world, here the first room.
//
// The menu is greyed out until the phone holds a saved game, so each page is
// given one (`files`). Host Multiplayer and "Use character from which game?"
// rename the phone (the game's UID before the name) and listen on RFCOMM 21
// ("Host Game", "Waiting"). Join Multiplayer and the same question run an
// inquiry and list the host ("Host(s) found"); choosing it asks the host's
// service discovery, connects to channel 21 and is hung up on ("Contacting
// Host"), and the joiner listens on 21 itself. The host's lobby then lists
// the joiner; Connect connects back on 21 and 22, one direction each, and
// Start Game puts both in the first room of the save. In the lobby 10 bytes
// went from the host and 6 back; Start Game sends the joiner the world, about
// 23700 bytes, and in the room each step of the joiner is some 70 bytes to
// the host, while nothing is sent when nobody moves.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A save made for the test: a new character made by the catalogue's key
// script, saved in the first slot (game menu, Save Game, the first Empty
// Slot) as soon as it stood in the first room; the game wrote it as
// C:/System/Apps/6R51/game00.sav (and the same as current.sav, which the
// menus do not need), 23 KiB. A game's data, so it is kept in the private
// repository (n-ga.ge/private, tests/net/), checked out as private/ in the
// main checkout and fetched by the multiplayer workflow
// (tools/ci/fetch-net-saves.sh). It is read only when the test puts it on the
// pages, so the session loads, and is checked, without it.
const SAVE = 'tests/net/shadowkey.sav';
function save() {
  const roots = [process.env.ARCADE_MAIN, path.resolve(fileURLToPath(import.meta.url), '../../../..')].filter(Boolean);
  for (const root of roots) {
    const file = path.join(root, 'private', SAVE);
    if (fs.existsSync(file)) return fs.readFileSync(file);
  }
  throw new Error(`the save private/${SAVE} is not here: it comes from the private repository (clone it as private/, or run tools/ci/fetch-net-saves.sh with FORGE_TOKEN and FORGE_URL)`);
}
const PATH = 'C:/System/Apps/6R51/game00.sav';

export default ({ event, hosting, inquired, open, gamePort }) => {
  // The logos, then the main menu (New Game, Load Game, Delete Saved Game,
  // Multiplayer Menu, Options, Credits, Quit Game), which turns into the
  // intro's pictures when no key is pressed for some tens of seconds. The
  // right soft key leaves the pictures for the main menu, with the cursor on
  // New Game, and does nothing on it; OK selects.
  const menu = (wait) => [
    { wait },
    { key: 'rsk', hold: 150, wait: 2500, repeat: 3 },
    { key: 'down', hold: 150, wait: 1000, repeat: 3 }, // Multiplayer Menu
    { key: 'ok', hold: 150, wait: 3000 }, // -> Host Multiplayer, Join Multiplayer, Bluetooth Options
  ];
  // "Use character from which game?": Back, Game 1.
  const character = [
    { key: 'down', hold: 150, wait: 1000 },
    { key: 'ok', hold: 150, wait: 4000 },
  ];
  const fromHost = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.txBytes, 0);
  const fromJoiner = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.rxBytes, 0);
  // Start Game has sent the world (the lobby carries 10 bytes).
  const started = (state) => fromHost(state) >= 20000;
  // The joiner's bytes once both stood in the room: `mark` notes them and
  // never holds, so its step is always carried out.
  let before = null;
  const mark = (state) => { before = fromJoiner(state); return false; };
  return {
    files: () => ({ host: { [PATH]: save() }, joiner: { [PATH]: save() } }),
    host: [
      ...menu(30000),
      { key: 'ok', hold: 150, wait: 3000 }, // Host Multiplayer -> the question
      ...character, // -> "Host Game", "Waiting / Connect / Start Game"
    ],
    join: [
      ...menu(5000),
      { key: 'down', hold: 150, wait: 1000 }, // Join Multiplayer
      { key: 'ok', hold: 150, wait: 3000 }, // -> the question
      { key: 'down', hold: 150, wait: 1000 },
      { key: 'ok', hold: 150, wait: 10000, until: inquired }, // Game 1 -> "Host(s) found", the host's name
      { key: 'ok', hold: 150, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // -> "Contacting Host"
    ],
    joined: event('accept', 'rfcomm', 0),
    // The lobby lists the joiner, and the cursor is on it (OK there would ask
    // "Reject player?", so OK is not pressed twice here). Connect is one
    // down: "Connecting...", the cursor on Start Game; the joiner reads
    // "Waiting for host".
    start: [
      { wait: 3000 },
      { key: 'down', hold: 150, wait: 1000 },
      { key: 'ok', hold: 150, wait: 8000 },
    ],
    // Start Game, and both stand in the first room at the save's spot, so in
    // the same place. The joiner steps aside and back: its character stands
    // at the right of the host's view.
    play: [
      { key: 'ok', hold: 150, wait: 15000, repeat: 2, until: started }, // Start Game -> the room
      { wait: 100, until: mark },
    ],
    playJoiner: [
      { key: 'up', hold: 1200, wait: 500 },
      { key: '6', hold: 600, wait: 800 },
      { key: 'down', hold: 1500, wait: 1500 },
    ],
    // The world went to the joiner, and the joiner's steps came back.
    playing: (state) => started(state) && before !== null && fromJoiner(state) >= before + 100,
  };
};
