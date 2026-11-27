// Rayman 3: Multiplayer > Host Game / Join Game.
//
// The joiner looks for devices, asks the host's service discovery for the
// game's channel, connects and hangs up at once: that only tells the host who
// it is. When the host starts, it connects back to the joiner on two RFCOMM
// channels, one for each direction.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // Any key ends the intro, the next opens the main menu. Back (7) is harmless
  // there and returns to it from the screen after, with the cursor on the
  // first entry: so two presses of each leave the menu in a known state
  // whether the game was still in its intro or already on the title screen.
  const menu = [
    { wait: 10000 },
    { key: '5', hold: 300, wait: 3000, repeat: 2 },
    { key: '7', hold: 300, wait: 2500, repeat: 2 },
    { key: 'down', hold: 300, wait: 2000 }, // Multiplayer
    { key: '5', hold: 300, wait: 3500 }, // -> Host Game / Join Game
  ];
  const host = [...menu, { key: '5', hold: 300, wait: 4000, repeat: 3, until: hosting }];
  return {
    host,
    join: [
      ...menu,
      { key: 'down', hold: 300, wait: 2000 }, // Join Game
      { key: '5', hold: 300, wait: 4000, repeat: 3, until: inquired }, // "1 host(s) found"
      { wait: 4000 },
      { key: '5', hold: 300, wait: 4000, repeat: 4, until: event('connect', 'rfcomm', 0) }, // select the host
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [{ wait: 3000 }, { key: '5', hold: 300, wait: 5000, repeat: 4, until: connected }],
    // Capture the Flag, its settings, the arena: then the match begins.
    play: [{ wait: 3000 }, { key: '5', hold: 300, wait: 6000, repeat: 3 }, { wait: 8000 }],
    // A match at full speed carries about 100 bytes a second from the host and
    // 75 back, and half of that in two Chromium pages drawing on the CPU; a
    // slower machine less still. The screens before it are no quieter, so this
    // shows that both ends still talk after the play script, and the
    // screenshots show the match.
    playing: flowing(5),
    // Tier 1: "Host Game" with the link down. The game panicked there while
    // the phone's Bluetooth switch read as off.
    solo: { script: host, expect: event('listen', 'rfcomm', 0), what: 'a listen on an RFCOMM channel' },
  };
};
