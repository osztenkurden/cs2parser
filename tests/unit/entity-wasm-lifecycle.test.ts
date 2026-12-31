import { describe, expect, test } from 'bun:test';
import type { ClassInfo } from '../../src/parser/entities/classInfo.js';
import {
	constructorFieldHelper,
	Decoders,
	Field,
	FieldTypeEnum,
	type Decoder,
	type PropInfo,
	type SerializerN
} from '../../src/parser/entities/constructorFields.js';
import {
	applyEntityRecords,
	applyPropUpdate,
	EntityParser,
	recordPlans,
	type RecordTarget
} from '../../src/parser/entities/entityParser.js';
import { LazyMirror } from '../../src/parser/entities/lazyBytes.js';
import { fillHuffmanTables } from '../../src/parser/entities/fieldPaths.js';
import { RecordWriter } from '../../src/parser/entities/entityRecords.js';
import type { CSVCMsg_PacketEntities } from '../../src/ts-proto/netmessages.js';

/**
 * Random entity packets through the WASM decoder and through the JS reference decoder. Creates,
 * refreshes, deletes, baselines, polymorphic pointers, byte vectors and truncated packets all have
 * to leave the same properties, events and errors.
 */

const short = new Uint16Array(256);
const long = new Uint16Array(131072);
fillHuffmanTables(short, long);
/** Field-path operation → [code bits, length]. */
const codes = new Map<number, [number, number]>();
for (const [table, size] of [
	[short, 256],
	[long, 131072]
] as const)
	for (let bits = size - 1; bits >= 0; bits--) {
		const entry = table[bits]!;
		const length = entry >>> 6;
		if (entry && bits < 2 ** length) codes.set(entry & 63, [bits, length]);
	}

class Bits {
	readonly bits: number[] = [];
	write(value: number, count: number) {
		for (let i = 0; i < count; i++) this.bits.push(Math.floor(value / 2 ** i) & 1);
		return this;
	}
	op(symbol: number) {
		return this.write(...codes.get(symbol)!);
	}
	varint(value: number) {
		for (; value >= 128; value = Math.floor(value / 128)) this.write((value & 127) | 128, 8);
		return this.write(value, 8);
	}
	signed(value: number) {
		return this.varint(((value << 1) ^ (value >> 31)) >>> 0);
	}
	ubit(value: number) {
		if (value < 16) return this.write(value, 6);
		if (value < 256) return this.write((value & 15) | 16, 6).write(value >>> 4, 4);
		return this.write((value & 15) | 32, 6).write(value >>> 4, 8);
	}
	fpvar(value: number) {
		if (value < 4) return this.write(1, 1).write(value, 2);
		if (value < 16) return this.write(2, 2).write(value, 4);
		return this.write(4, 3).write(value, 10);
	}
	append(other: Bits) {
		for (const bit of other.bits) this.bits.push(bit);
		return this;
	}
	bytes(length = this.bits.length) {
		const out = new Uint8Array(Math.ceil(length / 8));
		for (let i = 0; i < length; i++) out[i >>> 3]! |= this.bits[i]! << (i & 7);
		return out;
	}
}

/** Encode the way from one field path to the next, using sibling steps where the game would. */
const step = (out: Bits, from: number[], to: number[]) => {
	const last = from.length - 1;
	const sameParent = from.length === to.length && from.slice(0, -1).every((slot, i) => slot === to[i]);
	const delta = to[last]! - from[last]!;
	if (sameParent && delta >= 1 && delta <= 4) return void out.op(delta - 1);
	if (sameParent && delta >= 5) return void out.op(4).fpvar(delta - 5);
	// Any other move: pop, then a signed delta per level; or deltas for all levels, then a push.
	if (to.length > from.length) {
		out.op(26);
		for (let i = 0; i <= last; i++) out.write(1, 1).signed(to[i]! - from[i]! - 1);
		out.ubit(to.length - from.length);
		for (const slot of to.slice(from.length)) out.fpvar(slot);
		return;
	}
	if (to.length < from.length) out.op(35).fpvar(from.length - to.length);
	else out.op(36);
	for (let i = 0; i < to.length; i++) {
		if (to[i] === from[i]) out.write(0, 1);
		else out.write(1, 1).signed(to[i]! - from[i]!);
	}
};

