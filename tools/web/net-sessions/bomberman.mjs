// Bomberman: the title's VS game > Host / Client. A match for two in one
// arena: the host's white bomber top left, the client's black one bottom
// right, three won rounds of two minutes each.
//
// The host listens on RFCOMM channel 21 ("Please wait.", its own name over
// an empty list). The client searches, lists the host by its name, asks its
// service discovery for the channel, connects, hangs up and listens itself
// ("Connecting"); the host's list then has the client's name, and 5 on it
// connects back on two RFCOMM channels, one per direction. Both show "Game
// settings" (rounds, time, rules) and the host's Start begins the round.
export default ({ event, hosting, connected, inquired, carried, flowing }) => {
  // The title chooses with Left and Right from 1P game, VS game, High Score,
  // Options, Sound and EXIT, and goes round. Left alone it turns into a
  // demo; Up ends it and the title shows 1P game again, as after the logos.
  // Up does nothing on the title, so a few of them leave it on 1P game
  // whatever the game was showing, and one Right is VS game. One Right in
  // about twenty counted twice on a loaded machine, which leaves the title on
  // High Score: the test then has a miss and tries again.
  const title = [
    { key: 'up', hold: 100, wait: 2500, repeat: 4 },
    { key: 'right', hold: 100, wait: 2000 }, // VS game
    { key: '5', hold: 100, wait: 3000 }, // -> Host / Client
  ];
  // In a round, and between two, each side sends about 900 bytes a second
  // (two emulators at full speed); in Game settings the two exchanged 72
  // bytes in all, and nothing flows. A round has begun once 1000 bytes went
  // either way, which needs no earlier read (as a rate does) and so can be
  // asked right after a press.
  const inRound = (state) => carried(state) > 1000;
  return {
    host: [
      { wait: 20000 },
      ...title,
      { key: '5', hold: 100, wait: 4000, repeat: 2, until: hosting }, // Host -> "Please wait."
    ],
    // The client's game has been on its title or in its demo for as long as
    // the host's script took. (Replayed alone on a page just loaded, with
    // /play: wait for the title first.)
    join: [
      { wait: 3000 },
      ...title,
      { key: 'down', hold: 100, wait: 1500 }, // Client
      { key: '5', hold: 100, wait: 10000, until: inquired }, // -> the host's name in the list, selected
      { wait: 3000 },
      { key: '5', hold: 100, wait: 8000, repeat: 2, until: event('listen', 'rfcomm', 0) }, // "Connecting"
    ],
    joined: event('accept', 'rfcomm', 0),
    // 5 on the client's name connects back; Game settings: three rows with
    // the cursor on the first, then Start.
    start: [
      { wait: 3000 },
      { key: '5', hold: 100, wait: 5000, repeat: 2, until: connected },
      { key: 'down', hold: 100, wait: 1200, repeat: 3 }, // Start
      { key: '5', hold: 100, wait: 6000 },
      // A Down that was lost left the cursor on the rules: one more and Start
      // again, only while no round runs.
      { key: 'down', hold: 100, wait: 1500, until: inRound },
      { key: '5', hold: 100, wait: 6000, until: inRound },
    ],
    // The round: the host walks a tile to the right and lays a bomb, the
    // client walks left and up. The bomb goes off on both screens at once and
    // blows the host's bomber up; the client wins the round, and the next one
    // begins by itself a few seconds later.
    play: [
      { wait: 3000 },
      { key: 'right', hold: 300, wait: 200 },
      { key: '5', hold: 100, wait: 300 },
    ],
    playJoiner: [
      { key: 'left', hold: 300, wait: 300 },
      { key: 'up', hold: 300, wait: 300 },
    ],
    // A machine at a third of the speed still reaches this rate.
    playing: flowing(250),
  };
};
