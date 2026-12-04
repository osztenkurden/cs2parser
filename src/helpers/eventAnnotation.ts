import type { BaseDemoReader as DemoReader } from '../parser/base.js';
import type { Player } from './player.js';
import { entityIdFromHandle } from './entityHandle.js';

/**
 * Annotates a game event with resolved Player helper references.
 * The low byte of userid/attacker/assister identifies the player slot.
 * Slot lookups work for humans and bots without SteamID or name matching.
 */
export function annotateGameEvent(
	parser: DemoReader,
	eventName: string,
	event: Record<string, any>
): Record<string, any> {
	if ('userid' in event && eventName !== 'player_connect') {
		event.player = resolvePlayer(parser, event.userid);
	}
	if (!event.player) event.player = resolvePawn(parser, event.userid_pawn) ?? event.player;

	// When the slot does not resolve (a stale connection id, or no slot at all), fall back to the
	// controller currently driving the pawn named in the matching `*_pawn` key.
	if ('attacker' in event) {
		event.attackerPlayer =
			resolvePlayer(parser, event.attacker) ?? resolvePawn(parser, event.attacker_pawn) ?? null;
	}

	if ('assister' in event) {
		event.assisterPlayer =
			resolvePlayer(parser, event.assister) ?? resolvePawn(parser, event.assister_pawn) ?? null;
	}

	return event;
}

/** Controller of the pawn in a `*_pawn` entity handle; `undefined` when the event has no such key. */
function resolvePawn(parser: DemoReader, handle: unknown): Player | null | undefined {
	if (!Number.isInteger(handle)) return undefined;
	const id = entityIdFromHandle(handle as number);
	return id === null ? null : (parser.getPawn(id)?.controller ?? null);
}

function resolvePlayer(parser: DemoReader, userId: number): Player | null {
	if (!Number.isInteger(userId) || userId < 0) return null;
	const slot = userId & 0xff;
	// Some events carry the full connection ID instead of just its slot.
	if (userId > 0xff && parser.players[slot]?.userid !== userId) return null;
	// Delayed damage can reference a previous pawn after respawning. The slot
	// identifies the player independently of their current pawn.
	return parser.getPlayerBySlot(slot);
}