const value = (name: string, decoder: Decoder) => new Field(FieldTypeEnum.Value, { name, decoder, prop_id: 0 });
const vector = (varName: string, elementBaseType: string, decoder: Decoder) =>
	new Field(FieldTypeEnum.Vector, {
		field_enum: value(varName, decoder),
		decoder: Decoders.UnsignedDecoder,
		varName,
		elementBaseType
	} as never);
const pointer = (serializer: SerializerN) =>
	new Field(FieldTypeEnum.Pointer, { serializer, decoder: Decoders.BooleanDecoder } as never);

type Write = { path: number[]; value: (out: Bits) => void };

/** Three classes: byte vectors, a polymorphic pointer, and plain values. */
const schema = () => {
	const names: Record<number, string> = {},
		decoders: Record<number, Decoder> = {},
		infos: Record<number, PropInfo> = {},
		id = { id: 0 };
	const base = { name: 'Mode', fields: [] };
	const noop = { name: 'Mode_Noop', fields: [value('m_flA', Decoders.NoscaleDecoder)] };
	const deathmatch = {
		name: 'Mode_DM',
		fields: [value('m_sWeapon', Decoders.StringDecoder), value('m_iB', Decoders.SignedDecoder)]
	};
	const definitions: [string, Field[]][] = [
		[
			'CCSPlayerPawn',
			[
				value('m_iHealth', Decoders.SignedDecoder),
				vector('m_pose', 'uint8', Decoders.Fixed8UnsignedDecoder),
				pointer({ name: 'Services', fields: [vector('m_timing', 'uint8', Decoders.UnsignedDecoder)] }),
				vector('m_ammo', 'uint16', Decoders.UnsignedDecoder),
				value('m_iTeamNum', Decoders.UnsignedDecoder)
			]
		],
		[
			'CCSGameRulesProxy',
			[
				new Field(FieldTypeEnum.Pointer, {
					serializer: base,
					decoder: Decoders.PolymorphicPointerDecoder,
					variants: [base, noop, deathmatch]
				} as never),
				value('m_iRound', Decoders.UnsignedDecoder)
			]
		],
		['CWorld', [value('m_name', Decoders.StringDecoder), value('m_id64', Decoders.Unsigned64Decoder)]]
	];
	const classes = definitions.map(([name, fields], class_id) => {
		constructorFieldHelper.traverseFields(fields, name, names, id, decoders, infos);
		return { class_id, name, serializer: { name, fields } };
	});
	return {
		classes,
		classIdBits: 2,
		propIdToName: names,
		propIdToDecoder: decoders,
		propIdToInfo: infos,
		propNameById: Object.values(names),
		propInfoById: Object.values(infos)
	} as ClassInfo;
};

const random = (seed: number) => (n: number) => {
	seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
	return (seed >>> 4) % n;
};

const text = (out: Bits, r: (n: number) => number) => {
	for (let n = r(4); n > 0; n--) out.write(97 + r(26), 8);
	out.write(0, 8);
};

/** Random writes for a class; `mode` is the polymorphic type active before them. */
const writesFor = (classId: number, r: (n: number) => number, mode: { type: number }): Write[] => {
	const writes: Write[] = [];
	const add = (path: number[], write: (out: Bits) => void) => writes.push({ path, value: write });
	if (classId === 0) {
		if (r(2)) add([0], out => out.signed(r(200) - 100));
		for (const [path, fixed] of [
			[[1], true],
			[[2, 0], false]
		] as const) {
			// Lengths around the growth, truncation and 240-byte limits.
			if (r(3) === 0) {
				const length = [0, 1, 5, 31, 33, 100, 239, 240, 241, 300][r(10)]!;
				add([...path], out => out.varint(length));
			}
			let index = r(3) ? r(8) : r(260);
			for (let n = r(12); n > 0; n--, index += 1 + (r(4) ? 0 : r(20))) {
				const byte = r(256);
				add([...path, index], out => (fixed ? out.write(byte, 8) : out.varint(r(3) ? byte : byte + 512)));
			}
		}
		if (r(3) === 0) for (let i = 0; i < r(4); i++) add([3, i], out => out.varint(r(70000)));
		if (r(2)) add([4], out => out.varint(r(4)));
	} else if (classId === 1) {
		if (r(3) === 0) {
			const type = r(4) - 1;
			mode.type = type;
			add([0], out => (type < 0 ? out.write(0, 1) : out.write(1, 1).ubit(type)));
		}
		if (mode.type === 1 && r(2)) add([0, 0], out => out.write(r(2 ** 30), 32));
		if (mode.type === 2 && r(2)) add([0, 0], out => text(out, r));
		if (mode.type === 2 && r(2)) add([0, 1], out => out.signed(r(1000) - 500));
		if (r(2)) add([1], out => out.varint(r(100)));
	} else {
		if (r(2)) add([0], out => text(out, r));
		if (r(2)) add([1], out => out.varint(r(2 ** 27)));
	}
	return writes;
};

