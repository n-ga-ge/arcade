// Payload: Multiplayer > Play > Host Game / Join Game. A race of hover
// craft, here the default challenge Canyon Chase (a Scan Point Sprint).
//
// The host opens its lobby ("Hosting from Ann", "Waiting for players to join
// Payload game") and only then listens on RFCOMM channel 21. The joiner
// searches ("Searching from Bo"), lists the host, and on 5 asks its service
// discovery for the channel, connects to 21, hangs up and listens on 21
// itself ("Establishing connection..."). The host's lobby lists "Bo < -X- >";
// Right ticks him and "Continue 5" connects back to the joiner's 21 and 22,
// one per direction: the controls screen, then the race in 3D on both.
//
// Nothing is open before Continue. In the race the host sends about 440
// bytes a second and the joiner about 290 (two emulators at full speed
// here), whether keys are pressed or not.
//
// Through the player's relay (tier 3) the joiner's knock often fails (4 of 7
// tries, 2026-11-26): the host's link drop after its answer arrives before
// the joiner drops the link itself, the joiner's drop is refused and the
// game never listens; the host's call back fails (-34), the host stays on
// "Please wait, starting game..." and the joiner on "Establishing
// connection...". It is the emulator's (docs/known-issues.md), as in
// mile-high-pinball.mjs.
//
// Leaving the race by its pause menu's Exit To Menu stops the game of the
// player who does it (an access violation, as the catalogue entry says),
// so the test, which ends the joiner's page instead, does not go there.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // The logos, then "Log In" over the title, which turns into a comic and
  // back when left alone. 5 ends the comic for the title, the title for
  // Profile (New Profile, Exit), New Profile for the keyboard of the
  // profile's name, and there adds a letter: five of them end with a name
  // of a few letters whatever the game was showing. Up goes to DONE, 5, and
  // 5 on "Are you sure? Yes" opens the main menu (Story, Challenges,
  // Multiplayer, N-Gage Arena, Options, Exit). Multiplayer shows "Please
  // wait" for a few seconds and takes no key then; after it Play is chosen.
  const menu = (wait) => [
    { wait },
    { key: '5', hold: 120, wait: 3000, repeat: 5 },
    { key: 'up', hold: 120, wait: 2000 }, // DONE
    { key: '5', hold: 120, wait: 3000 }, // -> "Are you sure? Yes"
    { key: '5', hold: 120, wait: 4000 }, // -> the main menu
    { key: 'down', hold: 120, wait: 1500, repeat: 2 },
    { key: '5', hold: 120, wait: 8000 }, // Multiplayer -> "Please wait", then "Bluetooth On", Player Name (the name in the room), Play, Create
    { key: '5', hold: 120, wait: 3000 }, // Play -> Host Game, Join Game
  ];
  // Less than half what the joiner sends in the race; nothing before it.
  const race = flowing(120);
  return {
    host: [
      ...menu(30000),
      { key: '5', hold: 120, wait: 3000 }, // Host Game -> My, Default, Nokia, All Challenges
      { key: 'down', hold: 120, wait: 1500 },
      { key: '5', hold: 120, wait: 3000 }, // Default Challenges -> Canyon Chase, Desert Dash, ...
      { key: '5', hold: 120, wait: 3000 }, // Canyon Chase -> View Best Times, Challenge Info, Play (chosen)
      { key: '5', hold: 120, wait: 5000, until: hosting }, // Play -> Host Lobby
    ],
    // The joiner's game has been running for as long as the host's script
    // took: on the title or in the comic.
    join: [
      ...menu(5000),
      { key: 'down', hold: 120, wait: 1500 },
      { key: '5', hold: 120, wait: 12000, until: inquired }, // Join Game -> Player Lobby, "Searching from Bo", then "Ann"
      { key: '5', hold: 120, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // Ann -> "Establishing connection..."
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 3000 },
      { key: 'right', hold: 120, wait: 2000 }, // "Bo < -X- >" -> a tick, "Continue 5"
      { key: '5', hold: 120, wait: 6000, repeat: 2, until: connected }, // the controls screen, "Waiting for the game to start", the race
    ],
    // The host turns its craft a little; the joiner drives off ahead, and on
    // the host's screen its craft goes away under a target marker.
    play: [
      { wait: 12000, until: race },
      { key: 'left', hold: 600, wait: 500 },
    ],
    playJoiner: [
      { key: 'up', hold: 1500, wait: 300, repeat: 2 },
      { wait: 1500 },
    ],
    playing: race,
  };
};
