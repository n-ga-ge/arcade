// Stuntcar Extreme: Multiplayer > Host Game / Search for Hosts, then Join. A
// head-to-head race for two.
//
// The host listens on RFCOMM 21 ("Waiting for opponent"). Search for Hosts
// runs an inquiry and asks the host's service discovery twice; the Join line
// then reads the host's name, and Join connects to channel 21 straight away:
// one connection, no connect-back, carries the lobby and the race. In the
// lobby (Start Race, Car, Track, both screens showing the host's choice) the
// two send a few bytes a second each way; the race carries about 330 bytes a
// second each way, with two pages drawing in software here.
export default ({ event, hosting, inquired, flowing }) => {
  // On a fresh start the game asks for a name: a letter grid ("Input Name")
  // about 10 s after the first frame here, the cursor on A. An empty name is
  // taken. Left wraps from A to the last column, and Down does not wrap, so
  // six of them always end on the bottom row, whose last key is the return
  // arrow. The main menu that follows has its cursor on Quick Race, wraps,
  // and takes a first press only after a moment; Multiplayer is two down.
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 100, wait: 1000 }, // the grid's last column
    { key: 'down', hold: 100, wait: 700, repeat: 6 }, // the return arrow
    { key: '5', hold: 100, wait: 5000 }, // -> Main Menu
    { key: 'down', hold: 100, wait: 1500, repeat: 2 }, // Multiplayer
    { key: '5', hold: 100, wait: 3000 }, // -> Host Game, Join <Press Search>, Search for Hosts
  ];
  return {
    host: [
      ...menu(30000),
      { key: '5', hold: 100, wait: 4000, repeat: 2, until: hosting }, // Host Game -> "Waiting for opponent"
    ],
    // The joiner's game has waited on its letter grid while the host's script
    // ran. (Replayed alone on a page just loaded, with /play: the same wait.)
    join: [
      ...menu(5000),
      { key: 'down', hold: 100, wait: 1500, repeat: 2 }, // Search for Hosts
      { key: '5', hold: 100, wait: 10000, until: inquired }, // after a few seconds the Join line reads the host's name
      { wait: 4000 },
      { key: 'up', hold: 100, wait: 1500 }, // Join
      // Join with no host found does nothing, so a second press is harmless.
      { key: '5', hold: 100, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // -> the lobby on both
    ],
    joined: event('accept', 'rfcomm', 0),
    // The lobby's cursor is on Start Race. The host's press shows it "Waiting
    // for opponent"; the race begins when both pressed. A press that was lost
    // is made again in the play part, only while no race is under way.
    start: [
      { wait: 3000 },
      { key: '5', hold: 100, wait: 3000 },
      { page: 'joiner', key: '5', hold: 100, wait: 8000 },
    ],
    // The race: the joiner's right soft key changes to the view from behind
    // its own car, and the host drives off, so the joiner's screen shows the
    // host's car ahead (a small car in the distance in tier2-b.png).
    play: [
      { wait: 2500 }, // the race's first seconds, before the presses made only while none runs
      { key: '5', hold: 100, wait: 3000, until: flowing(50) },
      { page: 'joiner', key: '5', hold: 100, wait: 3000, until: flowing(50) },
      { page: 'joiner', key: 'rsk', hold: 100, wait: 1500 },
      { key: '5', hold: 1500, wait: 500 },
    ],
    // The race runs: 330 bytes a second each way here, the lobby 2 to 4. A
    // machine at a sixth of this one's speed still clears 50.
    playing: flowing(50),
  };
};