const encode = (writes: Write[]) => {
	const out = new Bits();
	let at = [-1];
	for (const { path } of writes) {
		step(out, at, path);
		at = path;
	}
	out.op(39);
	for (const write of writes) write.value(out);
	return out;
};

const reader = (wasm: boolean, records: RecordWriter | null = null) => {
	const events: unknown[] = [];
	const info = schema();
	const parser = new EntityParser(info, (name, ...data) => void events.push([name, structuredClone(data[0])]));
	parser.directEntities = [];
	parser.directPropInfoById = info.propInfoById;
	parser.records = records;
	parser.onLifecycleUpdate = id => events.push(['lifecycle', id]);
	// Null marks WASM as unavailable, which leaves the JS reference path.
	if (!wasm) (parser as unknown as { wasm: null }).wasm = null;
	return { parser, events };
};

/** The message as it lies in a network packet: protobuf fields in any order, at any bit. */
const inPacket = (message: CSVCMsg_PacketEntities, r: (n: number) => number) => {
	const bytes = (field: number, body: Uint8Array) => {
		const out = new Bits().varint(field * 8 + 2).varint(body.length);
		for (const byte of body) out.write(byte, 8);
		return out;
	};
	const number = (field: number, value: number) => new Bits().varint(field * 8).varint(value);
	const fields = [
		number(1, r(5000)),
		number(2, message.updated_entries!),
		number(12, r(2 ** 31)),
		bytes(7, message.entity_data!),
		bytes(13, Uint8Array.of(1, 2, 3))
	];
	const bit = r(40);
	const packed = new Bits();
	for (let i = 0; i < bit; i++) packed.write(r(2), 1);
	const from = packed.bits.length;
	while (fields.length) packed.append(fields.splice(r(fields.length), 1)[0]!);
	const length = (packed.bits.length - from) / 8;
	for (let i = r(20); i > 0; i--) packed.write(r(2), 1);
	return { data: packed.bytes(), bit, length };
};

const attempt = (run: () => unknown) => {
	try {
		return { result: run() };
	} catch (error) {
		return { error: String(error) };
	}
};

/** Random packets over a changing set of entities; with `truncate` the last one is cut in half. */
function* randomPackets(r: (n: number) => number, count: number, truncate: boolean) {
	const live = new Map<number, { classId: number; serial: number; mode: { type: number } }>();
	let baselines: Uint8Array[] = [];
	let baselineModes: number[] = [];
	const rebuild = () => {
		baselineModes = [-1, -1, -1];
		baselines = [0, 1, 2].flatMap(classId => {
			const mode = { type: -1 };
			const encoded = encode(writesFor(classId, r, mode)).bytes();
			baselineModes[classId] = mode.type;
			return [encoded];
		});
		// Class 2 sometimes has no baseline.
		if (r(2)) baselines.length = 2;
	};
	rebuild();
	for (let packet = 0; packet < count; packet++) {
		if (r(25) === 0) rebuild();
		const out = new Bits();
		let entries = 0;
		let previous = -1;
		for (let id = r(3); id < 24; id += 1 + r(r(6) ? 3 : 20)) {
			const known = live.get(id);
			const action = r(12);
			if (!known && action > 5) continue;
			out.ubit(id - previous - 1);
			previous = id;
			entries++;
			if (known && action === 0) {
				out.write(3, 2);
				live.delete(id);
			} else if (!known || action === 1) {
				// A create of a live entity refreshes it when class and serial match.
				const again = known && r(2) === 1;
				const classId = again ? known.classId : r(3);
				const serial = again ? known.serial : r(1000);
				const mode = { type: baselines[classId] ? baselineModes[classId]! : -1 };
				out.write(2, 2).write(classId, 2).write(serial, 17).varint(r(300));
				out.append(encode(writesFor(classId, r, mode)));
				live.set(id, { classId, serial, mode });
			} else if (action === 2) out.write(1, 2);
			else out.write(0, 2).append(encode(writesFor(known.classId, r, known.mode)));
		}
		const truncated = truncate && packet === count - 1;
		const message = {
			entity_data: out.bytes(truncated ? Math.floor(out.bits.length / 2) : undefined),
			updated_entries: entries
		} as CSVCMsg_PacketEntities;
		yield { packet, message, baselines };
	}
}

