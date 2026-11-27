// ONE for N-Gage 2.0: Play > Multiplayer > Host a Game (Fight! on the left
// soft key) / Join a Game. A fight of three rounds of sixty seconds on the
// Tatami scenery, both players as "Fighter 1".
//
// The game plays over L2CAP. The host looks for a free port by binding 1, 3,
// 5, ... and gets 5 (1 is the phone's service discovery, 3 RFCOMM), listens
// there and registers a service record; the joiner's search finds the phone,
// asks its service discovery for that port and lists the host by its name
// ("Choose a rival"). Choosing it opens two connections to the port, one per
// direction, and both pages load the fight.
//
// Each player sees their own fighter on the left. Punch and kick start on
// keys the phone does not have ("A" and "B"), so each player gives Punch the
// key 5 in the pause menu first (Controls); the other page says "Fighter 1
// has paused the game" meanwhile. Then each walks up to the other and
// punches: the other's health bar loses a piece on both screens.
export default ({ hosting, connected, inquired, open, gamePort }) => {
  const press = (key, wait, more = {}) => ({ key, hold: 100, wait, ...more });

  // What the host has sent and received on the game's two connections.
  const sent = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.txBytes, 0);
  const received = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.rxBytes, 0);

  // The phone starts, the game loads and its main menu is there half a minute
  // after the game's first frame (more on a slow machine), the cursor on
  // Play. Left alone for some twenty seconds the menu loads a demo fight; a
  // key pressed while that loads is lost, and any key ends the demo and brings
  // the menu back, the cursor on Play again. Only a key that moves the cursor
  // keeps the demo away (the keys that do nothing do not, nor does a visit to
  // the quit dialog), so a page that waits gets Up and Down, one right after
  // the other: nothing while the game still loads, the end of a demo if one
  // runs, and no change on the menu (Up goes round to Quit Game, Down comes
  // back).
  //
  // When one of the two is lost, or the menu appears between them, the cursor
  // is one entry off from then on: on Your Fighter, or on Quit Game, whose OK
  // asks "Go to N-Gage / Quit Game / Back" with the cursor on Back. So the way
  // to Multiplayer, the last of the Play menu's five entries, is nine times
  // Down and not once Up: in that dialog of three entries nine times Down ends
  // on Back again, and the keys after it do not quit the game. Such a run
  // leads nowhere, which the test takes for a lost key and tries once more; a
  // game that has ended it does not try again.
  const awake = (page, wait = 400) => [{ key: 'up', hold: 100, wait: 120, page }, { key: 'down', hold: 100, wait, page }];
  const menu = (page, other) => [
    press('ok', 4000), // Play -> Story, Versus, Survival, Training, Multiplayer
    ...(other ? awake(other) : []),
    press('down', 500, { repeat: 9 }), // Multiplayer
    press('ok', 6000), // -> Host a Game / Join a Game; the game starts its Bluetooth here
    ...(other ? awake(other) : []),
  ].map((step) => ({ page, ...step }));

  // The pause menu (left soft key): Resume Fight, General Settings, Display,
  // Controls, Snapshot, End Fight. Controls: Jump, Crouch, Back, Forward,
  // Punch, Kick. OK on Punch asks for a key.
  const punchOnFive = [
    press('lsk', 3000),
    { ...press('down', 800), repeat: 3 },
    press('ok', 2500),
    { ...press('down', 800), repeat: 4 },
    press('ok', 2000),
    press('5', 2000),
    press('rsk', 2000), // back to the pause menu
    press('rsk', 3000), // and to the fight
  ];
  // Walk up to the other fighter and punch.
  const attack = [{ key: 'right', hold: 1500, wait: 300 }, { ...press('5', 400), repeat: 16 }];

  // By the first round each end has sent about 1.7 kB (the players' names,
  // the options, the start). Nothing is sent while both stand still; a key
  // costs its player some 100 bytes and the other 50 in answer, and a pause
  // is told too. After the host's part the host had sent 3.5 kB and received
  // 3.1, after the joiner's 4.6 and 4.6: these are only reached when both
  // have played.
  const bothFought = (state) => sent(state) > 3800 && received(state) > 3800;

  return {
    host: [
      // Both pages wait for their menus together, a pair of keys each every
      // twelve seconds: ninety-six seconds, of which the game's start and its
      // logos took thirty-five here.
      ...Array.from({ length: 8 }, () => [...awake('host', 5700), ...awake('joiner', 5700)]).flat(),
      ...menu('host', 'joiner'),
      press('ok', 5000), // Host a Game -> the options: scenery, ranked, rounds, time
      ...awake('joiner'),
      // Fight! -> "Waiting for players to join game". On that screen the left
      // soft key is Cancel, so it is only pressed again while nothing listens.
      press('lsk', 8000, { until: hosting }),
      ...awake('joiner'),
      press('lsk', 8000, { until: hosting }),
      ...awake('joiner'),
    ],
    join: [
      ...menu('joiner'),
      press('down', 2000), // Join a Game
      press('ok', 15000, { until: inquired }), // the search, then "Choose a rival": the host by its name
      press('ok', 8000, { repeat: 2, until: connected }),
    ],
    // The host accepted a connection of the game. (Its service discovery
    // accepts one on port 1 during the joiner's search already.)
    joined: (state) => (state.events || []).some((e) => e.op === 'accept' && e.result === 0 && gamePort(e)),
    play: [
      { wait: 30000 }, // "Loading...", then "Round 1"
      ...punchOnFive,
      ...attack,
    ],
    playJoiner: [
      ...punchOnFive,
      ...attack,
    ],
    playing: bothFought,
  };
};
