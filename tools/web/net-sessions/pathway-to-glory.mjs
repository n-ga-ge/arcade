import { pathwaySession } from './_pathway-to-glory.mjs';

// Pathway to Glory: Start game > Local battleground > Bluetooth > Host a
// game / Join a game. A battle of turns, Allies (the host) against Axis, on
// Chef-Du-Pont 1944.
//
// The host listens on RFCOMM channel 4, with no service discovery at all
// ("Waiting for players to join the game"). The joiner searches, lists the
// host ("Select a host: Ann"), connects to channel 4, hangs up and listens on
// 4 itself ("Waiting for host to start the game"). The host's list now has
// "Accept players: Bo" with a mark; Start game connects back, on the one
// connection that carries the rest: "Set teams", the briefing, the choice of
// soldiers and gear on each page, then the battle.
//
// In the battle only the player whose turn it is acts, and the game sends
// what it does; nothing crosses while a player only looks, so the traffic
// has no rate to measure. When the battle begins the host has sent about
// 1370 bytes and received about 1270; its own turn below adds about 70 to
// what it sent and 40 to what it received, the joiner's turn about 70 more
// to what it received.
// The keys are in _pathway-to-glory.mjs, shared with pathway-to-glory-ikusa-islands.mjs.
export default (helpers) => pathwaySession(helpers, { ownTurn: 50 });
