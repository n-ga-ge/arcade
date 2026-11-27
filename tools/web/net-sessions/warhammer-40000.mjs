// Warhammer 40,000: Glory in Death: Multiplayer > Local Game via Bluetooth >
// Host a Game / Search for Local Game. A 100-point Cleanse Mission on the
// small Arctic map, Space Marines (the host) against Orks (the joiner).
//
// The joiner's search lists the host; choosing it asks the host's service
// discovery for the channel, connects and hangs up, and the joiner then
// listens itself. The host's screen lists the joiner ("Choose a player to
// join"); choosing it connects back on two RFCOMM channels, one per
// direction. The host then sets up both sides, the joiner chooses its army,
// both read the briefing, and the battle loads.
//
// A battle is played in turns, and the player who waits watches the other's
// moves. The play script deploys both armies; the phases after that (key 2
// opens the in-game menu with End Phase) were played by hand.
export default ({ event, hosting, connected, inquired, open, gamePort }) => {
  const press = (key, wait, more = {}) => ({ key, hold: 80, wait, ...more });
  const times = (key, repeat, wait) => ({ key, hold: 80, wait, repeat });

  // What the host has sent and received on the game's two connections. The
  // game sends five bytes every twenty seconds while nothing happens.
  const sent = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.txBytes, 0);
  const received = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.rxBytes, 0);

  // The logos take about 50 seconds, then the title waits for key 5. A title
  // or a main menu left alone for a quarter of a minute loads a demo battle,
  // and a key pressed while that loads is lost. Left does nothing on the title
  // and in the menus and keeps the demo away, so both pages get one every
  // four seconds until the title must be there, and the page that waits while
  // the other goes through its menus gets one after each of the other's
  // steps. The Bluetooth menus are left alone by the demo. All of this is
  // paced by the clock while the logos are paced by frames: on a machine so
  // loaded that the game runs at half speed the title comes too late.
  const on = (page, steps) => steps.map((step) => ({ ...step, page }));
  const awake = (page) => ({ ...press('left', 250), page });
  const menu = (page, other) => [
    press('5', 3500), // the title -> the main menu, the cursor on Skirmish
    ...(other ? [awake(other)] : []),
    times('down', 3, 1200), // Multiplayer
    ...(other ? [awake(other)] : []),
    press('5', 3000), // -> Local Game via Bluetooth / Hot Seat
    ...(other ? [awake(other)] : []),
    press('5', 3000), // -> Host a Game / Search for Local Game
    ...(other ? [awake(other)] : []),
  ].map((step) => ({ page, ...step }));

  // A battle begins with deployment, one player after the other; which one
  // is first differs from battle to battle. A unit shows its card: 5 opens
  // the grid, the pad moves the unit, 5 places it where the squares are free,
  // and a vehicle then asks which way it faces (5 again). The grid swallows a
  // move while the view scrolls, so the squares are not counted here: the
  // cursor goes round the square it starts on, first the eight squares next
  // to it, then the sixteen around those, and back, with a 5 after every
  // step. Each 5 opens a grid, places a unit, confirms a facing or does
  // nothing, and a move on a card only shows another unit or reaches its
  // Done. A player whose turn it is not is told to wait, and its keys do
  // nothing. Each page goes on with the tour where its last walk stopped, so
  // the cursor stays within a few squares of the start; a spiral that only
  // grew walked out of the deployment zone and placed nothing more.
  const TOUR = [['left', 1], ['up', 1], ['right', 2], ['down', 2], ['left', 3], ['down', 1], ['right', 4],
    ['up', 4], ['left', 4], ['down', 3], ['right', 2], ['up', 1]].flatMap(([key, count]) => Array(count).fill(key));
  const toured = { host: 0, joiner: 0 };
  const walk = (page, steps, more = {}) => Array.from({ length: steps }, () => [
    { ...press(TOUR[toured[page]++ % TOUR.length], 220, more), page }, { ...press('5', 800, more), page }]).flat();
  // What the counters say. By the briefing the host has sent some 710 bytes
  // and received 465. A unit placed is another 28 for its owner (the host's
  // first five and its Done make 160, the joiner's six 180), and waiting adds
  // 15 a minute each way, so the difference of the two only moves when a
  // player acts.
  const hostWaits = (state) => sent(state) - received(state) < 262; // 247 before anyone acts
  // Both have placed units: three or four each in a run of a few minutes,
  // and one each at the least, had the two waited six minutes besides.
  const bothDeployed = (state) => sent(state) > 830 && received(state) > 585;

  return {
    host: [
      // The joiner's page starts with the host's, or after it when it comes
      // by an invite link, and Firefox takes longer to start: the logos are
      // counted from the moment its game is there (it names the phone then).
      { wait: 3000, repeat: 60, page: 'joiner', until: event('set-name', 'link', 0) },
      ...Array.from({ length: 21 }, () => [press('left', 1900), { ...press('left', 1900), page: 'joiner' }]).flat(),
      ...menu('host', 'joiner'),
      press('5', 2500), // Host a Game -> the force limit and the scenario
      awake('joiner'),
      press('up', 1200), // Done, the last entry
      press('5', 2500), // -> the map
      awake('joiner'),
      press('up', 1200),
      press('5', 4000, { until: hosting }), // "Waiting for players to join"
      awake('joiner'),
    ],
    join: [
      // The joiner's menus come last, so that its logos have had the longest time.
      ...menu('joiner'),
      press('down', 1200), // Search for Local Game
      press('5', 8000, { until: inquired }), // "Choose a host to join", the host in the list
      press('5', 6000, { repeat: 2, until: event('connect', 'rfcomm', 0) }),
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 2000 },
      press('5', 4500, { repeat: 2, until: connected }), // "Choose a player to join": the joiner
      press('up', 1200), // Side A: Done
      press('5', 4000),
      press('up', 1200), // Side B, the joiner's: Done
      press('5', 5000),
      // The joiner: Choose Your Army, the first one, Done.
      ...on('joiner', [press('5', 2500), press('5', 2500), press('up', 1200), press('5', 5500)]),
      // The briefing, on both.
      press('5', 2500),
      ...on('joiner', [press('5', 2500)]),
    ],
    play: [
      { wait: 20000 }, // "Now Loading..."
      // The host, if it is first: a few steps to see, then the rest of its
      // army (a commander, a dreadnought, a squad, two tanks, then Done).
      ...walk('host', 8),
      ...walk('host', 24, { until: hostWaits }),
      // The joiner: a warboss, three mobs, two vehicles. All of them when it
      // is first; else until both have placed enough.
      ...walk('joiner', 34, { until: bothDeployed }),
      // The host, if the joiner was first. Then each once more, for a
      // player that needed more steps than it was given.
      ...walk('host', 30, { until: bothDeployed }),
      ...walk('joiner', 12, { until: bothDeployed }),
      ...walk('host', 30, { until: bothDeployed }),
      ...walk('joiner', 30, { until: bothDeployed }),
      ...walk('host', 30, { until: bothDeployed }),
      ...walk('joiner', 30, { until: bothDeployed }),
    ],
    playing: bothDeployed,
  };
};
