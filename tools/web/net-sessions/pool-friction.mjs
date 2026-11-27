// Pool Friction: Iniciar juego > Juego en red > Crear partida / Buscar
// partidas. A frame of pool for two, one shot at a time.
//
// Crear partida listens on RFCOMM 21 ("Partida creada. Esperando
// clientes..."). Buscar partidas runs an inquiry and lists the host under
// "Buscar más servidores"; Unirse (the left soft key) on it asks its service
// discovery twice and connects to channel 21, and the table appears on both:
// one connection, no lobby. The host breaks.
//
// The connection carries 13 bytes a second each way while the cue ball is in
// hand: at the break, and after a foul (a shot that touches no ball is one).
// While a player aims and sets the power the cue's moves go to the other
// screen, about 140 bytes a second each way (the other side answers each).
// So the turns are told from the idle table by the bytes carried beyond the
// idle rate; the traffic at the end depends on whether the last shot was a
// foul. Whose turn it is, and that the break and the joiner's shot were made,
// the screenshots say (the name lit at the bottom, the balls).
export default ({ event, hosting, inquired, carried }) => {
  // The main menu (Iniciar juego, Opciones, Créditos, Ayuda, Salir) is up
  // about 10 s after the first frame, cursor on Iniciar juego. The right soft
  // key (Volver) goes back to it with the cursor there and does nothing on
  // it. OK selects.
  const menu = (wait) => [
    { wait },
    { key: 'rsk', hold: 100, wait: 2000, repeat: 2 },
    { key: 'ok', hold: 100, wait: 2500 }, // Iniciar juego -> Estilo libre, Jugador VS. CPU, Juego en red, Volver
    { key: 'down', hold: 100, wait: 1200, repeat: 2 }, // Juego en red
    { key: 'ok', hold: 100, wait: 2500 }, // -> Crear partida, Buscar partidas, Volver
  ];
  // A turn: with the ball in hand 5 places it where it is; then the aim,
  // which 5 takes as it is; then the power, which swings, and 5 shoots, as
  // hard as the power was at that moment (often a shot that touches no
  // ball). After a shot the other has the turn, and 5 does nothing on the
  // page of the player who waits. "Rompe el juego" or "Turno de ..." on the
  // screen as a turn begins takes no key. So four presses make a turn from
  // either start, the last falling into the roll or the other's turn.
  const turn = (page) => [
    { page, key: '5', hold: 100, wait: 3000, repeat: 4 },
    { page, wait: 10000 }, // the balls roll, then "Turno de ..." on both
  ];
  // Bytes carried and the time when the play script began: `mark` notes them
  // and never holds, so its step is always carried out. A turn's aim and
  // power, three seconds each, add 600 to 1500 bytes beyond the 26 a second
  // of the table with the ball in hand; the idle table never does. One turn
  // is enough for this test: that both were made the screenshots show (the
  // lit name, the balls, or the joiner in the aim).
  let before = null;
  const mark = (state) => { before = { bytes: carried(state), at: Date.now() }; return false; };
  const turns = (state) => before !== null && carried(state) - before.bytes > 27 * (Date.now() - before.at) / 1000 + 400;
  return {
    host: [
      ...menu(20000),
      { key: 'ok', hold: 100, wait: 4000, repeat: 2, until: hosting }, // Crear partida
    ],
    join: [
      ...menu(5000),
      { key: 'down', hold: 100, wait: 1200 }, // Buscar partidas
      { key: 'ok', hold: 100, wait: 10000, until: inquired }, // -> the list, the host's name below "Buscar más servidores"
      { key: 'down', hold: 100, wait: 1500 }, // the host
      { key: 'lsk', hold: 100, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // Unirse -> the table on both
    ],
    joined: event('accept', 'rfcomm', 0),
    // The host's break shows on the joiner's screen, then the joiner's shot
    // on the host's: after each the turn passes, "Turno de ..." on both, and
    // the host has the next one.
    play: [
      { wait: 6000 },
      { wait: 100, until: mark },
      ...turn('host'),
      ...turn('joiner'),
    ],
    // The turns: 400 bytes beyond the idle rate.
    playing: turns,
  };
};
