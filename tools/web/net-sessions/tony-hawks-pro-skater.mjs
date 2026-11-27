// Tony Hawk's Pro Skater: Start Game > 2 Player > Bluetooth > Host Game /
// Join Game. Here Tag Play in the Warehouse: both skate in one course, a
// green line on each screen points at the other skater, and the "it" timer
// passes from one to the other when one tags the other. Each screen showed
// the other's skater at the end of that line (on the host's, the joiner's
// Bob Burnquist in a blue shirt; on the joiner's, the host's Tony Hawk).
//
// The host listens on RFCOMM channel 21 ("WAITING FOR ANOTHER PLAYER TO
// JOIN"). The joiner searches ("FINISHED SEARCHING", the host's name in
// capitals, Continue on the left soft key); Continue knocks on channel 21
// and listens, and the host connects back on channels 21 and 22, one per
// direction: the host goes on to the game types, the joiner to Select
// Player 1. The host picks the game, its skater and the course; then both
// see the rules and Continue; the joiner's Continue starts the game.
export default ({ event, hosting, connected, inquired, carried, flowing }) => {
  // The main menu (Start Game, N-Gage Arena, Options, High Scores, Quit) is
  // up about 16 s after the first frame and stays. Its cursor goes round
  // (Up from Start Game is Quit); Left does nothing there.
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 100, wait: 2000, repeat: 2 },
    { key: 'ok', hold: 100, wait: 3000 }, // Start Game -> Career Mode, 2 Player, Single Session, Free Skate, Instructions
    { key: 'down', hold: 100, wait: 1500 }, // 2 Player
    { key: 'ok', hold: 100, wait: 3000 }, // -> Bluetooth / Horse Play
    { key: 'ok', hold: 100, wait: 3000 }, // Bluetooth -> Host Game / Join Game
  ];
  // Up to the rules the two exchange about 50 bytes in all; a game sends 1
  // to 2 KB a second each way at full speed and stops on Game Over. So 1000
  // bytes is a game that has begun, even at a third of the speed.
  const running = (state) => carried(state) > 1000;
  return {
    host: [
      ...menu(25000),
      { key: 'ok', hold: 100, wait: 4000, repeat: 2, until: hosting }, // Host Game
    ],
    join: [
      ...menu(3000),
      { key: 'down', hold: 100, wait: 1500 }, // Join Game
      { key: 'ok', hold: 100, wait: 12000, until: inquired }, // "FINISHED SEARCHING", the host
      { key: 'lsk', hold: 100, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // Continue
    ],
    joined: event('accept', 'rfcomm', 0),
    // The host connects back by itself: wait for it.
    start: [{ wait: 1000, repeat: 15, until: connected }, { wait: 5000 }],
    play: [
      { key: 'ok', hold: 100, wait: 3000 }, // Tag Play -> Select Player 1
      { key: 'ok', hold: 100, wait: 3000 }, // Tony Hawk -> Select Course
      { page: 'joiner', key: 'down', hold: 100, wait: 1500 },
      { page: 'joiner', key: 'ok', hold: 100, wait: 3000 }, // Bob Burnquist -> "WAITING FOR OTHER PLAYER SELECTION"
      { key: 'ok', hold: 100, wait: 10000 }, // Warehouse -> the rules on both, loading, Continue
      { key: 'lsk', hold: 100, wait: 3000 }, // the host: "WAITING FOR OTHER PLAYER"
      { page: 'joiner', key: 'lsk', hold: 100, wait: 5000, until: running }, // the game starts
      // A lost Continue on the host: the left soft key once more (in a game
      // it would pause it, so only while none runs).
      { key: 'lsk', hold: 100, wait: 5000, until: running },
      { page: 'joiner', key: 'lsk', hold: 100, wait: 5000, until: running },
      { key: 'up', hold: 800, wait: 300 },
    ],
    playJoiner: [{ key: 'up', hold: 800, wait: 2000 }],
    // A machine at half speed still carries several hundred bytes a second.
    playing: flowing(300),
  };
};
