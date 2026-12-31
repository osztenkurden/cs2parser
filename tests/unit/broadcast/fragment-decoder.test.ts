import { describe, test, expect } from 'bun:test';
import { ParseSession } from '../../../src/parser/entities/parseSession.js';
import type { EventQueue } from '../../../src/parser/entities/types.js';
import { Storage } from '../../../src/parser/entities/entityMode.js';
import type { BaseDemoReader } from '../../../src/parser/base.js';
import { DemoReader } from '../../../src/parser/index.js';
import { EDemoCommands } from '../../../src/ts-proto/demo.js';
import { buildFragment } from './helpers.js';

function makeSession(): { session: ParseSession; events: EventQueue } {
	const events: EventQueue = [];
	const parser = new DemoReader() as unknown as BaseDemoReader;
	const session = ParseSession.forBroadcast(
		Storage.NONE,
		q => {
			for (const e of q) events.push(e);
			q.length = 0;
		},
		parser
	);
	return { session, events };
}

const eventNames = (events: EventQueue) => events.map(e => e[0]);

describe('ParseSession.pushBroadcastFragment', () => {
	test('emits tickstart on first command and tickend before tick change', () => {
		const { session, events } = makeSession();

		const frag = buildFragment([
			{ cmd: EDemoCommands.DEM_SyncTick, tick: 100, payload: new Uint8Array(0) },
			{ cmd: EDemoCommands.DEM_SyncTick, tick: 100, payload: new Uint8Array(0) },
			{ cmd: EDemoCommands.DEM_SyncTick, tick: 101, payload: new Uint8Array(0) }
		]);

		const result = session.pushBroadcastFragment(frag, 0);
		expect(result.ended).toBe(false);

		// Expected: tickstart(100), tickend(100), tickstart(101)
		const ticks = events.filter(e => e[0] === 'tickstart' || e[0] === 'tickend');
		expect(ticks).toEqual([
			['tickstart', 100],
			['tickend', 100],
			['tickstart', 101]
		]);
	});

	test('spawn groups stamped with the last tick of the fragment do not move the tick', () => {
		// A server's first delta: DEM_SpawnGroups with the fragment's last tick, then its packets.
		const { session, events } = makeSession();
		const command = (cmd: EDemoCommands, tick: number) => ({ cmd, tick, payload: new Uint8Array(0) });
		session.pushBroadcastFragment(buildFragment([command(EDemoCommands.DEM_Packet, 560)]), 0);
		session.pushBroadcastFragment(
			buildFragment([
				command(EDemoCommands.DEM_SpawnGroups, 752),
				command(EDemoCommands.DEM_SpawnGroups, 752),
				command(EDemoCommands.DEM_Packet, 560),
				command(EDemoCommands.DEM_Packet, 561)
			]),
			0
		);
		expect(events.filter(e => e[0] === 'tickstart' || e[0] === 'tickend')).toEqual([
			['tickstart', 560],
			['tickend', 560],
			['tickstart', 561]
		]);
	});

	test('applies positive tickOffset', () => {
		const { session, events } = makeSession();
		const frag = buildFragment([{ cmd: EDemoCommands.DEM_SyncTick, tick: 50, payload: new Uint8Array(0) }]);
		session.pushBroadcastFragment(frag, 1000);
		expect(events.find(e => e[0] === 'tickstart')?.[1]).toBe(1050);
	});

	test('clamps negative result to internal sentinel -1 (signup fragment with offset -1)', () => {
		const { session, events } = makeSession();
		// rawTick = 0, tickOffset = -1 → tick = -1 (signup-fragment sentinel)
		const frag = buildFragment([{ cmd: EDemoCommands.DEM_SyncTick, tick: 0, payload: new Uint8Array(0) }]);
		session.pushBroadcastFragment(frag, -1);
		// tick=-1 means we're still in pre-tick state, so no tickstart should fire
		// (ParseSession only fires tickstart when transitioning *out* of -1)
		expect(events.filter(e => e[0] === 'tickstart')).toEqual([]);
		expect(events.filter(e => e[0] === 'tickend')).toEqual([]);
	});

	test('command === 0 end-marker returns ended:true for the reader to finalize', () => {
		const { session, events } = makeSession();
		const frag = buildFragment([{ cmd: EDemoCommands.DEM_SyncTick, tick: 5, payload: new Uint8Array(0) }], true);

		const result = session.pushBroadcastFragment(frag, 0);
		expect(result.ended).toBe(true);

		const endEvent = events.find(e => e[0] === 'end');
		expect(endEvent).toBeUndefined();

		// The reader owns the end notification so it can unhook before listeners run.
		expect(eventNames(events)).toContain('tickend');
		expect(eventNames(events)).not.toContain('end');
	});

	test('does not consume size/payload bytes after command=0 marker', () => {
		const { session, events } = makeSession();
		// Build a fragment that has the end marker followed by garbage. If we
		// erroneously continued reading, we'd parse the garbage bytes.
		const head = buildFragment([{ cmd: EDemoCommands.DEM_SyncTick, tick: 5, payload: new Uint8Array(0) }], true);
		const garbage = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
		const frag = new Uint8Array(head.length + garbage.length);
		frag.set(head);
		frag.set(garbage, head.length);

		const result = session.pushBroadcastFragment(frag, 0);
		expect(result.ended).toBe(true);
		// No exceptions/extra events from parsing garbage; the reader owns 'end'.
		expect(events.filter(e => e[0] === 'end').length).toBe(0);
	});

	test('emits debug event when reserved byte is non-zero', () => {
		const { session, events } = makeSession();
		const frag = buildFragment([
			{ cmd: EDemoCommands.DEM_SyncTick, tick: 1, payload: new Uint8Array(0), reservedByte: 0x42 }
		]);
		session.pushBroadcastFragment(frag, 0);
		const debugEvent = events.find(e => e[0] === 'debug');
		expect(debugEvent).toBeDefined();
		expect(String(debugEvent![1])).toContain('reserved byte');
	});

	test('throws RangeError on truncated fragment', () => {
		const { session } = makeSession();
		const frag = buildFragment([{ cmd: EDemoCommands.DEM_SyncTick, tick: 1, payload: new Uint8Array([1, 2, 3]) }]);
		const truncated = frag.subarray(0, frag.length - 2);
		expect(() => session.pushBroadcastFragment(truncated, 0)).toThrow(RangeError);
	});

	test('skips unknown command IDs', () => {
		const { session, events } = makeSession();
		const frag = buildFragment([
			{ cmd: 200, tick: 1, payload: new Uint8Array([0xaa, 0xbb]) }, // unknown
			{ cmd: EDemoCommands.DEM_SyncTick, tick: 1, payload: new Uint8Array(0) }
		]);
		expect(() => session.pushBroadcastFragment(frag, 0)).not.toThrow();
		expect(events.filter(e => e[0] === 'tickstart').length).toBe(1);
	});

	test('reports a skipped command once, not per frame', () => {
		const { session, events } = makeSession();
		const frag = buildFragment([
			{ cmd: 200, tick: 1, payload: new Uint8Array([0xaa, 0xbb]) },
			{ cmd: 200, tick: 2, payload: new Uint8Array([0xcc]) },
			{ cmd: 201, tick: 3, payload: new Uint8Array([0xdd]) }
		]);
		session.pushBroadcastFragment(frag, 0);
		// 200 and 201 both carry DEM_IsCompressed (64), so they mask down to 136/137.
		const debugs = events.filter(e => e[0] === 'debug').map(e => String(e[1]));
		expect(debugs.filter(d => d.includes('frame command 136')).length).toBe(1);
		expect(debugs.filter(d => d.includes('frame command 137')).length).toBe(1);
		expect(debugs.find(d => d.includes('frame command 136'))).toContain('raw 200');
	});
});

describe('ParseSession.forBroadcast', () => {
	test('refuses pushChunk', () => {
		const parser = new DemoReader() as unknown as BaseDemoReader;
		const session = ParseSession.forBroadcast(Storage.NONE, () => {}, parser);
		expect(() => session.pushChunk(Buffer.alloc(16))).toThrow(/broadcast/);
	});
});
