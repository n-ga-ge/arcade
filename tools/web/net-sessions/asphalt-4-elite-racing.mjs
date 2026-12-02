// Asphalt 4: Elite Racing (N-Gage 2.0): Multiplayer > Quick Race > Host Game
// / Join Game. A race of three laps in Los Angeles for the two players alone
// ("1/2" and "2/2" at the top left), each seeing the other's car on the road
// with a red place marker over it, and both as dots on the map.
//
// The game's own words are the other way round from the test's: the player
// who chooses Join Game is the one who listens ("Looking for game..."), and
// the one who chooses Host Game searches ("Waiting for players to join
// game"), finds the listener and calls it. So the test's host, page a, chooses
// Join Game, and the test's joiner, page b, chooses Host Game.
//
// It plays over L2CAP through the N-Gage runtime's Bluetooth library, as ONE
// and Block Breaker Deluxe do: page a binds 1, 3, 5, ... and gets 5, listens
// there and registers a service record; page b's search finds the phone, asks
// its service discovery for the port and opens two connections to it, one per
// direction. Page b then asks "Confirm connection from: ANN" (Yes is marked)
// and lists its clients, with Start Game on OK and on the left soft key; page
// a says "Waiting for the game to start". Both then load the race and show a
// hint that takes any key.
//
// A car stands at the start until its player presses Up (or a nitro key);
// from then on it accelerates by itself.
//
// After the Gameloft logo the game asks "Do you want sound?" (Yes is marked),
// then shows its title ("Press center or 5 or A to start"), then the main
// menu with the cursor on Instant Play. A key pressed while the game still
// loads is lost, and an OK too many on the main menu would start a race
// alone, so the opening waits are long rather than the presses repeated, and
// both pages go through it together. The question does not wait for ever:
// left alone for half a minute the game shows a demo race, and the first key
// there only brings the question back, which left that page one screen
// behind. So the opening begins with *, which ends a demo and does nothing on
// the question.
export default ({ hosting, connected, inquired, flowing, gamePort }) => {
  const press = (key, wait, more = {}) => ({ key, hold: 100, wait, ...more });
  // Page a's press, then page b's, `wait` after both.
  const both = (key, wait, more = {}) => [press(key, 300, more), press(key, wait, { ...more, page: 'joiner' })];

  return {
    host: [
      { wait: 40000 }, // the logos; the sound question was there 25 s after the first frame here
      ...both('star', 4000), // out of the demo race, if the question has given way to it
      ...both('ok', 8000), // Yes: sound -> the title
      ...both('ok', 6000), // -> the main menu, the cursor on Instant Play
      // Multiplayer, the fifth entry. The menu's cursor slides: presses 400 ms
      // apart were lost, and OK then started a race alone.
      press('down', 800, { repeat: 4 }),
      press('down', 800, { repeat: 4, page: 'joiner' }),
      ...both('ok', 4000), // -> Quick Race / Custom Race
      ...both('ok', 4000), // Quick Race -> Host Game / Join Game
      press('down', 1000), // Join Game: the listener
      // -> "Looking for game..."
      press('ok', 6000, { repeat: 2, until: hosting }),
    ],
    join: [
      // Host Game -> "Waiting for players to join game": the search, the
      // service discovery and the two connections, then "Confirm connection
      // from: ANN".
      press('ok', 15000, { until: inquired }),
      { wait: 5000, repeat: 4, until: connected },
    ],
    // Page a accepted a connection of the game. (Its service discovery
    // accepts one on port 1 during the search already.)
    joined: (state) => (state.events || []).some((e) => e.op === 'accept' && e.result === 0 && gamePort(e)),
    start: [
      press('ok', 5000, { page: 'joiner' }), // Yes -> "Clients connected: 1 : ANN"
      press('ok', 12000, { page: 'joiner' }), // Start Game -> both load Los Angeles
    ],
    play: [
      // The loading screen's hint: any key. * is the camera in the race.
      press('star', 300, { page: 'joiner' }),
      press('star', 16000), // "Ready?", the countdown
      // Each drives off: Up starts the car (pressed before the countdown has
      // ended it does nothing, so page b gets it twice), and it steers a
      // little.
      { key: 'up', hold: 2500, wait: 300, page: 'joiner' },
      { key: 'up', hold: 2500, wait: 300 },
      { key: 'up', hold: 2500, wait: 300, page: 'joiner' },
      { key: 'left', hold: 300, wait: 2000, page: 'joiner' },
      { key: 'right', hold: 300, wait: 6000 },
    ],
    // In the race each end sends the other its car some ten times a second:
    // 200 to 300 bytes a second each way here. Before the race, on the
    // waiting screens, nothing of that size flows.
    playing: flowing(100),
  };
};
