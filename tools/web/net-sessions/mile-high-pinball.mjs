// Mile High Pinball: Bluetooth > Start Server / Join Server. A race up the
// tower of a pinball board: each player has its own ball on its own screen,
// sees the other's height in red beside its own in green, and the first to
// the goal height, or the higher when the time is up, wins.
//
// The server sets up the game (board, duration, goal) and listens on RFCOMM
// channel 21 ("Waiting for Opponent"); it renames the phone, three control
// characters in front of its name. The joiner searches, asks the service
// discovery of each device found, lists the server in "Select Host", and on
// OK connects to 21, hangs up and listens on 21 and 22 ("Connecting...").
// The server asks "Player Bo wants to connect. OK?"; Yes connects back to
// both channels, one per direction, and Start Game starts the board on both.
//
// Nothing crosses in the lobby after a handshake of 6 bytes. On the board
// each sends about 480 bytes a second, ball and height, whether keys are
// pressed or not; at "Game Over" the traffic stops.
//
// Two things the test meets here (2026-11-26, the batch's integrated build):
// - The joiner's knock: the server answers "OK" and drops the link at once,
//   and the joiner drops it too. Through the player's relay (tier 3) the
//   server's drop used to arrive with the "OK", before the joiner's own, and
//   the joiner then never listened ("Connection request failed!", 9 of 13
//   tries). The emulator's race is fixed since build web-b8: 8 of 8 tries.
// - When the joiner leaves, the server shows "Bo has quit the game!" over its
//   main menu, a still picture that takes OK only: the test's own Down and Up
//   draw nothing there, so `afterLeave` presses OK, which leads to the main
//   menu.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // "Press Any Key" alternates with a demo game. 0 leaves the demo for the
  // main menu (Start Game, N-Gage Arena, Options, Goodies, Bluetooth, Exit
  // Game) and does nothing there; the menu turns into the demo again after
  // half a minute alone. The cursor skips the greyed N-Gage Arena.
  const menu = (wait) => [
    { wait },
    { key: '0', hold: 120, wait: 3000, repeat: 3 },
    { key: 'down', hold: 120, wait: 1500, repeat: 3 },
    { key: 'ok', hold: 120, wait: 3000 }, // Bluetooth -> Start Server, Join Server, Bluetooth Settings
  ];
  const board = flowing(150);
  return {
    // Start Server: Start Board 1, Duration 2:00, Goal Type Altitude, Reach
    // 100 feet. Each Right adds 15 seconds, or 100 feet: 5:00 and 500 feet,
    // so that the game outlasts the test's checks and nobody wins it early
    // (100 feet took 40 seconds of play). A lost Right only shortens it.
    host: [
      ...menu(30000),
      { key: 'ok', hold: 120, wait: 3000 }, // Start Server
      { key: 'down', hold: 120, wait: 1500 },
      { key: 'right', hold: 120, wait: 800, repeat: 12 }, // Duration
      { key: 'down', hold: 120, wait: 1500, repeat: 2 },
      { key: 'right', hold: 120, wait: 800, repeat: 4 }, // Reach
      { key: 'lsk', hold: 120, wait: 4000, repeat: 2, until: hosting }, // Next -> "Waiting for Opponent, Player 1: Ann"
    ],
    // The joiner's game has been running for as long as the host's script
    // took: in the demo or the menu.
    join: [
      ...menu(5000),
      { key: 'down', hold: 120, wait: 1500 },
      { key: 'ok', hold: 120, wait: 12000, until: inquired }, // Join Server -> "Select Host", the server's name after the search
      { key: 'ok', hold: 120, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // the server -> "Connecting..."
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 3000 },
      { key: 'lsk', hold: 120, wait: 5000, repeat: 2, until: connected }, // Yes -> "Player 2: Bo", Start Game; the joiner "Waiting for the game to start..."
    ],
    // Start Game: the board on both, the clocks in step. Each works both
    // flippers (left and 5) a few times: its ball goes up, and so does its
    // height in red on the other's screen. On the board the left soft key
    // pauses, so Start Game is pressed again only while nothing flows (the
    // test reads the traffic every two seconds, so the rate is that of the
    // last seconds at each step).
    play: [
      { key: 'lsk', hold: 120, wait: 5000 },
      { wait: 3000, until: board },
      { key: 'lsk', hold: 120, wait: 5000, until: board },
      { key: 'left', hold: 100, wait: 400, repeat: 4 },
      { key: '5', hold: 100, wait: 400, repeat: 4 },
    ],
    playJoiner: [
      { key: 'left', hold: 100, wait: 400, repeat: 4 },
      { key: '5', hold: 100, wait: 2000, repeat: 4 },
    ],
    // On the board: a third of the rate here, and the lobby sends nothing.
    playing: board,
    // "Bo has quit the game!" once the joiner left: OK, and the main menu.
    afterLeave: [{ key: 'ok', hold: 120, wait: 3000 }],
  };
};
