// Virtua Cop: Start Game > New Game > Multi Player > Bluetooth > Host Game /
// Join Game. A score duel: each player plays their own run of the same
// level, sees its own cursor and shots only, and the other's score on its
// score line; at the end each can read the other's statistics.
//
// In this game the side that listens is Join Game ("FINDING HOSTS", RFCOMM
// channel 21), and Host Game searches ("FINDING CLIENTS"), asks service
// discovery, lists the other by name and connects when its player has
// chosen Launch, the level and the difficulty. Host Game searches only
// once, so Join Game must be waiting first. So the test's host (the page
// that listens, Ann) is the game's Join Game, and the test's joiner (Bo)
// the game's Host Game, which does all the choosing.
//
// The one RFCOMM connection opens with the difficulty, when both load the
// level, and carries about 9 bytes a second each way while the level runs;
// nothing is connected before. Nobody shoots back in this test, so both
// lose their six lives (Easy) about a minute into the level, both screens
// show Final Statistics, and the traffic stops.
export default ({ event, hosting, inquired, flowing }) => {
  // "press any key" turns into the main menu (Start Game, Options, High
  // Scores, Quit) by itself after about 20 s. Left ends it and does nothing
  // in the menu, whose cursor goes round (Up from Start Game is Quit).
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 100, wait: 2500, repeat: 2 },
    { key: 'ok', hold: 100, wait: 2500 }, // Start Game -> Continue, Load Game, New Game (the cursor), Instructions, Back
    { key: 'ok', hold: 100, wait: 2500 }, // New Game -> Single Player, Multi Player, Back
    { key: 'down', hold: 100, wait: 1200 },
    { key: 'ok', hold: 100, wait: 2500 }, // Multi Player -> N-Gage Arena, Bluetooth, Back
    { key: 'down', hold: 100, wait: 1200 },
    { key: 'ok', hold: 100, wait: 2500 }, // Bluetooth -> Host Game, Join Game, Back
  ];
  // Each player fires at the first enemy, who stands right of and below the
  // cursor's starting place (the cursor moves with the frames, so on a slow
  // machine it may stop short and miss). A hit is 150 points on the
  // player's own score line and on the other's, in its opponent field.
  const shots = [
    { key: 'right', hold: 550, wait: 200 },
    { key: 'down', hold: 250, wait: 200 },
    { key: '5', hold: 100, wait: 400, repeat: 3 },
  ];
  return {
    host: [
      ...menu(20000),
      { key: 'down', hold: 100, wait: 1200 },
      { key: 'ok', hold: 100, wait: 4000, repeat: 2, until: hosting }, // Join Game -> "FINDING HOSTS"
    ],
    join: [
      ...menu(3000),
      { key: 'ok', hold: 100, wait: 15000, until: inquired }, // Host Game -> "FINDING CLIENTS", then ANN
      { wait: 3000 },
      { key: 'lsk', hold: 100, wait: 3000 }, // Launch -> Select Level: Docks, Garage, Lobby, Office
      { key: 'ok', hold: 100, wait: 3000 }, // Docks -> Difficulty
      { key: 'ok', hold: 100, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // Easy: both load the Docks
    ],
    joined: event('accept', 'rfcomm', 0),
    play: [{ wait: 8000 }, ...shots],
    playJoiner: shots,
    // The level runs: both ends still send (9 bytes a second at full speed,
    // 5 seen with Firefox joining). The screens before it hold no
    // connection, and the ones after it send nothing.
    playing: flowing(2),
  };
};
