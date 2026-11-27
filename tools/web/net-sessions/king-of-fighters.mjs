// The King of Fighters Extreme: Start > Battle > Host / Client. A fight of
// two teams of three, one player each.
//
// The host listens on RFCOMM channel 21 ("Waiting for players to join
// game"). The joiner searches, asks the host's service discovery for the
// channel, lists the host in "Host selection", and on OK connects to channel
// 21, hangs up and listens on 21 and 22 itself ("Connecting"). The host then
// has the joiner in "Client selection"; OK on it connects back to both
// channels, one per direction, and both show Player Selection.
//
// From Player Selection on, both games send all the time. In Player and
// Order Selection the host sends about 1650 bytes a second and the joiner
// about 200; in the fight the host about 3500 and the joiner about 1400 (two
// emulators at full speed here). The joiner's rate is the one that tells the
// fight from the screens before it.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // After the logos the title ("Press key 5") alternates with a demo fight.
  // OK leaves the demo for the title, and the title for the main menu (Start,
  // Records, Options, Quit), where it would open Start. The right soft key
  // leaves the demo for the title, does nothing on the title, and in the
  // main menu asks "Really quit the game?" with No chosen, which OK takes
  // back to the main menu. So right soft key and OK, twice, end on Start
  // from every one of them. The menu turns into the demo again after half a
  // minute alone.
  const menu = (wait) => [
    { wait },
    { key: 'rsk', hold: 120, wait: 3000 },
    { key: 'ok', hold: 120, wait: 4000 },
    { key: 'rsk', hold: 120, wait: 3000 },
    { key: 'ok', hold: 120, wait: 4000 },
    { key: 'ok', hold: 120, wait: 3000 }, // Start -> Story, Battle, Practice, Time Attack, Survival, Exit
    { key: 'down', hold: 120, wait: 2000 },
    { key: 'ok', hold: 120, wait: 3000 }, // Battle -> Host, Client, Exit
  ];
  // In the fight; half the rate the joiner reaches there, more than twice
  // what it sends in the selection screens.
  const fight = flowing(500);
  return {
    host: [
      ...menu(40000),
      { key: 'ok', hold: 120, wait: 5000, until: hosting }, // Host -> "< Ann > Waiting for players to join game."
    ],
    // The joiner's game has been running for as long as the host's script
    // took, on the menu, the title or the demo.
    join: [
      ...menu(5000),
      { key: 'down', hold: 120, wait: 2000 },
      { key: 'ok', hold: 120, wait: 10000, until: inquired }, // Client -> "< Bo > Host selection", the host after a search
      { wait: 4000 },
      { key: 'ok', hold: 120, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // the host -> "Connecting"
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 3000 },
      { key: 'ok', hold: 120, wait: 6000, repeat: 2, until: connected }, // the joiner in "Client selection" -> Player Selection
    ],
    // Player Selection: each picks three fighters with OK, the host first,
    // on one screen both see; Order Selection the same. "Round 1", and the
    // fight. A press lost on a loaded machine leaves one player a pick
    // short: the OKs after the twelve go to both in turn while the fight
    // has not begun (in the fight they are punches). The test reads each
    // page's traffic every two seconds, so `fight` is that of the last
    // seconds at every step; the two steps that only read wait for it.
    play: [
      { wait: 3000 },
      { key: 'ok', hold: 120, wait: 2000, repeat: 3 },
      { page: 'joiner', key: 'ok', hold: 120, wait: 2000, repeat: 3 },
      { key: 'ok', hold: 120, wait: 2000, repeat: 3 }, // Order Selection
      { page: 'joiner', key: 'ok', hold: 120, wait: 8000, repeat: 3 },
      { wait: 2000, until: fight },
      { page: 'joiner', wait: 2000, until: fight },
      ...[1, 2].flatMap(() => [
        { key: 'ok', hold: 120, wait: 2000, until: fight },
        { page: 'joiner', key: 'ok', hold: 120, wait: 2000, until: fight },
      ]),
      // "Round 1" and "Ready, Go!" take keys from nobody; then the host's
      // fighter (left) walks up to the joiner's.
      { wait: 8000 },
      { key: 'right', hold: 1200, wait: 300 },
    ],
    // The joiner's fighter punches: the host's health bar loses a piece on
    // both screens.
    playJoiner: [{ key: '5', hold: 100, wait: 300, repeat: 4 }, { wait: 2000 }],
    playing: fight,
  };
};
