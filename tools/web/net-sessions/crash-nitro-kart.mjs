// Crash Nitro Kart: Main Menu > Multiplayer > Host / Client. A single race
// for two on the first track (Terra 1, one lap), the other places taken by
// the computer: the host drives Crash, the client its own racer, and each
// sees the other's kart on the track and in the places.
//
// The host renames the phone (the game's mark before its name) and listens
// on RFCOMM channel 21 ("Waiting for players to join CNK game"). The client
// searches, lists the host ("Looking for CNK game"), asks its service
// discovery for the channel, connects, hangs up and listens itself ("Waiting
// for game to start"); the host's list then has the client's name with
// Accept and Reject. Accept, then Start Game, connects back on two RFCOMM
// channels, one per direction, and both show the race settings.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // The main menu (Single Player, Multiplayer, N-Gage Arena, ... Quit) goes
  // round and opens on Single Player. Left alone it shows a demo race; the
  // right soft key ends it for the main menu, goes back from a menu, and
  // does nothing on the main menu: a few of them end there from anywhere a
  // test starts.
  const menu = (wait) => [
    { wait },
    { key: 'rsk', hold: 100, wait: 2500, repeat: 4 },
    { key: 'down', hold: 100, wait: 1500 }, // Multiplayer
    { key: 'lsk', hold: 100, wait: 3000 }, // -> Choose Mode: Host / Client
  ];
  return {
    host: [
      ...menu(15000),
      { key: 'lsk', hold: 100, wait: 4000, repeat: 2, until: hosting }, // Host
    ],
    // The client's game has been on its main menu or in its demo for as long
    // as the host's script took. (Replayed alone on a page just loaded, with
    // /play: wait for the main menu first.)
    join: [
      ...menu(3000),
      { key: 'down', hold: 100, wait: 1500 }, // Client
      { key: 'lsk', hold: 100, wait: 8000, until: inquired }, // the host's name, soft key Connect
      { key: 'lsk', hold: 100, wait: 8000, repeat: 2, until: event('listen', 'rfcomm', 0) }, // "Waiting for game to start"
    ],
    joined: event('accept', 'rfcomm', 0),
    // Accept, then Start Game: the race settings (Mode, Type, Difficulty,
    // Track, Laps, Race!) on both. The first Down only shows the cursor on
    // Mode, and Down stops on Race!, so a few more do no harm; 5 starts it.
    start: [
      { wait: 3000 },
      { key: 'lsk', hold: 100, wait: 4000 }, // Accept: "BO ACCEPTED"
      { key: 'lsk', hold: 100, wait: 5000, repeat: 2, until: connected }, // Start Game
      { key: 'down', hold: 100, wait: 1200, repeat: 8 },
    ],
    // The race loads on both and starts with a countdown. Each holds
    // accelerate; the places at the bottom left change on both screens as
    // one passes the other.
    play: [
      { key: '5', hold: 100, wait: 18000 }, // Race!
      { key: '5', hold: 4000, wait: 300 },
    ],
    playJoiner: [{ key: '5', hold: 4000, wait: 300 }],
    // In the race the host sends about 85 bytes a second and the client 50,
    // driving or standing; the race settings screen carries about the same
    // (100 and 60), so the traffic cannot tell the race from the settings:
    // tier2-a.png and tier2-b.png do. What this does catch is a link that
    // stopped: nothing is connected before Start Game, and nothing flows
    // after a "Connection lost".
    playing: flowing(20),
  };
};
