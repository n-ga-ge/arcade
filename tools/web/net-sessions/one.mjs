// ONE (the original N-Gage's): Play > Multiplayer > Send Challenge, and
// Incoming Challenge on the other phone. A rated fight of one round of sixty
// seconds in the dock arena.
//
// A player needs a fighter first, so both pages make one: the left soft key
// through the language choice and the creation screens, a letter for its name
// (2 gives A, 3 gives D), the left soft key to save. From its main menu on a
// game listens, and one in the Multiplayer menu can be challenged: that page
// is the host here. The other page sends the challenge: its settings, the
// arena, then a search that asks the host's game for its fighter and lists it
// ("A, Coward, 0 ELO") above Refresh List; choosing it makes the host connect
// back on two RFCOMM channels, one per direction, and the fighters cross
// (about 10 kB each way). The host's menu then has Incoming Challenge for
// sixty seconds, and Accept starts the fight on both.
export default ({ hosting, connected, inquired, open, gamePort }) => {
  const press = (key, wait, more = {}) => ({ key, hold: 120, wait, ...more });
  const both = (key, wait, joinerKey = key) => [{ ...press(key, 300), page: 'host' }, { ...press(joinerKey, wait), page: 'joiner' }];

  // What the host has sent and received on the game's connections.
  const sent = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.txBytes, 0);
  const received = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.rxBytes, 0);

  // Play (Single-player, Multiplayer, Back), then Multiplayer (Send Challenge, Back).
  const multiplayer = [press('ok', 3500), press('down', 1500), press('ok', 4000)];

  return {
    host: [
      { wait: 14000 },
      // The logos, the language, the creation screens and Save Fighter, where
      // the name is typed (2 gives A, 3 gives D); then the main menu, the
      // cursor on Play: the keys of the entry's test script in the catalogue,
      // on both pages in turn.
      ...Array.from({ length: 12 }, () => both('lsk', 3700)).flat(),
      ...both('2', 2500, '3'),
      ...both('lsk', 6000),
      ...multiplayer,
      { wait: 4000, repeat: 3, until: hosting },
    ],
    join: [
      ...multiplayer,
      press('ok', 4000), // Send Challenge -> Rated, Rounds, Time, Continue, Back
      press('down', 1200, { repeat: 3 }), // Continue
      press('ok', 4000), // -> Select Location
      press('lsk', 10000, { until: inquired }), // Select -> Select Opponent: "? Ann", "Stop searching..."
      { wait: 5000 }, // the host's fighter is listed, the cursor on Refresh List under it
      press('up', 1500),
      // Select -> "Waiting", with Cancel on the same key: pressed once more
      // only while the host has not connected.
      press('lsk', 8000, { repeat: 2, until: connected }),
    ],
    joined: (state) => (state.events || []).some((e) => e.op === 'accept' && e.result === 0 && gamePort(e)),
    // The host's menu has Incoming Challenge now, under Send Challenge: open
    // it (the challenger's fighter, the match, Accept, Decline) and accept.
    start: [
      { wait: 3000 },
      press('down', 1500),
      press('ok', 4000),
      press('ok', 6000),
    ],
    // Each walks up to the other, punches (5) and kicks (7).
    play: [
      { wait: 20000 }, // the versus screen, the arena, "READY?"
      { key: 'right', hold: 1500, wait: 300 },
      press('5', 500, { repeat: 14 }),
      press('7', 500, { repeat: 9 }),
    ],
    playJoiner: [
      { key: 'right', hold: 1000, wait: 300 },
      press('5', 500, { repeat: 14 }),
      press('7', 500, { repeat: 9 }),
    ],
    // The fighters are 10.4 kB each way before the fight. Nothing is sent
    // while both stand still; a key is about 65 bytes from its player and 40
    // in answer (with seventeen keys each the host had sent and received
    // 12.1 kB in the end). With twenty-four keys each, the host's alone leave
    // it near 11.9 kB sent and 11.3 received, and both players' near 12.9
    // each way: 12.4 is passed only when both have played.
    playing: (state) => connected(state) && sent(state) > 12400 && received(state) > 12400,
  };
};
