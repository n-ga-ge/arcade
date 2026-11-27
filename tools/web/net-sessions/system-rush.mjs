// System Rush: Multiplayer > Bluetooth Game: Host Game / Join Game. A race for
// two.
//
// The host listens on RFCOMM 21 ("Waiting for players to join System Rush
// game"). Join Game runs an inquiry and lists the host ("Select Host");
// choosing it asks the host's service discovery twice and connects to channel
// 21: one connection carries the rest. Then one of the two chooses the race
// (network, subnet, security level, Confirm Selection) while the other reads
// "Waiting for other player to select race"; here that was the joiner, the
// tester of 20 November saw the host do it, so the script presses on both.
// Both then choose and tune a vehicle ("Choose Co-Vec", "Optimize Co-Vec");
// the first to accept waits for the other. Nothing is sent while the two
// choose (0 bytes a second); the race carries 600 to 1300 bytes a second each
// way.
export default ({ event, hosting, inquired, connected, flowing }) => {
  // The main menu is up about 10 s after the first frame; left alone it gives
  // way to the title and a demo race, which the first key ends, back on the
  // main menu with the cursor on Story Mode. Left does nothing in the menu, so
  // two of them leave it on Story Mode whatever was showing. Multiplayer is
  // three down; the left soft key selects.
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 100, wait: 2500, repeat: 2 },
    { key: 'down', hold: 100, wait: 1000, repeat: 3 }, // Multiplayer
    { key: 'lsk', hold: 100, wait: 3000 }, // -> Bluetooth Game: status, name, Host Game / Join Game
  ];
  // One page's choices, from "Choose Co-Vec": the vehicle, then the five
  // points of "Optimize Co-Vec" (Speed takes two, Aero two, Drift one; the
  // left soft key adds one, and nothing to a stat that is full). With none
  // left the same key accepts, and on "Waiting for the game to start" it
  // does nothing: so the third press at Aero and at Drift is spare, and a
  // lost press elsewhere only leaves a point for the next stat.
  const vehicle = (page) => [
    { page, key: 'lsk', hold: 100, wait: 900, repeat: 3 }, // the Co-Vec, Speed, Speed
    { page, key: 'right', hold: 100, wait: 900 }, // Aero
    { page, key: 'lsk', hold: 100, wait: 900, repeat: 3 },
    { page, key: 'down', hold: 100, wait: 900 }, // Drift
    { page, key: 'lsk', hold: 100, wait: 900, repeat: 3 }, // the last point, Accept
  ];
  return {
    host: [
      ...menu(20000),
      { key: 'lsk', hold: 100, wait: 4000, repeat: 2, until: hosting }, // Host Game
    ],
    join: [
      ...menu(5000),
      { key: 'down', hold: 100, wait: 1000 }, // Join Game
      { key: 'lsk', hold: 100, wait: 8000, until: inquired }, // -> "Select Host" with the host's name
      { wait: 3000 },
      { key: 'lsk', hold: 100, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) },
    ],
    joined: event('accept', 'rfcomm', 0),
    // "Choose Network": the left soft key four times (KGBXtreme Systems,
    // Outer Salt Mine, Security Level 1, Confirm Selection) on the page that
    // chooses; on the waiting page the key does nothing. Each choice shows on
    // the waiting screen as it is made.
    start: [
      { wait: 1000, repeat: 10, until: connected }, // the connection, if it is not open yet
      { key: 'lsk', hold: 100, wait: 1200 },
      { page: 'joiner', key: 'lsk', hold: 100, wait: 1200 },
      { key: 'lsk', hold: 100, wait: 1200 },
      { page: 'joiner', key: 'lsk', hold: 100, wait: 1200 },
      { key: 'lsk', hold: 100, wait: 1200 },
      { page: 'joiner', key: 'lsk', hold: 100, wait: 1200 },
      { key: 'lsk', hold: 100, wait: 1200 },
      { page: 'joiner', key: 'lsk', hold: 100, wait: 4000 }, // -> "Choose Co-Vec" on both
    ],
    // Both vehicles, and the race begins. The host drives off first, then the
    // joiner, for longer, passes it: the host's screen marks the vehicle ahead
    // with a red bracket, and the places shown (top right) swap.
    play: [
      ...vehicle('host'),
      ...vehicle('joiner'),
      { wait: 6000, until: flowing(100) },
      { wait: 10000 }, // the countdown and the race's opening lines: traffic begins with them
      { key: '5', hold: 2500, wait: 300 },
      { page: 'joiner', key: '5', hold: 6000, wait: 300 },
    ],
    // The race: 600 to 1300 bytes a second each way here, the screens before
    // it nothing.
    playing: flowing(100),
  };
};
