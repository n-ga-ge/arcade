// Splinter Cell: Chaos Theory: Multiplayer > Host Game / Join Game. A co-op
// mission for two (Rooftops, the first), one agent each.
//
// The host listens on an RFCOMM channel and shows its lobby. The joiner
// searches, lists the host by its name, asks its service discovery for the
// channel, connects, hangs up and listens itself ("Waiting for the game to
// start"). The host's lobby then lists both; "Connect Players" connects back
// on two RFCOMM channels, gives each player a role, and "Start" loads the
// mission on both.
export default ({ event, hosting, connected, inquired, carried, open, gamePort }) => {
  // The title waits for 5 and takes nothing else but the pad's centre, and
  // every key selects in the main menu, so no press here is harmless when it
  // comes twice. Keys are held 100 ms: held 300 ms, a 5 counted twice once
  // the game ran recompiled (the title went on into Single-Player, and the
  // joiner's 5 on Multiplayer chose Host Game in the submenu): the title gets one long wait (it was up 15 s after the first
  // frame with two emulators on a busy machine) and one press, and the two
  // after it follow at once. A title left alone for a minute turns into a
  // demo ("Spectator mode"): Left ends the demo and does nothing on the title.
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 100, wait: 3000, repeat: 2 },
    { key: '5', hold: 100, wait: 4000 }, // the title -> the main menu, cursor on Single-Player
    { key: 'down', hold: 100, wait: 2000 }, // Multiplayer
    { key: '5', hold: 100, wait: 4000 }, // -> Host Game / Join Game / Bluetooth Settings
  ];
  // The two channels carry one direction each. Connecting the players takes
  // about 800 bytes from the host and 20 from the joiner, the start 3 more.
  // From the mission's briefing on the host sends its state all the time, 60
  // bytes a second at full speed, and the joiner only its moves, 14 bytes each.
  const started = (state) => carried(state) > 1500;
  const fromJoiner = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.rxBytes, 0);
  return {
    host: [
      ...menu(45000),
      { key: '5', hold: 100, wait: 8000, until: hosting }, // Host Game -> the lobby
    ],
    // The joiner's game has been running for as long as the host's script
    // took, over a minute, so its title needs no long wait here. (Replayed
    // alone on a page just loaded, with /play: wait for the title first.)
    join: [
      ...menu(10000),
      { key: 'down', hold: 100, wait: 2000 }, // Join Game
      { key: '5', hold: 100, wait: 15000, until: inquired }, // the search; "Search complete" and the host's name
      { key: '5', hold: 100, wait: 8000, repeat: 3, until: event('connect', 'rfcomm', 0) }, // the host in the list
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 4000 },
      { key: 'up', hold: 100, wait: 2000 }, // from Settings to Connect Players
      { key: '5', hold: 100, wait: 8000, repeat: 2, until: connected }, // -> roles for both, cursor on Start
      { wait: 3000 },
      { key: '5', hold: 100, wait: 12000, repeat: 2, until: started }, // Start
    ],
    // The briefing: 5 takes it a line further, and once the agents can move it
    // is a jump on the spot. Then the joiner, who starts behind the host,
    // walks past it and turns round, so that each screenshot has both agents.
    play: [{ key: '5', hold: 100, wait: 4000, repeat: 12 }, { wait: 8000 }],
    playJoiner: [{ key: 'up', hold: 1300, wait: 1500 }, { key: '6', hold: 1250, wait: 2500 }],
    // The mission runs (the host's stream, at a rate a machine several times
    // slower still reaches) and a move of the joiner arrived: 23 bytes came
    // from it before the first.
    playing: (state) => !!state.flow && state.flow.sent >= 5 && fromJoiner(state) >= 37,
  };
};
