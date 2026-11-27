// Glimmerati: Start Game > (a name) > Multiplayer Race > Host Game / Join
// Game. A race for up to four, here for two, in Milan on Via Inizio, three
// laps: each sees the other's car on the road under its name in the room.
//
// The game does not rename the phone. Player Setup on the host listens on
// RFCOMM channel 21 ("Searching for players..."). The joiner searches
// ("Select Host"), lists the host, asks its service discovery for the
// channel, connects, hangs up and listens itself ("Waiting for host to set
// up game"); the host's list then has its name. Launch Game connects back
// on two RFCOMM channels, one per direction; both choose a car and meet on
// the grid, where the host's 5 starts the race.
//
// Both drop the link right after the joiner's knock, and the host's drop
// reaches the joiner a millisecond after its "OK", before the joiner's own.
// Told -1 then, as it was before a dropped link lasted a moment on the
// other side (docs/multiplayer.md, "A call that is given up"), the joiner
// never listened: the host's call back failed (-34) every two seconds and
// the test reached `connects`, through the player's relay (tier 3) in six
// attempts of seven. Now the joiner is told 0, as on a phone.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // The main menu (Start Game ... Quit) comes up by itself about 35 seconds
  // after the first frame with two emulators, on Start Game. Left alone it
  // turns into a demo race; Left ends the demo for the main menu and does
  // nothing there. (7 and the right soft key there ask to exit the game.)
  // Start Game asks for a name: one key, one letter (2 is a). Game Mode
  // Selection goes round and opens on Story Mode: Up is Multiplayer Race.
  const menu = (wait, letter) => [
    { wait },
    { key: 'left', hold: 100, wait: 3000, repeat: 4 },
    { key: 'ok', hold: 100, wait: 3000 }, // Start Game -> "Name your Character"
    { key: letter, hold: 100, wait: 1500 },
    { key: 'ok', hold: 100, wait: 3000 }, // -> Game Mode Selection
    { key: 'up', hold: 100, wait: 1500 }, // Multiplayer Race
    { key: 'ok', hold: 100, wait: 3000 }, // -> Host Game / Join Game, the name in the room
  ];
  return {
    // Host Game: the race's settings (Milan, Via Inizio, Laps: 3, Player
    // Setup), on Player Setup.
    host: [
      ...menu(25000, '2'),
      { key: 'ok', hold: 100, wait: 3000 }, // Host Game
      { key: 'ok', hold: 100, wait: 4000, repeat: 2, until: hosting }, // Player Setup: Launch Game, Refresh List
    ],
    // The joiner's game has been on its main menu or in its demo for as long
    // as the host's script took. (Replayed alone on a page just loaded, with
    // /play: wait for the main menu first.)
    join: [
      ...menu(3000, '3'),
      { key: 'down', hold: 100, wait: 1500 }, // Join Game
      { key: 'ok', hold: 100, wait: 10000, until: inquired }, // "Select Host", the host on the first row
      { key: 'ok', hold: 100, wait: 6000, repeat: 2, until: event('listen', 'rfcomm', 0) }, // "Waiting for host to set up game.."
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 3000 },
      { key: 'ok', hold: 100, wait: 5000, repeat: 2, until: connected }, // Launch Game: the host's Select Car, the joiner's summary
    ],
    // Each takes the first car (the joiner after Continue on its summary);
    // the grid: "Press Key 5 to start" on the host, "Waiting for Host..." on
    // the joiner. Then both drive off.
    play: [
      { key: 'ok', hold: 100, wait: 3000 }, // the host's car: "Waiting for other player(s) to select vehicle"
      { key: 'ok', hold: 100, wait: 3000, page: 'joiner' }, // Continue
      { key: 'ok', hold: 100, wait: 12000, page: 'joiner' }, // its car; the grid loads
      { key: '5', hold: 100, wait: 3000 }, // the race starts
      { key: '5', hold: 3000, wait: 300 },
    ],
    playJoiner: [{ key: '5', hold: 3000, wait: 300 }],
    // In the race the host sends about 110 bytes a second and the joiner 70,
    // driving or not; up to the grid the two exchanged about 230 bytes in
    // all.
    playing: flowing(30),
  };
};
