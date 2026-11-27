// Splinter Cell: Team Stealth Action: 2 Players > Create Game / Join Game. A
// mission for two agents, side-scrolling, each screen following its own.
//
// Create Game, Teamplay and the Training mission: the host listens on RFCOMM
// 21 ("Waiting connection, Server name: Ann"). Join Game runs an inquiry and
// lists the host ("Devices found"); 5 asks its service discovery and connects
// to channel 21, and the mission starts on both at once: there is no lobby,
// and the one connection carries the mission from its first moment, about
// 2000 bytes a second each way here. So a connection that carries traffic is
// a mission under way; the screenshots show which.
export default ({ event, hosting, inquired, flowing }) => {
  // The title with its language flags is up about 30 s after the first
  // frame. 5 there takes English and opens the main menu (1 Player, 2
  // Players, Options, Exit), cursor on 1 Player; 7 in the main menu goes back
  // to the flags and does nothing on them. So two 7s, after a wait long
  // enough for the flags, make the flags of whatever was showing.
  const menu = (wait) => [
    { wait },
    { key: '7', hold: 100, wait: 2500, repeat: 2 },
    { key: '5', hold: 100, wait: 3000 }, // English -> the main menu
    { key: 'down', hold: 100, wait: 1500 }, // 2 Players
    { key: '5', hold: 100, wait: 3000 }, // -> Create Game / Join Game
  ];
  return {
    host: [
      ...menu(45000),
      { key: '5', hold: 100, wait: 2500 }, // Create Game -> Teamplay / Sniper
      { key: '5', hold: 100, wait: 2500 }, // Teamplay -> Select Mission: Training
      { key: '5', hold: 100, wait: 4000, repeat: 2, until: hosting }, // -> "Waiting connection"
    ],
    // The joiner's game has stood on its title while the host's script ran.
    // (Replayed alone on a page just loaded, with /play: the same wait.)
    join: [
      ...menu(5000),
      { key: 'down', hold: 100, wait: 1500 }, // Join Game
      { key: '5', hold: 100, wait: 8000, until: inquired }, // -> "Devices found" with the host's name
      { key: '5', hold: 100, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // -> the mission on both
    ],
    joined: event('accept', 'rfcomm', 0),
    // The training level, both agents side by side on both screens. The
    // host runs right, which brings up "Incoming transmission..." on both
    // screens, with the same text; the joiner follows it.
    play: [
      { wait: 4000 },
      { key: 'right', hold: 600, wait: 1000 },
    ],
    playJoiner: [
      { key: 'right', hold: 600, wait: 1000 },
    ],
    // 2000 bytes a second each way here; before the connection nothing.
    playing: flowing(200),
  };
};
