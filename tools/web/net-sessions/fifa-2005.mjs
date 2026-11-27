// FIFA Football 2005: Multiplayer > Host / Join. A friendly for two, Arsenal
// (the host) against Aston Villa.
//
// The host renames the phone (three bytes of the game's UID in front of its
// name) and listens on RFCOMM channel 21 ("Waiting for clients"). The joiner
// searches, lists the host, asks its service discovery for the channel,
// connects, hangs up and listens itself; the host is asked "Bo wants to join.
// Accept?", and its Connect button connects back on two RFCOMM channels, one
// per direction. Sides and teams are chosen on screens both see.
//
// From "Choose A Side" on the two games run in step, as in FIFA 2004: for
// every step the host sends 36 bytes and the joiner 20, and neither makes a
// step before the other's message for it has come. The lobby and the match
// are stepped alike, and the match's clock (on the screen here) is counted in
// those steps, so the traffic says that the game runs and how fast, and
// cannot tell the lobby from the match: the screenshots do. A joiner that
// waits too long for the host says "Waiting for connection", and when the
// host stays away "Connection Lost": it hangs up, and nothing flows any more.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // Five logos pass by themselves, six seconds each. On a first start the
  // favourite-team chooser follows, and a game left alone there for a quarter
  // of a minute starts a demo match, after which the chooser never comes. The
  // joiner's game has been running for as long as the host's script took, so
  // it may be on any of them, or back on the main menu. One sequence ends on
  // the main menu's first entry from all:
  // - 7 does nothing on the logos, the chooser and the main menu, and leaves
  //   the demo for the main menu: the key to wait with.
  // - 9 asks "Do Not Set a Favourite?" on the chooser (a second 9 does
  //   nothing) with Cancel selected; down goes round to Ok, 5 takes it. In the
  //   main menu 9 does nothing, and down and 5 open Challenges.
  // - 7 comes back from Challenges with the cursor on Friendly, and does
  //   nothing if the main menu was already there.
  // Multiplayer is four down. A press of 150 ms was lost here now and then
  // with two emulators on a busy machine, one of 300 ms never, and the menus
  // do not take it for two.
  const menu = [
    { wait: 5000 },
    { key: '7', hold: 300, wait: 3000, repeat: 20 },
    { key: '9', hold: 300, wait: 2500, repeat: 2 },
    { key: 'down', hold: 300, wait: 1500 },
    { key: '5', hold: 300, wait: 6000 },
    { key: '7', hold: 300, wait: 3000, repeat: 3 },
    { key: 'down', hold: 300, wait: 1300, repeat: 4 },
    { key: '5', hold: 200, wait: 3000 }, // -> Host / Join
  ];
  return {
    host: [...menu, { key: '5', hold: 200, wait: 4000, repeat: 2, until: hosting }], // Host: "Waiting for clients"
    join: [
      ...menu,
      { key: 'down', hold: 300, wait: 1500 }, // Join
      { key: '5', hold: 200, wait: 12000, repeat: 2, until: inquired }, // "Search Complete", the host listed
      { key: '5', hold: 200, wait: 6000, repeat: 3, until: event('connect', 'rfcomm', 0) }, // "Connecting to Ann"
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 3000 },
      { key: '5', hold: 150, wait: 4000 }, // "Bo wants to join. Accept?" Ok
      { key: '5', hold: 150, wait: 6000, repeat: 2, until: connected }, // Connect
    ],
    // Each screen waits for both, so the two take turns. Then the match: the
    // side that has the kick-off is drawn by the game, so both press 7 (pass),
    // and each runs with its marked footballer for a few seconds, the host to
    // the left and the joiner to the right and back. Only left and right:
    // should the game have opened its pause menu because one emulator fell
    // behind, they do nothing there.
    play: [
      { wait: 3000 },
      { key: 'up', hold: 300, wait: 1500 }, // Choose A Side: home
      { key: '5', hold: 150, wait: 2000 }, // READY
      { key: 'down', hold: 300, wait: 1500, page: 'joiner' }, // away
      { key: '5', hold: 150, wait: 4000, page: 'joiner' },
      { key: '5', hold: 150, wait: 4000 }, // Choose Your Team: Arsenal
      { key: 'right', hold: 300, wait: 1500, page: 'joiner' }, // Aston Villa
      { key: '5', hold: 150, wait: 5000, page: 'joiner' },
      { key: '5', hold: 150, wait: 4000 }, // Today's Friendly: Start Match
      { key: '5', hold: 150, wait: 3000, repeat: 2 }, // two pages of Game Controls
      { wait: 14000 }, // the match loads
      { key: '7', hold: 300, wait: 1500 },
      { key: '7', hold: 300, wait: 1500, page: 'joiner' },
      { key: 'left', hold: 2500, wait: 500 },
    ],
    playJoiner: [{ key: 'right', hold: 2500, wait: 500 }, { key: 'left', hold: 1500, wait: 4000 }],
    // Asked with no key held: at least two steps a second still cross in each
    // direction (38 bytes a step from the host and 22 from the joiner, with
    // the length in front), which is the match's clock running on both. Two
    // emulators at full speed make about twenty. It holds in the lobby too,
    // where the steps are the same: that the two are in a match is what
    // tier2-a.png and tier2-b.png show (the clock is on the screen), and a
    // lost key press above leaves them on a lobby screen with this still
    // true. What it does catch is a joiner that lost the host: it hangs up.
    playing: flowing(44),
  };
};
