import { expect, test } from 'bun:test';
import { Readable } from 'node:stream';
import { DemoReader, EntityMode, HttpBroadcastReader } from '../../src/index.js';
import { CDemoPacket, EDemoCommands } from '../../src/ts-proto/demo.js';
import { checkpointDemo } from '../helpers/checkpointDemo.js';
import { chunkedDemo } from '../helpers/parity.js';
import { buildFragment, type BroadcastCommand } from './broadcast/helpers.js';

for (const input of ['bytes', 'Node stream', 'chunked Web stream'] as const) {
	test(`${input}: tick observers see creation and deletion only within their own tick`, async () => {
		const bytes = checkpointDemo();
		const reader = new DemoReader({ entities: EntityMode.GAMEPLAY });
		const starts: [number, boolean][] = [];
		const ends: [number, boolean][] = [];
		reader.on('tickstart', tick => starts.push([tick, reader.entities[1] !== undefined]));
		reader.on('tickend', tick => ends.push([tick, reader.entities[1] !== undefined]));
		const source =
			input === 'bytes' ? bytes : input === 'Node stream' ? Readable.from([bytes]) : chunkedDemo(bytes, 7);
		expect(await reader.parseDemo(source)).toEqual({ status: 'complete' });
		expect(starts).toEqual([
			[0, false],
			[1, true],
			[10, true],
			[11, true],
			[15, true],
			[20, true],
			[40, false],
			[41, true],
			[42, true]
		]);
		expect(ends).toEqual([
			[0, true],
			[1, true],
			[10, true],
			[11, true],
			[15, true],
			[20, false],
			[40, true],
			[41, true],
			[42, true]
		]);
	});
}

/** The uncompressed frames of a test demo as broadcast commands, split into signup and gameplay. */
function broadcastCommands(demo: Uint8Array) {
	const signup: BroadcastCommand[] = [];
	const gameplay: BroadcastCommand[] = [];
	let offset = 16;
	const varint = () => {
		let value = 0;
		for (let shift = 0; ; shift += 7) {
			const byte = demo[offset++]!;
			value |= (byte & 127) << shift;
			if (byte < 128) return value >>> 0;
		}
	};
	while (offset < demo.length) {
		const cmd = varint();
		const tick = varint();
		if (cmd === EDemoCommands.DEM_Stop) break;
		const size = varint();
		const frame = demo.subarray(offset, (offset += size));
		// Broadcasts send the packet's bit-stream without its CDemoPacket envelope.
		const payload = cmd === EDemoCommands.DEM_Packet ? CDemoPacket.decode(frame).data! : frame;
		if (tick === 0xffffffff) signup.push({ cmd, tick: 0, payload });
		else gameplay.push({ cmd, tick, payload });
	}
	return { signup, gameplay };
}

for (const split of ['one fragment', 'a fragment per command'] as const) {
	test(`HTTP broadcast, ${split}: tick observers see the same state as in a demo`, async () => {
		const { signup, gameplay } = broadcastCommands(checkpointDemo());
		const [full, ...deltas] =
			split === 'one fragment'
				? [buildFragment(gameplay, true)]
				: [...gameplay.map(command => buildFragment([command])), buildFragment([], true)];
		const files: Record<string, Uint8Array> = { '0/start': buildFragment(signup), '1/full': full! };
		deltas.forEach((data, i) => (files[`${i + 1}/delta`] = data));

		const parser = new DemoReader({ entities: EntityMode.GAMEPLAY });
		const starts: [number, boolean][] = [];
		const ends: [number, boolean][] = [];
		parser.on('tickstart', tick => starts.push([tick, parser.entities[1] !== undefined]));
		parser.on('tickend', tick => ends.push([tick, parser.entities[1] !== undefined]));
		const reader = new HttpBroadcastReader(parser, 'https://unused.invalid/', {
			deltaThrottle: 0,
			fetcher: {
				json: async <T>() =>
					({ tick: 0, rtdelay: 0, rcvage: 0, fragment: 1, signup_fragment: 0, tps: 64, protocol: 5 }) as T,
				bytes: async path => (files[path] ? { ok: true, data: files[path] } : { ok: false, status: 404 })
			}
		});
		const started = await reader.start();
		expect(started.status === 'ready' ? await reader.run() : started).toEqual({ status: 'complete' });
		expect(starts).toEqual([
			[0, false],
			[1, true],
			[10, true],
			[11, true],
			[15, true],
			[20, true],
			[40, false],
			[41, true]
		]);
		expect(ends).toEqual([
			[0, true],
			[1, true],
			[10, true],
			[11, true],
			[15, true],
			[20, false],
			[40, true],
			[41, true]
		]);
	});
}
