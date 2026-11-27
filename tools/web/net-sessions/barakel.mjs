// Barakel: Multiplayer: Yes, Play > New Adventure; to join: game menu > Play >
// Join to a game.
//
// Only tier 1 so far: no host and join scripts yet.
export default ({ event }) => ({
  // The menu comes up with "Multiplayer:Yes". OK does nothing while the game
  // loads, then chooses Play and New Adventure, which is where it listens.
  // Before Bluetooth worked without a link this stopped the emulator
  // ("RuntimeError: null function").
  solo: {
    script: [{ wait: 5000 }, { key: 'ok', hold: 300, wait: 4000, repeat: 60, until: event('listen', 'rfcomm', 0) }],
    expect: event('listen', 'rfcomm', 0),
    what: 'a listen on an RFCOMM channel',
  },
});
