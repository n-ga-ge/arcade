// Operation Shadow: Start > New Game > Multiplayer > Host Game / Join Game.
// A deathmatch on Level 1, each player a soldier walking the level in 3D.
//
// The host renames the phone ("[101fd3d6]Ann", the joiner lists "Ann") and
// listens on RFCOMM channel 21 ("Waiting for players"). The joiner searches,
// asks the host's service discovery for the channel, lists the host under
// "Select Host"; Join connects to 21, both drop the link and the joiner
// listens on 21 ("Waiting For The Game To Start..."). The host is asked "Bo
// is trying to connect. Accept / Reject"; Accept adds Bo to its list, and
// Launch connects to the joiner's 21 and 22, one per direction, and loads the
// level on both.
//
// Nothing is open between the two before Launch. In the deathmatch the host
// sends about 4700 bytes a second and the joiner about 3200 (two emulators at
// full speed here), standing or moving.
//
// Tier 2 passes only while its checks end before the joiner gives up, so the
// play below is kept short.
// This game sends about a hundred messages a second each way, and the
// script relay of tier 2 hands frames to a page one call at a time: with the
// recompiler the game outruns it, the backlog grows, and 26 to 42 seconds
// after Launch the joiner gives up ("Bo has quit the game. Game cancelled
// due to disconnection."; 3 of 3 by hand, 2026-11-26). With the recompiler
// off (2 of 2, up to 180 s), on the build from before it, and through the
// player's own relay (tier 3; 240 s by hand) the match goes on.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // "Press any key to start" alternates with demo missions, and the main
  // menu (Start, N-Gage Arena, Options, High Scores, Quit) turns into a demo
  // after half a minute alone. 0 leaves a demo for the title and the title
  // for the main menu, and does nothing in the main menu.
  const menu = (wait) => [
    { wait },
    { key: '0', hold: 120, wait: 3000, repeat: 3 },
    { key: 'ok', hold: 120, wait: 2500 }, // Start -> New Game, Load Game
    { key: 'ok', hold: 120, wait: 2500 }, // New Game -> Single Player, Multiplayer
    { key: 'down', hold: 120, wait: 1500 },
    { key: 'ok', hold: 120, wait: 3000 }, // Multiplayer -> Host Game, Join Game, Username (the name in the room)
  ];
  // Half what the joiner sends in the deathmatch; nothing flows before it.
  const deathmatch = flowing(1000);
  return {
    host: [
      ...menu(30000),
      { key: 'ok', hold: 120, wait: 2500 }, // Host Game -> Map: Level 1, Set Limit: Unlimited, Continue, Cancel
      { key: 'down', hold: 120, wait: 1500, repeat: 2 },
      { key: 'ok', hold: 120, wait: 5000, until: hosting }, // Continue -> "Waiting for players", Launch, Cancel
    ],
    // The joiner's game has been running for as long as the host's script
    // took: in a demo, on the title or in the menu.
    join: [
      ...menu(5000),
      { key: 'down', hold: 120, wait: 1500 },
      { key: 'ok', hold: 120, wait: 10000, until: inquired }, // Join Game -> Join, Cancel (chosen), Select Host, and "Ann" after the search
      // Down goes to the host's row, a second Down round to Join.
      { key: 'down', hold: 120, wait: 1500, repeat: 2 },
      { key: 'ok', hold: 120, wait: 6000 }, // Join -> "Waiting For The Game To Start..."
    ],
    joined: event('accept', 'rfcomm', 0),
    // Accept, then Launch (the cursor is on it). Pressed again while nothing
    // is connected: a lost Accept is made good by the next press.
    start: [
      { wait: 3000 },
      { key: 'ok', hold: 120, wait: 4000 }, // Accept -> "Waiting for players" lists Bo
      { key: 'ok', hold: 120, wait: 6000, repeat: 3, until: connected }, // Launch -> "Deathmatch", the level loads on both
    ],
    // Each walks forward, strafes and fires its machine gun. The two start
    // far apart in a large level and were never seen in each other's view;
    // the screenshots show each player's own soldier in the level.
    play: [
      { wait: 8000 }, // "Deathmatch", the level loading
      { key: 'up', hold: 1500, wait: 200 },
      { key: '4', hold: 800, wait: 200 },
      { key: '5', hold: 100, wait: 200, repeat: 3 },
    ],
    playJoiner: [
      { key: 'up', hold: 1500, wait: 200 },
      { key: '6', hold: 800, wait: 200 },
      { key: '5', hold: 100, wait: 300, repeat: 3 },
    ],
    playing: deathmatch,
  };
};
