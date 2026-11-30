import { describe, expect, test } from 'bun:test';
import { DemoReader, EntityMode, type GameplayMode } from '../../src/index.js';
import { annotateGameEvent } from '../../src/helpers/eventAnnotation.js';
import type { BaseDemoReader } from '../../src/parser/base.js';
import type { GameEvents } from '../../src/parser/descriptors/gameEventEmitter.js';
import { Storage } from '../../src/parser/entities/entityMode.js';
import { ParseSession } from '../../src/parser/entities/parseSession.js';
import type { UserCommand } from '../../src/parser/entities/types.js';
import { SVC_Messages } from '../../src/ts-proto/netmessages.js';
import { EDemoCommands } from '../../src/ts-proto/demo.js';
import { loadBundledEventDescriptors } from '../../src/broadcast/defaultEventDescriptors.js';
import { buildFragment } from './broadcast/helpers.js';
import { bytesField, networkPacket } from '../helpers/demo.js';

const entity = (
	reader: DemoReader<GameplayMode>,
	id: number,
	className: string,
	properties: Record<string, unknown>
) => {
	reader.entities[id] = { className, classId: 1, entityType: 0, properties };
};

describe('Player.isAlive follows the pawn', () => {
	test('a dead pawn wins over the lagging controller flag', () => {
		const reader = new DemoReader({ entities: EntityMode.GAMEPLAY });
		entity(reader, 1, 'CCSPlayerController', {
			'CCSPlayerController.m_bPawnIsAlive': true,
			'CCSPlayerController.m_hPlayerPawn': 100
		});
		entity(reader, 100, 'CCSPlayerPawn', { 'CCSPlayerPawn.m_lifeState': 1, 'CCSPlayerPawn.m_iHealth': 0 });
		expect(reader.getPlayer(1)!.isAlive).toBe(false);
	});

	test('without a pawn entity the controller flag is used', () => {
		const reader = new DemoReader({ entities: EntityMode.GAMEPLAY });
		entity(reader, 1, 'CCSPlayerController', {
			'CCSPlayerController.m_bPawnIsAlive': true,
			'CCSPlayerController.m_hPlayerPawn': 100
		});
		expect(reader.getPlayer(1)!.isAlive).toBe(true);
	});
});

describe('pawn to controller', () => {
	// A human (slot 3) taking over a bot (slot 1): both controllers point at the bot's pawn.
	const takeover = (hController?: number) => {
		const reader = new DemoReader({ entities: EntityMode.GAMEPLAY });
		entity(reader, 2, 'CCSPlayerController', { 'CCSPlayerController.m_hPlayerPawn': 100 });
		entity(reader, 4, 'CCSPlayerController', { 'CCSPlayerController.m_hPlayerPawn': 100 });
		entity(
			reader,
			100,
			'CCSPlayerPawn',
			hController === undefined ? {} : { 'CCSPlayerPawn.m_hController': hController }
		);
		return reader;
	};

	test('m_hController names the controller currently driving the pawn', () => {
		const reader = takeover(4 | (7 << 14));
		expect(reader.getPawn(100)!.controller).toBe(reader.getPlayer(4)!);
	});

	test('without m_hController the first controller pointing at the pawn is used', () => {
		const reader = takeover();
		expect(reader.getPawn(100)!.controller).toBe(reader.getPlayer(2)!);
	});
});

describe('event annotation falls back to *_pawn handles', () => {
	test('attacker and assister resolve through their pawns when the slot does not', () => {
		const reader = new DemoReader({ entities: EntityMode.GAMEPLAY });
		entity(reader, 3, 'CCSPlayerController', { 'CCSPlayerController.m_hPlayerPawn': 120 });
		entity(reader, 120, 'CCSPlayerPawn', {});
		const event = annotateGameEvent(reader as unknown as BaseDemoReader, 'player_death', {
			userid: 0xffff,
			attacker: 0xffff,
			attacker_pawn: 120,
			assister: 0xffff,
			assister_pawn: 0xffffffff
		});
		expect(event.attackerPlayer).toBe(reader.getPlayer(3)!);
		expect(event.assisterPlayer).toBeNull();
	});
});

