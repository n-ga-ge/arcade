// Space Impact Evolution X: Play > New game > 2-player (server) /
// 2-player (client). Both ships in one level, one score.
//
// Either choice first asks the phone to switch Bluetooth on (the power mode
// notifier). The server then listens on an RFCOMM channel and waits; the
// client asks the phone for a device (the other member of the room), asks its
// service discovery for the channel and connects. The server picks a craft
// and the level starts on both.
export default ({ event, hosting, connected, carried, flowing }) => {
  // The main menu was up 12 s after the first frame. Left does nothing in it,
  // so it is safe on whatever the game shows when the script begins. (The
  // right soft key is Exit there, and it exits without asking.)
  const menu = [
    { wait: 36000 },
    { key: 'left', hold: 300, wait: 2000, repeat: 2 },
    { key: 'ok', hold: 300, wait: 3000 }, // Play -> New game / Help / Back
    { key: 'ok', hold: 300, wait: 3000 }, // New game -> Play / 2-player (server) / 2-player (client) / Back
  ];
  // Connecting exchanges under 50 bytes; a level about 300 a second each way
  // at full speed.
  const started = (state) => carried(state) > 1000;
  return {
    host: [
      ...menu,
      { key: 'down', hold: 300, wait: 2000 }, // 2-player (server)
      { key: 'ok', hold: 300, wait: 8000, until: hosting }, // "Please wait", with Back as its only entry
    ],
    join: [
      ...menu,
      { key: 'down', hold: 300, wait: 2000, repeat: 2 }, // 2-player (client)
      { key: 'ok', hold: 300, wait: 12000, until: event('connect', 'rfcomm', 0) }, // "Please wait" until the server picked a craft
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 3000 },
      { key: 'ok', hold: 300, wait: 8000, repeat: 2, until: started }, // "Select craft": the first one; in the level OK fires
    ],
    // Each ship to its own side and up the screen, so that the screenshots
    // show where the other player put it.
    play: [{ wait: 3000 }, { key: 'left', hold: 700, wait: 500 }, { key: 'up', hold: 600, wait: 1000 }],
    playJoiner: [{ key: 'right', hold: 700, wait: 500 }, { key: 'up', hold: 800, wait: 1000 }],
    // A tenth of the rate seen here: two pages drawing on the CPU of a slow
    // machine run at a fraction of the speed, and the rate with them.
    playing: (state) => connected(state) && flowing(30)(state),
  };
};