describe('entity lifecycle in WASM', () => {
	test.each(Array.from({ length: 60 }, (_, seed) => seed))(
		'matches the JS decoder on random packets (seed %d)',
		seed => {
			const r = random(seed * 7919 + 1);
			const js = reader(false);
			const wasm = reader(true);
			const held: [unknown, unknown][] = [];
			const decodedInWasm = { decode: 0, decodeAt: 0 };
			for (const { packet, message, baselines } of randomPackets(r, 120, seed % 3 === 0)) {
				const expected = attempt(() => js.parser.parseEntityPacket(message, baselines));
				const decoder = (
					wasm.parser as unknown as { wasm?: Record<'decode' | 'decodeAt', (...args: unknown[]) => number> }
				).wasm;
				if (decoder && !Object.hasOwn(decoder, 'decode')) {
					for (const method of ['decode', 'decodeAt'] as const) {
						const decode = decoder[method].bind(decoder);
						decoder[method] = (...args) => {
							const count = decode(...args);
							if (count >= 0) decodedInWasm[method]++;
							return count;
						};
					}
				}
				const actual = attempt(() => {
					if (r(4) === 0) return wasm.parser.parseEntityPacket(message, baselines);
					const { data, bit, length } = inPacket(message, r);
					// A message WASM rejects must leave nothing behind for the ordinary path.
					if (wasm.parser.parseEntityMessage(data, bit, length, baselines))
						return message.updated_entries! > 0;
					return wasm.parser.parseEntityPacket(message, baselines);
				});
				expect(actual).toEqual(expected);
				expect(wasm.events).toEqual(js.events);
				js.events.length = wasm.events.length = 0;
				const jsEntities = js.parser.directEntities!;
				const wasmEntities = wasm.parser.directEntities!;
				expect(wasmEntities.map((e, id) => (e ? id : -1))).toEqual(jsEntities.map((e, id) => (e ? id : -1)));
				// Hold bags without reading them; some are read after their entity was replaced.
				const id = r(24);
				if (jsEntities[id]) held.push([jsEntities[id].properties, wasmEntities[id]!.properties]);
				const compare = (a: object, b: object) => {
					expect(Object.keys(b)).toEqual(Object.keys(a));
					expect({ ...b }).toStrictEqual({ ...a });
				};
				if (r(3) === 0 && jsEntities[r(24)]) {
					const at = jsEntities.findIndex(Boolean);
					compare(jsEntities[at]!.properties, wasmEntities[at]!.properties);
				}
				if (held.length > 6) compare(...(held.splice(r(held.length), 1)[0] as [object, object]));
				if (packet % 40 === 39 || expected.error)
					for (const [i, entity] of jsEntities.entries())
						if (entity) compare(entity.properties, wasmEntities[i]!.properties);
				if (expected.error) break;
			}
			wasm.parser.release();
			for (const [a, b] of held) expect({ ...(b as object) }).toStrictEqual({ ...(a as object) });
			expect(decodedInWasm.decode).toBeGreaterThan(10);
			expect(decodedInWasm.decodeAt).toBeGreaterThan(40);
		}
	);

	test('a re-created entity starts without an active polymorphic type', () => {
		for (const wasm of [false, true]) {
			const { parser } = reader(wasm);
			const packet = (control: number, writes: Write[]) => {
				const out = new Bits().ubit(0).write(control, 2);
				if (control === 2) out.write(1, 2).write(5, 17).varint(0);
				return {
					entity_data: out.append(encode(writes)).bytes(),
					updated_entries: 1
				} as CSVCMsg_PacketEntities;
			};
			const select = { path: [0], value: (out: Bits) => out.write(1, 1).ubit(2) };
			const below = { path: [0, 1], value: (out: Bits) => out.signed(7) };
			parser.parseEntityPacket(packet(2, [select]), []);
			parser.parseEntityPacket(packet(0, [below]), []);
			expect(parser.directEntities![0]!.properties).toEqual({ 'CCSGameRulesProxy.Mode_DM.m_iB': 7 });
			parser.parseEntityPacket(packet(2, []), []);
			expect(() => parser.parseEntityPacket(packet(0, [below]), [])).toThrow('without an active type');
		}
	});

	test.each(Array.from({ length: 60 }, (_, seed) => seed))(
		'pipeline records rebuild the JS decoder state (seed %d)',
		seed => {
			const r = random(seed * 104729 + 7);
			const js = reader(false);
			const writer = new RecordWriter();
			const worker = reader(true, writer);
			const info = schema();
			const events: [string, unknown][] = [];
			const target: RecordTarget = {
				entities: [],
				plans: recordPlans(info.propInfoById),
				classes: info.classes,
				onLifecycleUpdate: id => events.push(['lifecycle', id]),
				lazy: new LazyMirror(applyPropUpdate)
			};
			const held: [object, object][] = [];
			const compare = (a: object, b: object) => {
				expect(Object.keys(b)).toEqual(Object.keys(a));
				expect({ ...b }).toStrictEqual({ ...a });
			};
			let jobs: (() => unknown)[] = [];
			let batches = 0;
			const apply = () => {
				const records = writer.take();
				const cursor = { int: 0, float: 0, log: 0 };
				expect(records.jobEnds).toHaveLength(jobs.length);
				jobs.forEach((decodeInJs, job) => {
					decodeInJs();
					applyEntityRecords(records, cursor, records.jobEnds[job]!, target, events);
					// Creates and deletes queue events while lifecycle updates call back at once.
					const split = (list: unknown[]) => [
						list.filter(event => (event as string[])[0] === 'lifecycle'),
						list.filter(event => (event as string[])[0] !== 'lifecycle')
					];
					expect(split(events)).toEqual(split(js.events));
					js.events.length = events.length = 0;
					const expected = js.parser.directEntities!;
					expect(target.entities.map((e, id) => (e ? id : -1))).toEqual(
						expected.map((e, id) => (e ? id : -1))
					);
					// Reading takes a vector over from the mirror at a random point of its life.
					const id = r(24);
					if (expected[id]) {
						if (r(3) === 0) compare(expected[id].properties, target.entities[id]!.properties);
						else held.push([expected[id].properties, target.entities[id]!.properties]);
					}
					if (held.length > 6) compare(...held.splice(r(held.length), 1)[0]!);
				});
				for (const [id, entity] of js.parser.directEntities!.entries())
					if (entity && (batches % 4 === 3 || r(5) === 0))
						compare(entity.properties, target.entities[id]!.properties);
				jobs = [];
				batches++;
				// Half of the batches reuse the buffers, as the pipeline does.
				if (r(2)) writer.recycle(records);
			};
			for (const { message, baselines } of randomPackets(r, 160, false)) {
				const { data, bit, length } = inPacket(message, r);
				// Snapshot validation always decodes in JS: a stand-in for packets WASM rejects.
				const route = r(6);
				if (route < 2) worker.parser.parseEntityPacket(message, baselines, route === 0);
				else if (!worker.parser.parseEntityMessage(data, bit, length, baselines))
					worker.parser.parseEntityPacket(message, baselines);
				writer.endJob();
				jobs.push(() => js.parser.parseEntityPacket(message, baselines));
				if (r(12) === 0) apply();
			}
			apply();
			target.lazy.releaseAll();
			for (const [a, b] of held) compare(a, b);
		}
	);
});
