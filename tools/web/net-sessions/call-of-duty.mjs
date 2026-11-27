// Call of Duty: Multiplayer > Join Game / Host Game. A deathmatch on the
// first map.
//
// The host renames the phone to the game's UID followed by its old name and a
// joiner lists only devices named so: without the host's own name on the link
// the search ends with "No Host found". The joiner then asks the host's
// service discovery for the channel, connects and hangs up, as in Rayman 3;
// the host's list shows it, "Connect" connects back on two RFCOMM channels and
// "Start Game" begins.
export default ({ event, hosting, open, gamePort, connected, inquired, carried }) => {
  // Left ends the logos, the intro and the slideshow an idle main menu turns
  // into, and does nothing in the main menu itself, so a few of them leave the
  // cursor on the first entry whatever the game was showing. (Back would ask
  // whether to quit.) The presses are short: under load this game's menus take
  // a press held a quarter of a second for two.
  const menu = [
    { wait: 25000 },
    { key: 'left', hold: 120, wait: 4000, repeat: 4 },
    { key: 'down', hold: 120, wait: 1500, repeat: 2 }, // Multiplayer
    { key: 'ok', hold: 120, wait: 3500 }, // -> Join Game / Host Game
  ];
  // Both players choose a weapon and a side before the match; the cursor
  // starts on the weapon, and Ready is two down.
  const ready = [{ wait: 4000 }, { key: 'down', hold: 120, wait: 1500, repeat: 2 }, { key: 'ok', hold: 120, wait: 3000 }];
  return {
    host: [
      ...menu,
      { key: 'down', hold: 120, wait: 1500 }, // Host Game
      { key: 'ok', hold: 120, wait: 3000 }, // -> the map and the rules, cursor on the map
      { key: 'up', hold: 120, wait: 1500 }, // Host, the last entry
      { key: 'ok', hold: 120, wait: 5000, until: hosting },
    ],
    join: [
      ...menu,
      { key: 'ok', hold: 120, wait: 6000, until: inquired }, // Join Game: "Host(s) found"
      { wait: 3000 },
      { key: 'ok', hold: 120, wait: 6000, repeat: 3, until: event('connect', 'rfcomm', 0) }, // the host in the list
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 3000 },
      { key: 'ok', hold: 120, wait: 6000, repeat: 3, until: connected }, // Connect
      { wait: 2000 },
      { key: 'ok', hold: 120, wait: 8000, repeat: 2, until: (state) => open(state).some((conn) => gamePort(conn) && conn.txBytes > 0) }, // Start Game
    ],
    play: ready,
    playJoiner: [...ready, { wait: 15000 }],
    // The lobby exchanges under a hundred bytes; a running match a few
    // hundred a second.
    playing: (state) => carried(state) > 2000,
  };
};
