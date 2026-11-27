// X-Men Legends: Multiplayer > Join Game / Host Game. The first level in
// co-op: the host plays Wolverine and the joiner Cyclops (the hero's name
// in the top left corner of each screen), each camera on its own hero, the
// team of four on both.
//
// The host listens on RFCOMM channel 21 ("Waiting for players"). The joiner
// searches ("Select a host:", Ann), asks the host's service discovery,
// connects and hangs up ("Connecting to Ann"), and listens itself; the
// host's screen then has "Start game" over "Accept players: Bo". Start game
// asks its own service discovery questions, connects to the joiner's
// channel 21 and offers New Game and empty save slots; the joiner shows
// "Waiting for host to start the game".
//
// That one connection carries nothing until New Game. After the intro
// video the host sends the level, about 21 KB, and the game then streams
// about 20 bytes a second each way, in the opening dialogue and in play
// alike (walking about 110 from the host and 40 back).
export default ({ event, hosting, connected, inquired, open, gamePort, flowing }) => {
  // The title ("Press any key to continue") is up about 20 s after the
  // first frame and turns into a demo about 30 s later. Left ends the demo
  // for the title, the title for the main menu (Single-Player, Multiplayer,
  // Tutorial, Options, Exit), and does nothing there; the menu's cursor
  // goes round (Up from Single-Player is Exit).
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 120, wait: 3000, repeat: 3 },
    { key: 'down', hold: 120, wait: 1500 }, // Multiplayer
    { key: 'ok', hold: 120, wait: 3000 }, // -> Join Game / Host Game
  ];
  const toJoiner = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.txBytes, 0);
  const walk = [
    { key: 'down', hold: 1500, wait: 100 },
    { page: 'joiner', key: 'down', hold: 1500, wait: 500 },
  ];
  return {
    host: [
      ...menu(20000),
      { key: 'down', hold: 120, wait: 1500 },
      { key: 'ok', hold: 120, wait: 4000, repeat: 2, until: hosting }, // Host Game -> "Waiting for players"
    ],
    join: [
      ...menu(3000),
      { key: 'ok', hold: 120, wait: 12000, until: inquired }, // Join Game -> "Select a host:", Ann
      { key: 'ok', hold: 120, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // "Connecting to Ann"
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 3000 },
      // The joiner's knock is closed at once; while it is open, `connected`
      // would hold and the press below be left out.
      { wait: 1000, repeat: 10, until: (state) => !connected(state) },
      { key: 'ok', hold: 120, wait: 6000, repeat: 2, until: connected }, // Start game -> New Game and the slots
      { key: 'ok', hold: 120, wait: 8000 }, // New Game: the intro video on both
    ],
    // 5 skips the video on each page; then the opening dialogue, which the
    // host's 5 steps through on both screens (in play 5 attacks, so extra
    // presses do no harm). Then each walks: the other's screen shows it.
    play: [
      { page: 'joiner', key: '5', hold: 120, wait: 200 },
      { key: '5', hold: 120, wait: 8000 },
      { key: '5', hold: 120, wait: 2000, repeat: 16 },
      ...walk, ...walk,
    ],
    // The level was sent, and both ends still talk.
    playing: (state) => toJoiner(state) >= 15000 && flowing(5)(state),
  };
};
