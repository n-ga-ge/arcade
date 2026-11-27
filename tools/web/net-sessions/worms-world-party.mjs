// Worms World Party: Multiplayer > Host Quick Game / Join Game, each after
// picking a team. A match of two teams of worms, one player's turn at a time.
//
// The host registers two service records, one with the game's own UUID and
// its team's name, one for the serial port class with its RFCOMM channel, and
// listens. The joiner searches for devices and asks each one's service
// discovery four things: the record with the game's UUID, its name (the row
// in "Select Host"), the serial port record, its channel. Choosing the host
// connects to that channel; the host asks whether to play with that team,
// and on yes hangs up and connects back to the joiner, on one RFCOMM
// connection that carries the whole match.
//
// In the match only the player whose turn it is sends: its worm's state all
// the time, about 25 bytes a second, and more while it walks or fires. The
// other emulator sends nothing until the turn changes.
export default ({ event, hosting, inquired, open, gamePort }) => {
  // The title waits for 5. Left alone for half a minute it turns into a demo
  // match, which any key ends: Up does that and does nothing on the title, so
  // the 5 after it always meets the title. In the main menu the cursor is on
  // Single Game Deck; Right goes to Multiplayer and a second Right stays.
  const menu = (wait) => [
    { wait },
    { key: 'up', hold: 300, wait: 3000, repeat: 2 },
    { key: '5', hold: 400, wait: 4000 }, // the title -> the main menu
    { key: 'right', hold: 400, wait: 2500, repeat: 2 }, // Multiplayer
    { key: '5', hold: 400, wait: 4000 }, // -> Host Quick Game / Host Custom Game / Join Game
  ];
  const game = (state) => open(state).filter(gamePort);
  const sent = (state) => game(state).reduce((sum, conn) => sum + conn.txBytes, 0);
  const got = (state) => game(state).reduce((sum, conn) => sum + conn.rxBytes, 0);
  // When the match has loaded the host has sent about 750 bytes and received
  // about 420. Each player's turn then adds to its own side only: so these
  // two numbers say that the host had a turn and the joiner had one.
  const bothHadATurn = (state) => sent(state) >= 1050 && got(state) >= 700;
  // One go at a turn, pressed on both pages because either may have the first
  // turn: the keys do nothing for the player who is waiting. The worm walks a
  // few steps, aims its bazooka at the ground before it (Down) and fires with
  // the least power (a short 5): the shell bursts at its feet, which both
  // screens show at once and the worm's health shows after. The shot ends the
  // turn, and the next begins about ten seconds later.
  const turn = (wait) => [
    { page: 'joiner', key: 'right', hold: 1200, wait: 300 },
    { key: 'left', hold: 1200, wait: 300 },
    { page: 'joiner', key: 'down', hold: 1500, wait: 300 },
    { key: 'down', hold: 1500, wait: 300 },
    { page: 'joiner', key: '5', hold: 250, wait: 300 },
    { key: '5', hold: 250, wait },
  ];
  return {
    host: [
      ...menu(60000),
      { key: '5', hold: 400, wait: 4000 }, // Host Quick Game -> Select Team
      { key: '5', hold: 400, wait: 6000, until: hosting }, // Dev Boys -> "is waiting for clients to connect"
    ],
    // The joiner's game has run for as long as the host's script took and is
    // in its demo by now. (Replayed alone on a page just loaded, with /play:
    // wait for the title first.)
    join: [
      ...menu(5000),
      { key: 'down', hold: 400, wait: 2500 }, // Join Game
      { key: '5', hold: 400, wait: 4000 }, // -> Select Team
      { key: 'down', hold: 400, wait: 2500 }, // Breakfasts
      { key: '5', hold: 400, wait: 6000, until: inquired }, // -> Select Host, "is looking for hosts"
      { wait: 12000 }, // one search and its four questions: the host's team in the list
      { key: '5', hold: 400, wait: 8000, repeat: 6, until: event('connect', 'rfcomm', 0) }, // the host
    ],
    joined: event('accept', 'rfcomm', 0),
    // "Do you want to play with Breakfasts?": 5 is yes. The joiner's own
    // connection is open until then, so the test is the host's connection back.
    start: [
      { wait: 3000 },
      { key: '5', hold: 400, wait: 8000, repeat: 3, until: event('connect', 'rfcomm', 0) },
    ],
    // The match loads, a banner names the team that begins, then turns of 45
    // seconds. Four goes, so that a machine at half speed, where the first
    // comes before the match has loaded, still gets a move into a turn of each
    // player. The last is not waited out: the screenshots then show a worm
    // that has just fired.
    play: [{ wait: 25000 }, ...turn(16000), ...turn(16000), ...turn(16000), ...turn(4000)],
    // Byte counts the lobby and the loading never reach. They show a match in
    // which each side had its turn; that a worm walked and fired on one screen
    // and the other showed it is for the screenshots to say.
    playing: bothHadATurn,
  };
};
