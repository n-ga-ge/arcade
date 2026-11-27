// Marcel Desailly Pro Soccer: Friendly > 2 Players > Server / Client. A
// friendly of France (the server) against Japan.
//
// The server listens on RFCOMM channel 21 ("Waiting for a client"). The
// client does not search: it asks the phone to choose a device, which with
// one other player in the room is answered without a list. It asks that
// device's service discovery for the channel, connects to 21, hangs up and
// listens on 21 and 22; the server connects back to both, one per
// direction, and both are back in the Friendly menu with two linked phones
// in its corner. From then on the server leads: Game opens the settings,
// teams, shirts and formation on both screens, and only the server has OK
// on most of them.
//
// The server sends the picture of the match: about 3900 bytes a second from
// the "Press 5 to start" screen on, about 4700 once the match runs; nothing
// crosses in the menus before it. The client sends only its key presses,
// about 39 bytes each. So the stream says that the server is past the
// kick-off screen, and the client's bytes that its keys reached the server.
export default ({ event, hosting, open, gamePort }) => {
  // The language flags wait for a key, as does "Press any key" after them.
  // OK chooses English; 0 passes "Press any key" and does nothing in the
  // main menu (Friendly, Cup, League, Career, Options, Quit), which has no
  // demo. Nothing tells a logo from the flags, so the first wait is long.
  const menu = (wait) => [
    { wait },
    { key: 'ok', hold: 120, wait: 5000 }, // English -> "Press any key"
    { key: '0', hold: 120, wait: 4000, repeat: 2 }, // -> the main menu, Friendly chosen
    { key: 'ok', hold: 120, wait: 3000 }, // Friendly -> Game, Penalty, 2 Players, Back
    { key: 'down', hold: 120, wait: 1500, repeat: 2 },
    { key: 'ok', hold: 120, wait: 3000 }, // 2 Players -> a box with Server and Client
  ];
  const got = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.rxBytes, 0);
  // A quarter of the server's stream at full speed: a machine at half speed
  // still passes, and nothing crosses in the menus before it.
  const streaming = (state) => Boolean(state.flow) && state.flow.sent >= 1000;
  // `mark` is not a test: it notes what the server has received when the
  // kick-off screen is up, and never holds.
  let before = null;
  const mark = (state) => { before = got(state); return false; };
  return {
    host: [
      ...menu(40000),
      { key: 'ok', hold: 120, wait: 5000, until: hosting }, // Server -> "Waiting for a client", "Server: ann"
    ],
    join: [
      ...menu(5000),
      { key: 'down', hold: 120, wait: 1500 },
      { key: 'ok', hold: 120, wait: 10000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // Client: no list, connected within seconds
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 4000 },
      { key: 'ok', hold: 120, wait: 4000 }, // Game -> Game Settings on both (Place: Home and Away)
    ],
    // Game Settings: OK (the right soft key) -> Team Selection, P1 France v
    // P2 Japan. Each confirms its team (OK, then 5); after the client's the
    // server has OK. Shirt Selection, Team Formation: OK; then Play on
    // both. The server: "Press 5 to start" -> the pitch at kick-off on both;
    // 5 on both kicks off.
    play: [
      { key: 'rsk', hold: 120, wait: 4000 },
      { key: 'ok', hold: 120, wait: 2500 },
      { page: 'joiner', key: 'ok', hold: 120, wait: 2500 },
      { key: '5', hold: 120, wait: 2500 },
      { page: 'joiner', key: '5', hold: 120, wait: 3000 },
      { key: 'rsk', hold: 120, wait: 4000 }, // -> Shirt Selection
      { key: 'rsk', hold: 120, wait: 4000 }, // -> Team Formation, France here, Japan on the client
      { key: 'rsk', hold: 120, wait: 2500 }, // Play
      { page: 'joiner', key: 'rsk', hold: 120, wait: 4000 }, // Play -> "Waiting server to start game"
      // "Press 5 to start" -> the kick-off; pressed again only while nothing
      // streams (a rate needs two reads of the page at most six seconds
      // apart, hence the step that only reads).
      { key: '5', hold: 120, wait: 5000 },
      { wait: 3000, until: streaming },
      { key: '5', hold: 120, wait: 5000, until: streaming },
      { wait: 500, until: mark },
      { key: '5', hold: 120, wait: 1000 },
      { page: 'joiner', key: '5', hold: 120, wait: 3000 }, // the match runs: the clock, at 00:00 on the kick-off screen, runs
      { key: 'down', hold: 1500, wait: 500 }, // the server's marked player runs
    ],
    playJoiner: [
      { key: 'up', hold: 1500, wait: 500 },
      { key: 'down', hold: 1500, wait: 2000 },
    ],
    // The server streams the match (at least 1000 bytes a second), and at
    // least two of the client's key presses since the kick-off screen
    // reached it.
    playing: (state) => streaming(state) && before !== null && got(state) >= before + 70,
  };
};
