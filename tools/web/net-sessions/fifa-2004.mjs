// FIFA Football 2004: Multiplayer Mode > Host / Join. A friendly for two,
// Arsenal (the host) against Aston Villa.
//
// The host listens on RFCOMM channel 21 ("Waiting ..."). The joiner
// searches, lists the host, asks its service discovery for the channel,
// connects, hangs up and listens itself; the host then lists the joiner, and
// selecting it connects back on two RFCOMM channels, one per direction. Sides,
// teams, kits and the line-up are chosen on screens both see.
//
// From "Choose A Side" on the two games run in step: each sends one message of
// 20 bytes for every step, with its keys in it, and makes a step only when the
// other's message for it has come. The lobby and the match are stepped alike,
// and the match's clock is counted in those steps (three ticks of the
// simulation each), so the traffic says that the game runs and how fast, and
// cannot tell the lobby from the match: the screenshots do. A game that waits
// longer than about a third of a second for the other's message says "Waiting
// for connection" and then opens the pause menu on both.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // The language flags take OK and nothing else; 7 ends the EA Sports logo,
  // the licence text and the title, and does nothing in the main menu. So OK
  // twice (a second one lands on the logo and only ends it) and then 7 leave
  // the cursor on Friendly, the first entry, whatever was showing.
  const menu = [
    { wait: 8000 },
    { key: 'ok', hold: 300, wait: 2500, repeat: 2 },
    { key: '7', hold: 300, wait: 3000, repeat: 4 },
    { key: 'down', hold: 300, wait: 1500 }, // Multiplayer Mode
    { key: 'ok', hold: 300, wait: 3000 }, // -> Host / Join
  ];
  return {
    host: [...menu, { key: 'ok', hold: 300, wait: 4000, until: hosting }], // Host: "Waiting ..."
    join: [
      ...menu,
      { key: 'down', hold: 300, wait: 1500 }, // Join
      { key: 'ok', hold: 300, wait: 12000, until: inquired }, // "Search Complete", the host in a list
      { key: '5', hold: 300, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // Select: "Connecting ..."
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 3000 },
      { key: '5', hold: 300, wait: 6000, repeat: 2, until: connected }, // the joiner in the host's list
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
      { key: 'down', hold: 300, wait: 1500, page: 'joiner' }, // away
      { key: '5', hold: 300, wait: 2000 },
      { key: '5', hold: 300, wait: 4000, page: 'joiner' },
      { key: '5', hold: 300, wait: 4000 }, // Choose Your Team: Arsenal
      { key: 'right', hold: 300, wait: 1500, page: 'joiner' }, // Aston Villa
      { key: '5', hold: 300, wait: 5000, page: 'joiner' },
      { key: '5', hold: 300, wait: 2500 }, // Select Kit
      { key: '5', hold: 300, wait: 4000, page: 'joiner' },
      { key: '5', hold: 300, wait: 2500 }, // the line-up
      { key: '5', hold: 300, wait: 5000, page: 'joiner' },
      { key: '5', hold: 300, wait: 2500 }, // Today's Friendly
      { key: '5', hold: 300, wait: 16000, page: 'joiner' }, // the teams walk out
      { key: '7', hold: 300, wait: 1500 },
      { key: '7', hold: 300, wait: 1500, page: 'joiner' },
      { key: 'left', hold: 2500, wait: 500 },
    ],
    playJoiner: [{ key: 'right', hold: 2500, wait: 500 }, { key: 'left', hold: 1500, wait: 4000 }],
    // Asked with no key held: at least two steps a second still cross in each
    // direction (22 bytes a step with the length in front), which is the
    // match's clock running on both. Two emulators at full speed make about
    // twenty. It holds in the lobby too, where the steps are the same: that
    // the two are in a match is what tier2-a.png and tier2-b.png show, and a
    // lost key press above leaves them on a lobby screen with this still true.
    playing: flowing(44),
  };
};
