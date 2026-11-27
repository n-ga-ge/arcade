// High Seize: Multiplayer game > Bluetooth > Host a game / Join a game. A
// battle of turns on one map, here Blood Bay for two commanders.
//
// The host picks the mission and presses Ready: it listens on RFCOMM channel
// 4 ("Select players"), with no service discovery at all. The joiner searches
// ("Select a host"), lists the host by its name, connects to channel 4, hangs
// up at once and listens on channel 4 itself ("Connecting to host..."). The
// host's list now has the joiner's row with a dim coin: OK on it lights the
// coin and Start, and Start connects back to the joiner, on the one
// connection that carries the rest. Both then read the briefing, pick a
// character and create a commander; the host sets the teams and both press
// Ready.
//
// In the battle only the player whose turn it is acts, and the game sends
// what it does: a move, then the end of the turn. Nothing crosses while a
// player only looks, so the traffic has no rate to measure. Before the first
// turn the host has sent about 2600 bytes and received about 1100 (the
// lobby, the commanders, the teams); the host's turn below adds about 160 to
// what it sent and the joiner's turn about 180 to what it received.
export default ({ event, hosting, connected, inquired, open, gamePort }) => {
  // After the publisher's logo a story plays (the Museum Guide), then the
  // main menu, which after half a minute turns into a picture of a castle and
  // back. OK ends the story or the picture and opens the main menu; in the
  // main menu it would choose Single-player game. The right soft key does
  // nothing in the story and opens "Do you want to quit?" in the main menu,
  // where No is chosen, and OK takes that back to the main menu. So right
  // soft key and OK end on the main menu's first entry from every one of
  // them; twice, for a press that was lost. Right after the story the menu
  // takes no key for a second or two: hence the long waits.
  const menu = (wait) => [
    { wait },
    { key: 'rsk', hold: 100, wait: 3000 },
    { key: 'ok', hold: 100, wait: 6000 },
    { key: 'rsk', hold: 100, wait: 3000 },
    { key: 'ok', hold: 100, wait: 6000 },
    { key: 'down', hold: 100, wait: 2000 },
    { key: 'ok', hold: 100, wait: 3000 }, // Multiplayer game -> Hot Seat, Bluetooth, N-Gage Arena
    { key: 'down', hold: 100, wait: 2000 },
    { key: 'ok', hold: 100, wait: 3000 }, // Bluetooth -> Host a game, Join a game, Commander name
  ];
  const game = (state) => open(state).filter(gamePort);
  const sent = (state) => game(state).reduce((sum, conn) => sum + conn.txBytes, 0);
  const got = (state) => game(state).reduce((sum, conn) => sum + conn.rxBytes, 0);
  // `mark` is not a test: it notes the host's counts when the battle begins
  // and never holds, so its step is always carried out.
  let before = null;
  const mark = (state) => { before = { sent: sent(state), got: got(state) }; return false; };
  return {
    host: [
      ...menu(30000),
      { key: 'ok', hold: 100, wait: 3000 }, // Host a game -> "Bluetooth game settings"
      { key: 'ok', hold: 100, wait: 3000 }, // Select mission
      { key: 'ok', hold: 100, wait: 3000 }, // Blood Bay, the first
      { key: 'ok', hold: 100, wait: 3000 }, // Select, under its description -> "Mission settings"
      { key: 'ok', hold: 100, wait: 5000, until: hosting }, // Ready -> "Select players"
    ],
    // The joiner's game has been running for as long as the host's script
    // took, and may be in the story, the menu or the castle.
    join: [
      ...menu(5000),
      { key: 'down', hold: 100, wait: 2000 },
      { key: 'ok', hold: 100, wait: 10000, until: inquired }, // Join a game -> "Select a host", the host's row after a search
      { wait: 5000 },
      { key: 'ok', hold: 100, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // the host -> "Connecting to host..."
    ],
    joined: event('accept', 'rfcomm', 0),
    // The cursor is on the greyed Start below the joiner's row. OK on the row
    // ticks it (a second OK would untick it, so it is pressed once); Start is
    // pressed again only while the host has not connected back.
    start: [
      { wait: 3000 },
      { key: 'up', hold: 100, wait: 2000 },
      { key: 'ok', hold: 100, wait: 2500 }, // the joiner's coin lit, Start too
      { key: 'down', hold: 100, wait: 2000 },
      { key: 'ok', hold: 100, wait: 8000, repeat: 2, until: connected }, // Start -> the briefing on both
    ],
    // Each page: OK on the briefing, on "Select a character" and on "Create
    // Commander" (Ready). The host then has "Set teams for players" (Ready is
    // two down), the joiner "Players and teams" with Ready chosen. Turn 1 is
    // the host's: "You are next" there, "Next Commander" on the joiner.
    play: [
      { wait: 3000 },
      { key: 'ok', hold: 100, wait: 3000, repeat: 3 },
      { page: 'joiner', key: 'ok', hold: 100, wait: 3000, repeat: 3 },
      { key: 'down', hold: 100, wait: 1500, repeat: 2 },
      { key: 'ok', hold: 100, wait: 3000 }, // Ready
      { page: 'joiner', key: 'ok', hold: 100, wait: 8000 }, // Ready -> "Launching the game...", then the turn screens
      { key: 'ok', hold: 100, wait: 5000 }, // "You are next" -> the map
      { page: 'joiner', key: 'ok', hold: 100, wait: 3000 }, // "Next Commander" -> the map, the host's turn
      { wait: 500, until: mark },
      // The host's turn: 3 goes to its rowboat, 5 takes it, two squares up,
      // 5 moves it there and OK (Wait) ends its move. 7 opens the battle
      // menu with the cursor on Perks; Up goes round to End turn.
      { key: '3', hold: 100, wait: 2000 },
      { key: '5', hold: 100, wait: 2000 },
      { key: 'up', hold: 100, wait: 1500, repeat: 2 },
      { key: '5', hold: 100, wait: 2500 },
      { key: 'ok', hold: 100, wait: 3000 },
      { key: '7', hold: 100, wait: 2500 },
      { key: 'up', hold: 100, wait: 1500 },
      { key: 'ok', hold: 100, wait: 6000 }, // End turn -> "Next Commander: Bo"
    ],
    // The joiner's turn: its swordsman is under the cursor; 5 takes it, one
    // square down, 5 moves it, OK (Wait), then End turn the same way. Turn 2
    // follows, the host's again: "You are next" on the host and "Next
    // Commander" on the joiner, which the screenshots show.
    playJoiner: [
      { key: '5', hold: 100, wait: 2000 },
      { key: 'down', hold: 100, wait: 1500 },
      { key: '5', hold: 100, wait: 2500 },
      { key: 'ok', hold: 100, wait: 3000 },
      { key: '7', hold: 100, wait: 2500 },
      { key: 'up', hold: 100, wait: 1500 },
      { key: 'ok', hold: 100, wait: 6000 },
    ],
    // Since the battle began the host sent at least 100 bytes (its move and
    // the end of its turn) and received at least 100 (the joiner's): each
    // played a turn the other's game was told of.
    playing: (state) => before !== null && sent(state) >= before.sent + 100 && got(state) >= before.got + 100,
  };
};
