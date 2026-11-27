// Flo Boarding: Nokia Game > Flo Boarding > Bluetooth Duel > Create a new
// race / Join an existing race. A snowboard race for two on Village
// Virtuoso: both riders are on both screens, the host's in red and the
// joiner's in green, with the places (1st, 2nd) changing on both.
//
// The host listens on RFCOMM channel 15 ("Race started. Waiting for someone
// to join..."). The joiner searches, lists the host by its name and connects
// straight to channel 15 (no service discovery): one connection for the
// whole race. Both then pick a board and press Start.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // Nokia Game opens with a picture, which the right soft key leaves, and two
  // questions (register? log in?) that it answers No; on its menu that key
  // asks "Are you sure you want to exit?", so it is pressed exactly three
  // times, a screen apart. The menu
  // (Flo, Chat, Flo Boarding, Ranking) opens on Flo; Flo Boarding loads for
  // about 25 seconds (longer with two emulators), and its title waits for
  // any key. Its main menu goes round and opens on Flo Boarding Cup: Up
  // twice is Bluetooth Duel. The game shows no demo, so the joiner's page is
  // where it was left.
  const menu = (wait) => [
    { wait },
    { key: 'rsk', hold: 100, wait: 6000, repeat: 3 },
    { key: 'down', hold: 100, wait: 1500, repeat: 2 }, // Flo Boarding
    { key: 'ok', hold: 100, wait: 40000 }, // the loading, the title
    { key: 'ok', hold: 100, wait: 4000 }, // -> Main menu
    { key: 'up', hold: 100, wait: 1500, repeat: 2 }, // Bluetooth Duel
    { key: 'ok', hold: 100, wait: 3000 }, // -> Create a new race / Join an existing race
  ];
  return {
    host: [
      ...menu(30000),
      { key: 'ok', hold: 100, wait: 3000 }, // Create -> Select level: Village Virtuoso
      { key: 'ok', hold: 100, wait: 3000 }, // -> Select board
      { key: 'ok', hold: 100, wait: 4000, repeat: 2, until: hosting }, // "Waiting for someone to join..."
    ],
    // The joiner's page is still on Nokia Game's first screen: it gets the
    // same wait for its start.
    join: [
      ...menu(5000),
      { key: 'down', hold: 100, wait: 1500 }, // Join an existing race
      { key: 'ok', hold: 100, wait: 8000, until: inquired }, // "Searching for devices", the host's name
      { key: 'lsk', hold: 100, wait: 5000, repeat: 2, until: connected }, // Connect -> "Entering race: Village Virtuoso"
      { key: 'lsk', hold: 100, wait: 4000 }, // Ok -> Select board
      { key: 'lsk', hold: 100, wait: 4000 }, // the board -> "Press start to play."
    ],
    joined: event('accept', 'rfcomm', 0),
    // Start on each ("Waiting..." on both until the second), then the race.
    // Each holds Up to speed up, the joiner after the host.
    play: [
      { key: 'lsk', hold: 100, wait: 2500 },
      { key: 'lsk', hold: 100, wait: 8000, page: 'joiner' },
      { key: 'up', hold: 3000, wait: 300 },
    ],
    playJoiner: [{ key: 'up', hold: 3000, wait: 300 }],
    // In the race each side sends about 500 bytes a second; until Start the
    // two have exchanged 45 bytes in all. In a race one of them paused, the
    // one that paused sends about 7 a second and the other goes on with 500,
    // so this holds only while both race.
    playing: flowing(150),
  };
};
