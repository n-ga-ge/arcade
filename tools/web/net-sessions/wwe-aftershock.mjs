// WWE Aftershock: Multiplayer > Host / Join. Main Event > Exhibition, one
// superstar each, in the RAW ring: each player moves their own, the same on
// both screens.
//
// The host listens on RFCOMM channel 21 ("Waiting for clients"). The joiner
// searches ("Search Complete", "- Ann"), asks the host's service discovery,
// connects, hangs up and listens itself ("Connecting to Ann"); both drop the
// link. The host asks "Bo wants to join. Accept?", and Ok connects back on
// two RFCOMM channels, one per direction. From then on both screens follow
// the host's choices.
//
// The two channels stream all the time at a fixed rate: about 810 bytes a
// second from the host and 470 from the joiner at full speed, in the
// Multiplayer menu, while choosing, during the entrances and in the match
// alike, moving or not. So `playing` shows only that both ends still talk
// after the play script; that it is the match the screenshots must show.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // The main menu (Single-Player, Multiplayer, N-Gage Arena, Options, Exit)
  // is up about 20 s after the first frame and turns into a demo match
  // after about 25 s more. Left ends the demo and does nothing in the menu,
  // whose cursor goes round (Up from Single-Player is Exit). A press of
  // 120 ms was once lost in this menu, so the presses are 150.
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 150, wait: 3000, repeat: 3 },
    { key: 'down', hold: 150, wait: 1500 }, // Multiplayer
    { key: 'ok', hold: 150, wait: 3000 }, // -> Host / Join, "Bluetooth: On"
  ];
  return {
    host: [
      ...menu(20000),
      { key: 'ok', hold: 150, wait: 4000, repeat: 2, until: hosting }, // Host -> "Waiting for clients"
    ],
    join: [
      ...menu(3000),
      { key: 'down', hold: 150, wait: 1500 }, // Join
      { key: 'ok', hold: 150, wait: 12000, until: inquired }, // "Search Complete", "- Ann"
      { wait: 3000 },
      { key: 'ok', hold: 150, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // "Connecting to Ann"
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 3000 },
      // The joiner's knock is closed at once; while it is open, `connected`
      // would hold and the press below be left out.
      { wait: 1000, repeat: 10, until: (state) => !connected(state) },
      { key: 'ok', hold: 150, wait: 5000, repeat: 2, until: connected }, // Accept: Ok -> Main Event / Tag Team on both
    ],
    // "Choose Superstars": the upper one is the host's, the lower the
    // joiner's, Eddie Guerrero for both until the joiner's Right makes it
    // Chris Benoit (on both screens). Then the arena, "Get Ready" and
    // Continue on both, the entrances (about 45 s) and the match.
    play: [
      { key: 'ok', hold: 150, wait: 3000 }, // Main Event -> Exhibition, First Blood, ...
      { key: 'ok', hold: 150, wait: 4000 }, // Exhibition -> Choose Superstars
      { page: 'joiner', key: 'right', hold: 150, wait: 2000 },
      { key: 'ok', hold: 150, wait: 2000 },
      { page: 'joiner', key: 'ok', hold: 150, wait: 3000 }, // -> Choose Arena, RAW
      { key: 'ok', hold: 150, wait: 6000 }, // -> Get Ready
      { page: 'joiner', key: 'lsk', hold: 150, wait: 300 },
      { key: 'lsk', hold: 150, wait: 55000 }, // Continue: the entrances, then the match
      { key: 'right', hold: 1500, wait: 100 },
      { key: 'down', hold: 1000, wait: 100 },
    ],
    playJoiner: [
      { key: 'left', hold: 1500, wait: 100 },
      { key: 'up', hold: 1000, wait: 1000 },
    ],
    // A machine at a third of the speed still reaches this.
    playing: flowing(150),
  };
};
