// NCAA Football 2004: Main Menu > Multiplayer > Host / Join. A game of two
// teams, the host at home.
//
// The host listens on RFCOMM channel 21 ("Waiting ..." over its name). The
// joiner searches ("Search Complete", "1 - Ann"), asks the host's service
// discovery for the channel, and on 5 connects to 21; both drop the link and
// the joiner listens on 21 ("Connecting ..."). The host's list now has
// "1 - Bo"; 5 on it connects back to the joiner's 21 and 22, one per
// direction, and both are on Select Team.
//
// From Select Team on the two games run in step, as FIFA's do: about 470
// bytes a second each way at full speed here, in the menus and on the field
// alike. So the traffic says that both games run and are linked, and cannot
// tell Select Team from the game; the screenshots do (the same field or the
// same play-calling screen, with the score, quarter and clock, on both).
export default ({ event, hosting, connected, inquired, flowing }) => {
  // "Press any key" and then "Save Error" (the game cannot make its save
  // space; 5 continues) both wait, as does the main menu (Play Now,
  // Multiplayer, Season Mode, My NCAA, Quit): no demo. Nothing tells the
  // logos from the title, so the first wait is long.
  const menu = (wait) => [
    { wait },
    { key: '5', hold: 120, wait: 4000 }, // "Press any key" -> "Save Error"
    { key: '5', hold: 120, wait: 4000 }, // Continue -> the main menu
    { key: 'down', hold: 120, wait: 2000 },
    { key: '5', hold: 120, wait: 4000 }, // Multiplayer -> Host, Join
  ];
  const linked = flowing(100);
  return {
    host: [
      ...menu(30000),
      { key: '5', hold: 120, wait: 5000, until: hosting }, // Host -> "Waiting ..."
    ],
    join: [
      ...menu(5000),
      { key: 'down', hold: 120, wait: 2000 },
      { key: '5', hold: 120, wait: 12000, until: inquired }, // Join -> "Search Complete", "1 - Ann"
      { key: '5', hold: 120, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // -> "Connecting ..."
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 3000 },
      { key: '5', hold: 120, wait: 6000, repeat: 2, until: connected }, // "1 - Bo" -> Select Team on both
    ],
    // Select Team: Left changes the home team (the host's), Right the away
    // team (the joiner's), each shown on both screens: Wyoming Cowboys
    // against Akron Zips. 5 on each starts the game. The away team calls the
    // coin toss (Heads); the side that wins it chooses (Receive, the first
    // entry), and which side that is changes from game to game. So from the
    // toss on both press 5 at each step: on a screen that waits for the other
    // side a press does nothing. Play calling: each side picks its play (the
    // screen after the toss comes late, and a press before it is lost, hence
    // the presses again). Then the kicking side's 5 kicks off, the return
    // runs on both, and both are in the play calling of the first down, where
    // a press too many only picks a formation.
    play: [
      { wait: 3000 },
      { key: 'left', hold: 120, wait: 2000 },
      { page: 'joiner', key: 'right', hold: 120, wait: 2000 },
      { key: '5', hold: 120, wait: 3000 },
      { page: 'joiner', key: '5', hold: 120, wait: 8000 }, // the field, "Coin Toss: ZIPS select: Heads, Tails"
      { page: 'joiner', key: '5', hold: 120, wait: 5000 }, // Heads -> "Receive, Kick" for the winner
      ...[1, 2, 3, 4].flatMap(() => [
        { key: '5', hold: 120, wait: 1500 },
        { page: 'joiner', key: '5', hold: 120, wait: 6000 },
      ]),
      { wait: 10000 }, // the return, then play calling: 1st and 10
    ],
    // Linked and both running: true in the lobby too, see above.
    playing: linked,
  };
};
