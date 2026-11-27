// Catan: Start Game > multiplayer > Bluetooth > Host Game / Join Game. The
// board game for four: the two players and two computer players the host
// chooses, on a map the game deals.
//
// Each side is asked to let the game change the phone's name ("Bluetooth ID
// will be temporarily changed"); it puts the game's UID before it. The host
// listens on RFCOMM channel 22 (21 the first time); the joiner searches
// ("Looking for Catan game", a minute unless 5 ends it), lists the host,
// asks its service discovery for the channel, connects, hangs up and listens
// itself ("Waiting for the game to start."); the host's list then has its
// name. START GAME connects back on two RFCOMM channels, one per direction.
//
// The game is played in turns and sends only what a player does, so the test
// is a byte count, not a rate: see `playing`.
export default ({ event, hosting, connected, inquired, open, gamePort }) => {
  // The title ("Press the Key 5 to start") is up half a minute after the
  // first frame with two emulators on a busy machine; left alone a while it
  // turns into a demo game. 7 ends the demo for the title, goes back one
  // menu, and does nothing on the title, so a few of them end on the title
  // from anywhere. The menus open with the cursor on their first entry.
  const menu = (wait) => [
    { wait },
    { key: '7', hold: 100, wait: 2500, repeat: 4 },
    { key: '5', hold: 100, wait: 3000 }, // the title -> Main Menu
    { key: '5', hold: 100, wait: 3000 }, // Start Game -> single-player / multiplayer
    { key: 'down', hold: 100, wait: 1500 },
    { key: '5', hold: 100, wait: 3000 }, // multiplayer -> Bluetooth / N-Gage Arena
    { key: '5', hold: 100, wait: 3000 }, // Bluetooth -> Host Game / Join Game
  ];
  // Bytes the joiner sent to the host on the game's connections.
  const fromJoiner = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.rxBytes, 0);
  let before = null;
  const mark = (state) => { before = fromJoiner(state); return false; };
  return {
    host: [
      ...menu(25000),
      { key: '5', hold: 100, wait: 3000 }, // Host Game -> "Press Key 5 to accept"
      { key: '5', hold: 100, wait: 5000, repeat: 2, until: hosting }, // "Waiting for players to join Catan game."
    ],
    // The joiner's game has been on its title or in its demo for as long as
    // the host's script took. (Replayed alone on a page just loaded, with
    // /play: wait for the title first.)
    join: [
      ...menu(3000),
      { key: 'down', hold: 100, wait: 1500 }, // Join Game
      { key: '5', hold: 100, wait: 3000 }, // -> "Press Key 5 to accept"
      { key: '5', hold: 100, wait: 8000, until: inquired }, // "Looking for Catan game"
      // 5 ends the search with the host listed, 5 chooses it, 5 on YES at
      // "Okay?": the joiner listens. On "Waiting for the game to start." 5
      // does nothing.
      { key: '5', hold: 100, wait: 4000, repeat: 4, until: event('listen', 'rfcomm', 0) },
    ],
    joined: event('accept', 'rfcomm', 0),
    // The host's list: the joiner's name, two empty rows, START GAME, Back,
    // round; the cursor on the joiner's row (5 there would send it away). Up
    // twice is START GAME, then YES at "Okay?".
    start: [
      { wait: 3000 },
      { key: 'up', hold: 100, wait: 1500, repeat: 2 },
      { key: '5', hold: 100, wait: 3000 },
      { key: '5', hold: 100, wait: 6000, until: connected },
    ],
    // The host chooses the two other players from a grid of faces (both
    // screens show each choice), then both accept the map ("Play this
    // map ?"). Both are asked to roll for the order of play, the host
    // first: 5 closes the message and 5 rolls, and the dice then stand by the
    // player's name on both screens.
    play: [
      { wait: 3000 },
      { key: 'right', hold: 100, wait: 2500 },
      { key: '5', hold: 100, wait: 2500 },
      { key: 'down', hold: 100, wait: 2500 },
      { key: '5', hold: 100, wait: 2500 },
      { key: '5', hold: 100, wait: 15000 }, // "Okay?": the map loads
      { key: '5', hold: 100, wait: 3000 }, // "Play this map ?"
      { key: '5', hold: 100, wait: 5000, page: 'joiner' },
      { key: '5', hold: 100, wait: 2500 }, // "Please roll the dice, <host>."
      { key: '5', hold: 100, wait: 4000 },
      { wait: 500, until: mark },
    ],
    playJoiner: [
      { key: '5', hold: 100, wait: 2500 }, // "Please roll the dice, Bo."
      { key: '5', hold: 100, wait: 10000 }, // the computer players roll too
    ],
    // The joiner's roll reached the host: it sends 178 bytes for it and
    // nothing while it waits for its turn (when the map is accepted the
    // joiner has sent about 1550 bytes, after its roll about 1820). Before
    // that the host's own roll went the other way; the screenshots show
    // both pairs of dice on both screens.
    playing: (state) => before !== null && fromJoiner(state) >= before + 100,
  };
};
