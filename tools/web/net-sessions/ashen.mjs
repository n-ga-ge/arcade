// Ashen: Start > Multiplayer > Host Game / Join Game. A deathmatch for up to
// four, here for two, on the map DM 1 with a limit of five minutes.
//
// The game puts its mark before the phone's name when it starts
// ("[101fd3e9]Ann") and lists only hosts whose name has it. The host listens
// on RFCOMM channel 21 ("WAITING FOR PLAYERS..."). The joiner searches, asks
// the host's service discovery for the channel, connects, hangs up and
// listens itself on channels 21 and 22 ("Waiting For The Game To Start...");
// the host then lists its name. Launch connects back to both, one channel
// per direction, and both load the map.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // The title ("Press any key to start") is up half a minute after the first
  // frame with two emulators on a busy machine. Left alone for a minute, the
  // title and the main menu turn into a demo. Left ends the demo for the
  // title, leaves the title for the main menu and does nothing there, so a
  // few of them end on the main menu's first entry, Start, from all three.
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 120, wait: 2500, repeat: 6 },
    { key: 'ok', hold: 120, wait: 3000 }, // Start -> New Game / Load Game (grey) / Multiplayer
    { key: 'down', hold: 120, wait: 1500 }, // Multiplayer
    { key: 'ok', hold: 120, wait: 3000 }, // -> Host Game / Join Game
  ];
  return {
    // Server Setup: the game type, the map, the limit, Continue, Cancel. OK
    // on Continue listens. A Down that was lost leaves the cursor on the
    // limit, where OK changes the limit: one Down more and OK again.
    host: [
      ...menu(20000),
      { key: 'ok', hold: 120, wait: 3000 }, // Host Game -> Server Setup
      { key: 'down', hold: 120, wait: 1200, repeat: 3 }, // Continue
      { key: 'ok', hold: 120, wait: 5000, until: hosting }, // "WAITING FOR PLAYERS...", Launch
      { key: 'down', hold: 120, wait: 1200, until: hosting },
      { key: 'ok', hold: 120, wait: 5000, until: hosting },
    ],
    // The joiner's game has run for as long as the host's script took and is
    // on its title or in its demo. (Replayed alone on a page just loaded,
    // with /play: wait for the title first.)
    join: [
      ...menu(3000),
      { key: 'down', hold: 120, wait: 1500 }, // Join Game
      { key: 'ok', hold: 120, wait: 8000, repeat: 2, until: inquired }, // -> the host's name, Join / Select Host / Cancel
      { wait: 4000 }, // Join is grey until the host is listed
      // Join. Once the joiner listens the same key would be Cancel, so it is
      // pressed again only while the joiner does not listen.
      { key: 'ok', hold: 120, wait: 8000, repeat: 3, until: event('listen', 'rfcomm', 0) },
    ],
    joined: event('accept', 'rfcomm', 0),
    // Launch: the host's cursor is on it. In the map OK does nothing.
    start: [
      { wait: 3000 },
      { key: 'ok', hold: 120, wait: 6000, repeat: 3, until: connected },
    ],
    // Both stand in the map with the same clock running down from 5:00, the
    // host outside a house in the town, the joiner in the library. Each walks
    // and turns; the two are too far apart to see each other.
    play: [
      { wait: 10000 },
      { key: 'up', hold: 1500, wait: 500 },
      { key: 'left', hold: 500, wait: 500 },
    ],
    playJoiner: [
      { key: 'up', hold: 1500, wait: 500 },
      { key: 'right', hold: 500, wait: 500 },
    ],
    // In the map the host sends about 5200 bytes a second and the joiner
    // 3400, standing or walking (two emulators at full speed). Nothing is
    // connected in the lobby, and a paused game sends nothing at all: a tenth
    // of the rate says the map runs on both.
    playing: flowing(350),
  };
};
