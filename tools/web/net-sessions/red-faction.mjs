// Red Faction: Play > VS > Host / Join. A deathmatch for two on the map shown
// beside Host (Hellpit), to the frag limit below Join (5).
//
// Host listens on RFCOMM 15 ("Waiting for player", "Press 7 to exit"). Join
// runs an inquiry and lists the host ("Looking for game"); choosing it
// connects to channel 15 at once, with no service discovery, and both load
// the map: one connection carries the match from the start, there is no
// lobby. In the match each side sends about 900 bytes a second; before the
// connection nothing is sent. So a connection with traffic is a match; the
// screenshots show it.
//
// The two start far apart in a maze of corridors and were not seen meeting:
// what shows on both screens is the game menu, which one player opens and
// the other's screen shows too (the match goes on beneath it, traffic and
// all).
export default ({ event, hosting, inquired, flowing }) => {
  // The main menu (Play, Options, Help, Credits, Quit) is up about 10 s after
  // the first frame, cursor on Play. The right soft key goes back to it from
  // the screen after and does nothing on it, the left one selects; VS is the
  // third entry of Play, Host the first of VS.
  const menu = (wait) => [
    { wait },
    { key: 'rsk', hold: 100, wait: 2000, repeat: 2 },
    { key: 'lsk', hold: 100, wait: 2500 }, // Play -> New Game, Load, VS
    { key: 'down', hold: 100, wait: 1200, repeat: 2 }, // VS
    { key: 'lsk', hold: 100, wait: 2500 }, // -> Host (Hellpit), Join, Frag limit 5
  ];
  return {
    host: [
      ...menu(20000),
      { key: 'lsk', hold: 100, wait: 4000, repeat: 2, until: hosting }, // Host -> "Waiting for player"
    ],
    join: [
      ...menu(5000),
      { key: 'down', hold: 100, wait: 1200 }, // Join
      { key: 'lsk', hold: 100, wait: 8000, until: inquired }, // -> "Looking for game" with the host's name
      { key: 'lsk', hold: 100, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // -> the map loads on both
    ],
    joined: event('accept', 'rfcomm', 0),
    // In the map: each turns and walks a little, then the joiner opens its
    // game menu (Sound, Music, Quit to Menu), which the host's screen shows as
    // well.
    play: [
      { wait: 8000 },
      { key: 'left', hold: 500, wait: 300 },
      { key: 'up', hold: 800, wait: 500 },
    ],
    playJoiner: [
      { key: 'right', hold: 500, wait: 300 },
      { key: 'up', hold: 800, wait: 500 },
      { key: 'lsk', hold: 100, wait: 2000 },
    ],
    // 900 bytes a second each way here, with the menu open as without.
    playing: flowing(100),
  };
};
