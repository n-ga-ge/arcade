// Tom Clancy's Ghost Recon: Jungle Storm: Multiplayer > Host Game / Join
// Game. A deathmatch for up to eight, here for two, on "(4-8) Mission 01",
// five minutes, five points.
//
// The game sets the phone's name once when it starts. The host listens on
// RFCOMM channel 21 ("Waiting for players to join game", seven open slots).
// The joiner searches ("Select a host you wish to join"), lists the host,
// asks its service discovery for the channel, connects, hangs up and listens
// itself on the next channel ("Connected. Waiting for the game to start");
// the host's list then has its name. Start Session connects back on two
// RFCOMM channels, one per direction, and both show the lobby; the host's
// Start begins the match.
//
// The host runs the game: it sends its state all the time, about 48 bytes a
// second, in the lobby and in the match alike, and the joiner sends nothing
// but its keys, three or four bytes when one is pressed or let go. So the
// traffic cannot tell the lobby from the match, but it can tell that the
// joiner's keys in play reached the host: see `playing`.
export default ({ event, hosting, connected, inquired, open, gamePort }) => {
  // The title is up about ten seconds after the first frame, and after
  // 25 seconds it turns into a demo of the campaign (so with two emulators a
  // first press often meets the demo, or the moment it begins). Up ends the
  // demo for the title and does nothing on it; 5 ends the demo too. 5 on the
  // title is the profile list; there the right soft key asks "Are you sure
  // you want to quit?" with No selected, which 5 takes. So 5, rsk, 5, rsk, 5
  // ends on the profile list from the title, from the demo, and when the
  // first 5 was lost (rsk does nothing on the title). 5 on the list's first
  // row (a new profile on a page that has none) is the main menu, on
  // Campaign; Challenges is grey and skipped by Down.
  const menu = (wait) => [
    { wait },
    { key: 'up', hold: 100, wait: 3000, repeat: 3 },
    { key: '5', hold: 100, wait: 4000 },
    { key: 'rsk', hold: 100, wait: 2500 },
    { key: '5', hold: 100, wait: 4000 },
    { key: 'rsk', hold: 100, wait: 2500 },
    { key: '5', hold: 100, wait: 4000 }, // the profile list
    { key: '5', hold: 100, wait: 5000 }, // the first profile -> the main menu
    { key: 'down', hold: 100, wait: 1500 }, // Multiplayer
    { key: '5', hold: 100, wait: 3000 }, // -> Host Game / Join Game / Statistics / Bluetooth
  ];
  // Bytes the joiner sent to the host on the game's connections.
  const fromJoiner = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.rxBytes, 0);
  let before = null;
  const mark = (state) => { before = fromJoiner(state); return false; };
  return {
    host: [
      ...menu(15000),
      { key: '5', hold: 100, wait: 5000, repeat: 2, until: hosting }, // Host Game
    ],
    // The joiner's game has been on its title or in its demo for as long as
    // the host's script took. (Replayed alone on a page just loaded, with
    // /play: wait for the title first.)
    join: [
      ...menu(3000),
      { key: 'down', hold: 100, wait: 1500 }, // Join Game
      { key: '5', hold: 100, wait: 12000, until: inquired }, // the host's name, "Search completed"
      { key: '5', hold: 100, wait: 8000, repeat: 2, until: event('listen', 'rfcomm', 0) }, // "Connected. Waiting for the game to start"
    ],
    joined: event('accept', 'rfcomm', 0),
    // Start Session: the lobby (players, settings, and Weapons, Character,
    // Server Setup, Start), the cursor on Weapons; Start is below and right
    // of it.
    start: [
      { wait: 3000 },
      { key: '5', hold: 100, wait: 6000, repeat: 2, until: connected },
      { key: 'down', hold: 100, wait: 1500 },
      { key: 'right', hold: 100, wait: 1500 },
      { key: '5', hold: 100, wait: 15000 }, // Start: the map loads on both
    ],
    // In the match each walks forward (2); the host turns, the joiner strafes
    // (4, 6) and steps back (8). The two start far apart and were not seen
    // to meet.
    play: [
      { wait: 500, until: mark },
      { key: '2', hold: 1500, wait: 300 },
      { key: 'left', hold: 500, wait: 300 },
    ],
    playJoiner: [
      { key: '2', hold: 1500, wait: 300 },
      { key: '4', hold: 500, wait: 300 },
      { key: '6', hold: 500, wait: 300 },
      { key: '8', hold: 500, wait: 1000 },
    ],
    // The joiner's presses in the match reached the host (four presses and
    // releases are about 28 bytes), and the host's state still flows. In the
    // lobby the number keys send nothing (its cursor keys do: 14 bytes for a
    // move), so a match that did not start fails this.
    playing: (state) => before !== null && fromJoiner(state) >= before + 12 && !!state.flow && state.flow.sent >= 20,
  };
};