describe('game events before the event list', () => {
	const bundled = loadBundledEventDescriptors();
	const footstep = bundled.descriptors.find(d => d.name === 'player_footstep')!;
	const send = (patch: number | undefined) => {
		const reader = new DemoReader();
		reader.header = patch === undefined ? null : ({ patch_version: patch } as DemoReader['header']);
		const seen: unknown[] = [];
		const debug: string[] = [];
		reader.gameEvents.on('player_footstep', event => seen.push(event));
		reader.on('debug', message => debug.push(message));
		const keys = footstep.keys.map(() => ({ type: 4, val_short: 0xffff }));
		reader.emit('gameevent', { eventid: footstep.eventid, keys } as never);
		reader.emit('tickend', 1);
		return { seen, debug };
	};

	test('use the bundled list on a current patch', () => {
		const { seen, debug } = send(14197);
		expect(seen).toHaveLength(1);
		expect(debug.some(m => m.includes('bundled event list'))).toBe(true);
	});

	test('are dropped, with a debug message, on a patch older than the bundled list', () => {
		const { seen, debug } = send(14089);
		expect(seen).toHaveLength(0);
		expect(debug.some(m => m.includes('predates the bundled list'))).toBe(true);
	});

	test('a later real list replaces the fallback', () => {
		const reader = new DemoReader();
		reader.header = { patch_version: 14197 } as DemoReader['header'];
		reader.emit('gameevent', { eventid: footstep.eventid, keys: [] } as never);
		reader.emit('gameeventlist', { descriptors: [{ eventid: footstep.eventid, name: 'renamed', keys: [] }] });
		const gameEvents = reader.gameEvents as unknown as GameEvents;
		expect(gameEvents._eventDescriptors[footstep.eventid!]!.name).toBe('renamed');
	});
});

describe('user commands inside FullPackets', () => {
	const full = (forward: number) => {
		const bytes = new Uint8Array(4);
		new DataView(bytes.buffer).setFloat32(0, forward, true);
		return Uint8Array.of(0x0a, 0x05, 0x2d, ...bytes); // base.forwardmove
	};
	const delta = Uint8Array.of(0x0a, 0x02, 0x10, 1); // base.client_tick = 1
	const userCmds = (payload: Uint8Array, isDelta = false) =>
		networkPacket([
			{
				id: SVC_Messages.svc_UserCmds,
				body: bytesField(1, Uint8Array.from([24, 0, ...bytesField(isDelta ? 6 : 1, payload)]))
			}
		]);
	const setup = () => {
		const reader = new DemoReader();
		const session = ParseSession.forBroadcast(
			Storage.NONE,
			queue => {
				for (const [name, data] of queue) reader.emit(name, data as never);
				queue.length = 0;
			},
			reader as unknown as BaseDemoReader
		);
		const commands: UserCommand[] = [];
		reader.on('usercommand', command => commands.push(command));
		let tick = 0;
		const frame = (cmd: number, payload: Uint8Array) =>
			session.pushBroadcastFragment(buildFragment([{ cmd, tick: ++tick, payload }]), 0);
		return {
			commands,
			packet: (payload: Uint8Array) => frame(EDemoCommands.DEM_Packet, payload),
			fullPacket: (payload: Uint8Array) =>
				frame(EDemoCommands.DEM_FullPacket, bytesField(2, bytesField(3, payload)))
		};
	};

	test('a repeated command is not emitted again and does not replace the baseline', () => {
		const { commands, packet, fullPacket } = setup();
		packet(userCmds(full(1)));
		fullPacket(userCmds(full(5)));
		packet(userCmds(delta, true));
		expect(commands.map(c => [c.isDelta, c.cmd?.base?.forwardmove])).toEqual([
			[false, 1],
			[true, 1]
		]);
	});

	test('it seeds a slot that has no baseline yet', () => {
		const { commands, packet, fullPacket } = setup();
		fullPacket(userCmds(full(5)));
		packet(userCmds(delta, true));
		expect(commands.map(c => [c.isDelta, c.cmd?.base?.forwardmove])).toEqual([[true, 5]]);
	});
});
