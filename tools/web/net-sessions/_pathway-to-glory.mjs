// The Local battleground session of Pathway to Glory and of Ikusa Islands,
// which have the same menus, Bluetooth and battle keys: pathway-to-glory.mjs
// and pathway-to-glory-ikusa-islands.mjs pass their numbers in. Not a session
// itself (its name starts with _).
//
// `ownTurn` is how many bytes the host's own turn surely adds to what it
// sends.
export const pathwaySession = ({ event, hosting, connected, inquired, open, gamePort }, { ownTurn }) => {
  // The game's pictures play as a slideshow before the main menu (Start
  // game, Options, N-Gage Arena, Quit), and any screen left alone for half a
  // minute turns into that slideshow, which the next key only ends. 0 ends
  // it and does nothing in the main menu, nor on the battle map; it is
  // pressed before each page's keys wherever that page may have waited.
  const menu = (wait) => [
    { wait },
    { key: '0', hold: 120, wait: 3000, repeat: 3 },
    { key: 'ok', hold: 120, wait: 3000 }, // Start game -> Storyline: Solo player, Cooperative; Multiplayer: Local battleground, Global battleground
    { key: 'down', hold: 120, wait: 1500, repeat: 2 },
    { key: 'ok', hold: 120, wait: 3000 }, // Local battleground -> Bluetooth: Host a game, Join a game; Hot-Seat
  ];
  // The briefing (Next), the mission map (Next), "Choose team for mission"
  // (OK), "Assign gear for soldier" (Start game).
  const ready = (page) => [
    { page, key: '0', hold: 120, wait: 2000 },
    { page, key: 'lsk', hold: 120, wait: 3000, repeat: 2 },
    { page, key: 'ok', hold: 120, wait: 3000, repeat: 2 },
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
      { key: 'ok', hold: 120, wait: 3000 }, // Host a game -> Create game, the battleground, levels, soldiers
      { key: 'lsk', hold: 120, wait: 5000, repeat: 2, until: hosting }, // Create -> "Player-Ann / Waiting for players to join the game"
    ],
    join: [
      ...menu(5000),
      { key: 'down', hold: 120, wait: 1500 },
      { key: 'ok', hold: 120, wait: 10000, until: inquired }, // Join a game -> "Search more servers / Select a host: Ann"
      { key: 'down', hold: 120, wait: 1500 },
      { key: 'ok', hold: 120, wait: 6000, until: event('connect', 'rfcomm', 0) }, // Ann -> "Waiting for host to start the game"
    ],
    joined: event('accept', 'rfcomm', 0),
    // "Waiting for players (1/5)", the cursor on Start game, Bo marked.
    start: [
      { wait: 3000 },
      { key: 'ok', hold: 120, wait: 6000, repeat: 2, until: connected }, // Start game -> "Set teams": ALLIES Ann, AXIS Bo
    ],
    play: [
      { key: 'ok', hold: 120, wait: 40000 }, // Start the battle -> pictures while it loads, then the briefing on both
      ...ready('host'),
      ...ready('joiner'),
      { wait: 12000 }, // "Waiting for players... 0/1 players ready", then the battle map
      { wait: 500, until: mark },
      // The host's turn (its clock runs): Right moves the cursor a square,
      // 5 sends its soldier there; 7 opens the menu on End turn, OK ends it.
      { key: '0', hold: 120, wait: 1500 },
      { key: 'right', hold: 120, wait: 1500 },
      { key: '5', hold: 120, wait: 3000 },
      { key: '7', hold: 120, wait: 2500 },
      { key: 'ok', hold: 120, wait: 5000 }, // -> "Enemy turn" here, the joiner's soldier panel there
    ],
    // The joiner's turn, the same way; then the host has the turn again and
    // the joiner reads "Enemy turn", which the screenshots show.
    playJoiner: [
      { key: '0', hold: 120, wait: 1500 },
      { key: 'right', hold: 120, wait: 1500 },
      { key: '5', hold: 120, wait: 3000 },
      { key: '7', hold: 120, wait: 2500 },
      { key: 'ok', hold: 120, wait: 5000 },
    ],
    // Since the battle began the host sent at least `ownTurn` bytes (its
    // turn) and received at least 80 (more than its own turn brings back:
    // the joiner's turn too).
    playing: (state) => before !== null && sent(state) >= before.sent + ownTurn && got(state) >= before.got + 80,
  };
};
