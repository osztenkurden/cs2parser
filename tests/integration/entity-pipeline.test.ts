import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { DemoReader, EntityMode } from '../../src/index.js';
import { captureParity } from '../helpers/parity.js';

const demoPath = process.env.CS2_DEMO_PATH ?? 'tests/fixtures/demo.dem';

/** Entity lifecycle events in delivery order, with the tick each one arrived on. */
const captureLifecycle = (reader: DemoReader) => {
	const log: unknown[] = [];
	reader.on('entitycreated', entity => log.push(['created', reader.currentTick, entity]));
	reader.on('entitydeleted', id => log.push(['deleted', reader.currentTick, id]));
	return log;
};

// A pipelined GAME_RULES parse (browser, chunked Web stream) is held to the golden in
// parser-parity.test.ts; this file compares GAMEPLAY against a sequential parse, lifecycle included.
const parse = async (pipeline: boolean) => {
	const reader = new DemoReader({ entities: EntityMode.GAMEPLAY, pipeline });
	const capture = captureParity(reader, 'ALL');
	const lifecycle = captureLifecycle(reader);
	const outcome = await reader.parseDemo(demoPath);
	return { outcome, parity: await capture.finish(), lifecycle };
};

describe('entity pipeline options', () => {
	test('needs the Web Worker API', () => {
		const worker = globalThis.Worker;
		// @ts-expect-error simulate a runtime without Web Workers (Node.js without the flag)
		delete globalThis.Worker;
		try {
			expect(() => new DemoReader({ pipeline: true })).toThrow(/--experimental-web-worker/);
		} finally {
			globalThis.Worker = worker;
		}
	});

	test('rejects values other than a boolean or { workerUrl }', () => {
		expect(() => new DemoReader({ pipeline: 'yes' as unknown as boolean })).toThrow(TypeError);
	});
});

describe.skipIf(!existsSync(demoPath))('entity pipeline on a real demo', () => {
	test('GAMEPLAY: delivers the same state, events and entity lifecycle as a sequential parse', async () => {
		const sequential = await parse(false);
		const pipelined = await parse(true);
		expect(pipelined.outcome).toEqual({ status: 'complete' });
		expect(pipelined.lifecycle.length).toBe(sequential.lifecycle.length);
		expect(pipelined.lifecycle).toEqual(sequential.lifecycle);
		expect(pipelined.parity).toEqual(sequential.parity);
	}, 300000);

	test('NONE ignores the option', async () => {
		const reader = new DemoReader({ entities: EntityMode.NONE, pipeline: true });
		let deaths = 0;
		reader.gameEvents.on('player_death', () => deaths++);
		expect(await reader.parseDemo(demoPath)).toEqual({ status: 'complete' });
		expect(deaths).toBeGreaterThan(0);
	}, 300000);

	test('pause is not available while a pipelined parse runs', async () => {
		const reader = new DemoReader({ entities: EntityMode.GAMEPLAY, pipeline: true });
		let pause: Promise<unknown> | undefined;
		reader.once('tickend', () => {
			pause = reader.pause().then(
				() => undefined,
				(error: unknown) => error
			);
			reader.cancel();
		});
		expect(await reader.parseDemo(demoPath)).toEqual({ status: 'cancelled' });
		expect(await pause).toEqual(new Error('Pause and seeking are not available with the pipeline option'));
	}, 300000);

	test('a worker decode failure fails the parse once the packets before it are delivered', async () => {
		const workerUrl = new URL('../helpers/failingEntityWorker.ts', import.meta.url);
		const reader = new DemoReader({ entities: EntityMode.GAMEPLAY, pipeline: { workerUrl } });
		let created = 0;
		reader.on('entitycreated', () => created++);
		await expect(reader.parseDemo(demoPath)).rejects.toThrow('simulated entity decode failure');
		// The failure is at the first entity packet: nothing from it may be delivered.
		expect(created).toBe(0);
	}, 300000);
});
