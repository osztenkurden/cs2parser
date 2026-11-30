import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { DemoReader, EntityMode } from '../../src/index.js';
import { DemoReader as BrowserReader } from '../../src/browser.js';
import { captureParity, chunkedDemo, PARITY_CHUNK_SIZES, type ParityMode } from '../helpers/parity.js';

const demoPath = process.env.CS2_DEMO_PATH ?? 'tests/fixtures/demo.dem';

type Reader = DemoReader | BrowserReader;

/** Entity lifecycle events in delivery order, with the tick each one arrived on. */
const captureLifecycle = (reader: Reader) => {
	const log: unknown[] = [];
	reader.on('entitycreated', entity => log.push(['created', reader.currentTick, entity]));
	reader.on('entitydeleted', id => log.push(['deleted', reader.currentTick, id]));
	return log;
};

const parse = async (mode: ParityMode, pipeline: boolean, browser?: { chunkSize: number }) => {
	const reader = browser ? new BrowserReader() : new DemoReader();
	const capture = captureParity(reader, mode);
	const lifecycle = captureLifecycle(reader);
	const options = { entities: EntityMode[mode], pipeline };
	let outcome;
	if (browser) {
		const bytes = readFileSync(demoPath);
		const view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		outcome = await (reader as BrowserReader).parseDemo(chunkedDemo(view, browser.chunkSize), options);
	} else {
		outcome = await (reader as DemoReader).parseDemo(demoPath, options);
	}
	return { outcome, parity: await capture.finish(), lifecycle };
};

describe('entity pipeline options', () => {
	test('needs the Web Worker API', async () => {
		const worker = globalThis.Worker;
		// @ts-expect-error simulate a runtime without Web Workers (Node.js without the flag)
		delete globalThis.Worker;
		try {
			await expect(new DemoReader().parseDemo(new Uint8Array(16), { pipeline: true })).rejects.toThrow(
				/--experimental-web-worker/
			);
		} finally {
			globalThis.Worker = worker;
		}
	});

	test('rejects values other than a boolean or { workerUrl }', async () => {
		await expect(
			new DemoReader().parseDemo(new Uint8Array(16), { pipeline: 'yes' as unknown as boolean })
		).rejects.toThrow(TypeError);
	});
});

describe.skipIf(!existsSync(demoPath))('entity pipeline on a real demo', () => {
	test('ALL: delivers the same state, events and entity lifecycle as a sequential parse', async () => {
		const sequential = await parse('ALL', false);
		const pipelined = await parse('ALL', true);
		expect(pipelined.outcome).toEqual({ status: 'complete' });
		expect(pipelined.lifecycle.length).toBe(sequential.lifecycle.length);
		expect(pipelined.lifecycle).toEqual(sequential.lifecycle);
		expect(pipelined.parity).toEqual(sequential.parity);
	}, 300000);

	test('ONLY_GAME_RULES: a chunked Web stream through the pipeline matches a sequential parse', async () => {
		const sequential = await parse('ONLY_GAME_RULES', false);
		const pipelined = await parse('ONLY_GAME_RULES', true, { chunkSize: PARITY_CHUNK_SIZES[2] });
		expect(pipelined.outcome).toEqual({ status: 'complete' });
		expect(pipelined.lifecycle).toEqual(sequential.lifecycle);
		expect(pipelined.parity).toEqual(sequential.parity);
	}, 300000);

	test('NONE ignores the option', async () => {
		const reader = new DemoReader();
		let deaths = 0;
		reader.gameEvents.on('player_death', () => deaths++);
		expect(await reader.parseDemo(demoPath, { entities: EntityMode.NONE, pipeline: true })).toEqual({
			status: 'complete'
		});
		expect(deaths).toBeGreaterThan(0);
	}, 300000);

	test('pause is not available while a pipelined parse runs', async () => {
		const reader = new DemoReader();
		let pause: Promise<unknown> | undefined;
		reader.once('tickend', () => {
			pause = reader.pause().then(
				() => undefined,
				(error: unknown) => error
			);
			reader.cancel();
		});
		expect(await reader.parseDemo(demoPath, { entities: EntityMode.ALL, pipeline: true })).toEqual({
			status: 'cancelled'
		});
		expect(await pause).toEqual(new Error('Pause and seeking are not available with the pipeline option'));
	}, 300000);

	test('a worker decode failure fails the parse once the packets before it are delivered', async () => {
		const reader = new DemoReader();
		let created = 0;
		reader.on('entitycreated', () => created++);
		const workerUrl = new URL('../helpers/failingEntityWorker.ts', import.meta.url);
		await expect(reader.parseDemo(demoPath, { entities: EntityMode.ALL, pipeline: { workerUrl } })).rejects.toThrow(
			'simulated entity decode failure'
		);
		// The failure is at the first entity packet: nothing from it may be delivered.
		expect(created).toBe(0);
	}, 300000);
});
