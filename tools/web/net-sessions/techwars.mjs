// Tech Wars: Multijugador > Iniciar desafío / Buscar desafíos (the game
// starts in Spanish; in English Multiplayer > Host Server / Join Server). A
// duel of two light-cycle bots in one arena, rounds of a few seconds, two
// won rounds a match; each screen shows its own bot and bar and the other's
// bar (red on the host's screen, blue on the joiner's).
//
// The host listens on RFCOMM channel 21 ("--- Servidor --- Desafío
// lanzado"). The joiner searches, asks the host's service discovery, and
// lists "Bot #0: Ann" above Salir, with the cursor on Salir; choosing the
// host connects to channel 21, and the duel begins on both screens at once.
// That one connection carries the whole game: nothing is connected before.
//
// In a duel the host sends about 240 bytes a second and the joiner about
// 80. After a match both show "Estadísticas de batalla" with both names and
// their won rounds; the host keeps sending about 215 bytes a second there
// and the joiner nothing, until the winner's 5 starts the next match
// ("'5' para continuar"; the loser's screen offers only 7, to leave).
export default ({ event, hosting, inquired, open, gamePort }) => {
  // The boot: a screen of the controls ("'5' para continuar"), about 20 s
  // after the first frame with two emulators, then a story that scrolls for
  // about a minute and ends in the main menu by itself (Iniciar batalla,
  // Multijugador, Estadísticas, Opciones, Salir; it stays there, no demo).
  // Only 5 and 7 leave the controls screen, which waits for them; only 5
  // and OK cut the story short; and 5, OK and both soft keys in the main
  // menu start a battle against the computer, from which no key goes back.
  // So the first 5 comes at more than twice the time the controls screen
  // took here, the second cuts the story short, and then the story is
  // waited out, which covers a first press that came before the controls
  // screen all the same (Up, Down, Left and 7 do nothing in the story).
  // Both pages do this together, in the host's part. Up does nothing in the
  // main menu (its cursor does not go round), so two of them put the cursor
  // on the first entry.
  const boot = [
    { wait: 45000 },
    { page: 'joiner', key: '5', hold: 100, wait: 200 },
    { key: '5', hold: 100, wait: 6000 },
    { page: 'joiner', key: '5', hold: 100, wait: 200 },
    { key: '5', hold: 100, wait: 75000 },
  ];
  const menu = [
    { key: 'up', hold: 100, wait: 1500, repeat: 2 },
    { key: 'down', hold: 100, wait: 1500 }, // Multijugador
    { key: '5', hold: 100, wait: 3000 }, // -> Iniciar desafío, Buscar desafíos, Estadísticas de batalla, Volver al menú
  ];
  const fromJoiner = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.rxBytes, 0);
  // Each page's 5 continues a match its player has won and does nothing in
  // a duel or on a lost match's statistics; Left and Right steer the bots.
  // Three goes keep a match running while the test reads the counters.
  const go = (wait) => [
    { page: 'joiner', key: '5', hold: 100, wait: 200 },
    { key: '5', hold: 100, wait: 2000 },
    { key: 'left', hold: 300, wait: 200 },
    { page: 'joiner', key: 'right', hold: 300, wait },
  ];
  return {
    host: [
      ...boot,
      ...menu,
      { key: '5', hold: 100, wait: 5000, repeat: 2, until: hosting }, // Iniciar desafío
    ],
    join: [
      ...menu,
      { key: 'down', hold: 100, wait: 1500 }, // Buscar desafíos
      { key: '5', hold: 100, wait: 10000, until: inquired }, // the search: "Bot #0: Ann" and Salir
      { wait: 3000 },
      // The cursor is on Salir; two Ups are the host, as the list does not go
      // round, and 5 on Salir would only return to the menu.
      { key: 'up', hold: 100, wait: 1500, repeat: 2 },
      { key: '5', hold: 100, wait: 6000, until: event('connect', 'rfcomm', 0) }, // the duel begins
    ],
    joined: event('accept', 'rfcomm', 0),
    play: [...go(8000), ...go(8000), ...go(4000)],
    // The joiner sends only in a duel, about 3300 bytes in a match of two
    // rounds; the host's stream goes on between matches too. So: a duel ran,
    // and the host is still sending (at a rate a machine at half speed
    // reaches).
    playing: (state) => fromJoiner(state) >= 2000 && !!state.flow && state.flow.sent >= 50,
  };
};
