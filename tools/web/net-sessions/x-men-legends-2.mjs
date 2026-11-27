// X-Men Legends II: Rise of Apocalypse: Multiplayer > Join Game / Host Game.
// The Sanctuary in co-op: the host plays Cyclops and the joiner Bishop (the
// hero's name in the top left corner of each screen), each camera on its
// own hero, the team of four on both. The menus and the Bluetooth steps are
// those of X-Men Legends (x-men-legends.mjs).
//
// The host listens on RFCOMM channel 21 ("Waiting for players"). The joiner
// searches ("Select a host:", Ann), asks the host's service discovery,
// connects and hangs up ("Connecting to Ann"), and listens itself; the
// host's screen then has "Start game" over "Accepted players: Bo". Start
// game asks its own service discovery questions, connects to the joiner's
// channel 21 and offers New Game and empty save slots; the joiner shows
// "Waiting for host to start the game".
//
// That one connection carries nothing until New Game. After the intro
// video and "Loading" the host sends the level, about 20 KB. Unlike X-Men
// Legends' the game then sends nothing while nobody moves; walking sends
// about 290 bytes a second from the host and 50 from the joiner.
export default ({ event, hosting, connected, inquired, open, gamePort }) => {
  // The logos, a rating screen, then the title ("Press any key to
  // continue") about 27 s after the first frame, which turns into a demo
  // about 25 s later. Left ends the demo
  // for the title, the title for the main menu (Single-Player, Multiplayer,
  // N-Gage Arena, Options, Exit), and does nothing there; the menu's cursor
  // goes round (Up from Single-Player is Exit).
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 120, wait: 3000, repeat: 3 },
    { key: 'down', hold: 120, wait: 1500 }, // Multiplayer
    { key: 'ok', hold: 120, wait: 3000 }, // -> Join Game / Host Game
  ];
  const toJoiner = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.txBytes, 0);
  const fromJoiner = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.rxBytes, 0);
  // `mark` is not a test: it notes the counts before the heroes walk and
  // never holds, so its step is always carried out. (With --serve, /play
  // and /check build the session anew, so the note is lost there.)
  let before = null;
  const mark = (state) => {
    before = { sent: toJoiner(state), received: fromJoiner(state) };
    return false;
  };
  const walk = [
    { key: 'down', hold: 1500, wait: 100 },
    { page: 'joiner', key: 'right', hold: 1500, wait: 500 },
  ];
  return {
    host: [
      ...menu(30000),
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
    // 5 skips the video on each page; "Loading", then Xavier's briefing,
    // which the host's 5 steps through on both screens, "Sidequest
    // Unlocked" (in play 5 attacks, so extra presses do no harm). Then each
    // walks: the other's screen shows it.
    play: [
      { page: 'joiner', key: '5', hold: 120, wait: 200 },
      { key: '5', hold: 120, wait: 10000 },
      { key: '5', hold: 120, wait: 2000, repeat: 14 },
      { wait: 3000, until: mark },
      ...walk, ...walk, ...walk,
    ],
    // The level was sent, and both heroes' steps crossed the link.
    playing: (state) => before !== null && toJoiner(state) >= 15000
      && toJoiner(state) >= before.sent + 300 && fromJoiner(state) >= before.received + 60,
  };
};
