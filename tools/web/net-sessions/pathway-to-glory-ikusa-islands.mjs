import { pathwaySession } from './_pathway-to-glory.mjs';

// Pathway to Glory: Ikusa Islands: Start game > Local battleground >
// Bluetooth > Host a game / Join a game. A battle of turns, the US (the
// host) against Japan, Operation Stalemate on Battleground City. The menus
// and the Bluetooth are those of Pathway to Glory (pathway-to-glory.mjs); the
// cooperative campaign (Start game > Cooperative) is not replayed here.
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
// 2110 bytes and received about 1870; its own turn below adds about 60 to
// what it sent and 16 to what it received, the joiner's turn about 95 more
// to what it received.
// The keys are in _pathway-to-glory.mjs, shared with pathway-to-glory.mjs.
export default (helpers) => pathwaySession(helpers, { ownTurn: 40 });
