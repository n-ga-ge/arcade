// Snakes: Start Game > Multiplayer > Host Game / Join Game. A battle in an
// arena for up to four, here for two: each steers a snake, the round ends when
// its time is up and a table of both players' kills follows.
//
// The host listens on an RFCOMM channel and shows its lobby, four slots. The
// joiner searches, lists the host by its name, asks its service discovery for
// the channel, connects, drops the link (KLMDisconnectACL) and listens itself
// ("Connecting to host"). The host's slot then asks "Accept?"; Yes connects
// back on two RFCOMM channels for a fifth of a second and both sides drop the
// link again: nobody stays connected in the lobby. Start Game connects to
// every accepted player for good, sends each the game's setup and shows the
// host "Game Setup" (the arena, the time); Start Game there begins the round.
export default ({ event, hosting, connected, inquired, carried, open, gamePort }) => {
  // The main menu is up 25 s after the first frame with two emulators on a
  // busy machine, and left alone for half a minute it turns into a demo, a
  // snake playing by itself. Left ends the demo and does nothing in the main
  // menu, so a few of them leave the cursor on Start Game whatever the game
  // was showing. (OK would end the demo too, and the presses after it would
  // then choose Send Game.)
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 200, wait: 3000, repeat: 3 },
    { key: 'ok', hold: 200, wait: 3000 }, // Start Game -> Single Player / Multiplayer / Instructions
    { key: 'down', hold: 300, wait: 1500 }, // Multiplayer
    { key: 'ok', hold: 200, wait: 3000 }, // -> Join Game / Host Game / Back
  ];
  // The two channels carry one direction each. Start Game in the lobby sends
  // the setup, about 10 KiB, and the joiner answers with 6 bytes; a change in
  // Game Setup is 1258 bytes more, and nothing is sent while the host only
  // looks at it. In the round the host sends the state of the game all the
  // time (135 bytes a second at full speed, more when things happen) and the
  // joiner only its turns, 10 bytes for a press and 10 for its release.
  // The round has begun when the host has sent 400 bytes more than it had
  // when Start Game was pressed in Game Setup. `mark` is not a test: it notes
  // that count and never holds, so its step is always carried out.
  let before = null;
  const mark = (state) => { before = carried(state); return false; };
  const started = (state) => before !== null && carried(state) > before + 400;
  const fromJoiner = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.rxBytes, 0);
  return {
    host: [
      ...menu(60000),
      { key: 'down', hold: 300, wait: 1500 }, // Host Game
      { key: 'ok', hold: 200, wait: 6000, until: hosting }, // -> the lobby "Waiting for players", cursor on the host's own row
    ],
    // The joiner's game has been running for as long as the host's script
    // took, over a minute, and shows its demo by now, so it needs no long
    // wait here. (Replayed alone on a page just loaded, with /play: wait for
    // the menu first.)
    join: [
      ...menu(5000),
      { key: 'ok', hold: 200, wait: 12000, until: inquired }, // Join Game -> "Select Host", the host's name after a few seconds
      { wait: 4000 },
      { key: 'ok', hold: 200, wait: 2000 }, // onto the list
      { key: 'ok', hold: 200, wait: 8000, until: event('connect', 'rfcomm', 0) }, // the host -> "Connecting to host"
    ],
    joined: event('accept', 'rfcomm', 0),
    // The lobby's cursor goes round slot 2 (once a player is in it), slots 3
    // and 4, Start Game and Cancel. On a loaded machine a press held 200 ms
    // was lost here, and one held 400 ms taken twice in Game Setup: the moves
    // are held 300 ms, and what follows a move is pressed again only while
    // its effect is missing.
    start: [
      { wait: 3000 },
      { key: 'down', hold: 300, wait: 1500 }, // slot 2: the joiner's name, "Accept?"
      { key: 'ok', hold: 200, wait: 4000 }, // "Player Connect: Accept incoming connection?", cursor on Yes
      // Yes: the host calls the joiner back at once. A second press is only
      // for one that was lost (on an accepted player's slot OK is Kick), so
      // the call gets a long time to show.
      { key: 'ok', hold: 200, wait: 10000, repeat: 2, until: event('connect', 'rfcomm', 0) },
      { wait: 4000 }, // "Kick" in the slot; the joiner: "Connection accepted by host"
      { key: 'down', hold: 300, wait: 1500, repeat: 3 }, // slots 3 and 4, Start Game
      { key: 'ok', hold: 200, wait: 8000, repeat: 2, until: connected }, // -> "Game Setup"; the joiner: "Waiting for game start"
      // A Down that was lost left the cursor on an open slot, where OK does
      // nothing: one Down more and OK again, and the same for a second one.
      { key: 'down', hold: 300, wait: 1500, until: connected },
      { key: 'ok', hold: 200, wait: 8000, repeat: 2, until: connected },
      { key: 'down', hold: 300, wait: 1500, until: connected },
      { key: 'ok', hold: 200, wait: 8000, repeat: 2, until: connected },
    ],
    // Game Setup: the arena, the time, Start Game, Cancel. Each Right adds 15
    // seconds to the round's 60 (the joiner's screen shows the same), so that
    // the round outlasts the test's checks. Start Game is pressed again, and
    // after one Down more, while the round has not begun; in a round those
    // presses do nothing.
    play: [
      { wait: 3000 },
      { key: 'down', hold: 300, wait: 1500 }, // the time
      { key: 'right', hold: 200, wait: 1500, repeat: 3 }, // 105 seconds
      { key: 'down', hold: 300, wait: 1500 }, // Start Game
      { wait: 500, until: mark },
      { key: 'ok', hold: 200, wait: 15000, repeat: 2, until: started }, // the countdown, then the round
      { key: 'down', hold: 300, wait: 1500, until: started },
      { key: 'ok', hold: 200, wait: 15000, until: started },
      { key: 'left', hold: 500, wait: 1500 },
      { key: 'right', hold: 500, wait: 1500 },
    ],
    playJoiner: [
      { key: 'right', hold: 500, wait: 1500 },
      { key: 'left', hold: 500, wait: 1500 },
    ],
    // The round runs (the host's stream over the last seconds, all of them in
    // the round, at a rate a machine several times slower still reaches) and
    // a whole turn of the joiner arrived: 6 bytes came from it before the round.
    playing: (state) => !!state.flow && state.flow.sent >= 20 && fromJoiner(state) >= 26,
  };
};
