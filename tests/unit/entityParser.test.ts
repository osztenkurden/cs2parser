import { describe, expect, spyOn, test } from 'bun:test';
import { applyPropUpdate, EntityParser } from '../../src/parser/entities/entityParser.js';
import { EntityWasm } from '../../src/parser/entities/entityWasm.js';
import {
	constructorFieldHelper,
	Decoders,
	Field,
	FieldTypeEnum,
	type Decoder,
	type PropInfo
} from '../../src/parser/entities/constructorFields.js';
import type { ClassInfo } from '../../src/parser/entities/classInfo.js';
import type { FieldPath } from '../../src/parser/entities/fieldPathOps.js';
import { BitBuffer } from '../../src/parser/ubitreader.js';
import { getQuantalizedFloat } from '../../src/parser/entities/quantizedFloat.js';

const bits = (...parts: [number, number][]): Uint8Array => {
	const length = parts.reduce((n, [, width]) => n + width, 0);
	const out = new Uint8Array(Math.ceil(length / 8));
	let offset = 0;
	for (const [value, width] of parts) {
		for (let i = 0; i < width; i++, offset++) out[offset >>> 3]! |= ((value >>> i) & 1) << (offset & 7);
	}
	return out;
};

const path = (...slots: number[]): FieldPath => ({
	path: [...slots, ...new Array(7 - slots.length).fill(0)] as FieldPath['path'],
	last: slots.length - 1
});

const valueField = (name: string, decoder: Decoder) => new Field(FieldTypeEnum.Value, { name, decoder, prop_id: 0 });

const setup = (fields: Field[], direct: boolean, className = 'CWeaponTest') => {
	const propIdToName: Record<number, string> = {};
	const propIdToDecoder: Record<number, Decoder> = {};
	const propIdToInfo: Record<number, PropInfo> = {};
	constructorFieldHelper.traverseFields(fields, className, propIdToName, { id: 0 }, propIdToDecoder, propIdToInfo);
	const classInfo: ClassInfo = {
		classes: [{ class_id: 0, name: className, serializer: { name: className, fields } }],
		classIdBits: 1,
		propIdToName,
		propIdToDecoder,
		propIdToInfo,
		propNameById: Object.values(propIdToName),
		propInfoById: Object.values(propIdToInfo)
	};
	const events: [string, unknown][] = [];
	const parser = new EntityParser(classInfo, (name, ...data) => {
		events.push([name, data[0]]);
	});
	if (direct) {
		parser.directEntities = [];
		parser.directPropInfoById = classInfo.propInfoById;
	}
	const create = (baselines: Uint8Array[] = []) => {
		parser.createEntity(new BitBuffer(bits([0, 1], [0, 17], [0, 8])), 7, baselines);
	};
	const write = (fp: FieldPath, index: number) => parser.writeFp(fp, index, classInfo.classes[0]!.serializer);
	return { parser, classInfo, events, create, write };
};

describe('EntityParser value consumers', () => {
	test.each([false, true])('preserves scalar values and ignores pointer values (direct=%s)', direct => {
		const { parser, create, events, write } = setup(
			[
				valueField('name', Decoders.StringDecoder),
				new Field(FieldTypeEnum.Pointer, {
					decoder: Decoders.StringDecoder,
					serializer: { name: 'Child', fields: [] }
				})
			],
			direct
		);
		create();
		write(path(0), 0);
		write(path(1), 1);
		const reader = new BitBuffer(Uint8Array.of(0x61, 0, 0x62, 0, 0xac));
		const readString = reader.readString.bind(reader);
		let calls = 0;
		reader.readString = () => {
			calls++;
			return readString();
		};
		expect(parser.decodeEntityUpdate(reader, 7, 2)).toBe(2);
		expect(calls).toBe(1);
		expect(reader.ReadByte()).toBe(0xac);
		if (direct) {
			expect(parser.directEntities![7]!.properties).toEqual({ 'CWeaponTest.name': 'a' });
			expect(events.map(([name]) => name)).toEqual(['entitycreated']);
		} else {
			expect(events[1]).toEqual([
				'entityupdated',
				{ entityId: 7, propId: 0, value: 'a', arrayIndex: undefined, isResize: undefined }
			]);
			expect(events).toHaveLength(2);
		}
	});

	test.each(['missing metadata', 'missing entity', 'unnamed event property'])('skips a string with %s', mode => {
		const { parser, classInfo, create, events, write } = setup(
			[valueField('name', Decoders.StringDecoder)],
			mode !== 'unnamed event property'
		);
		if (mode === 'missing metadata') classInfo.propInfoById[0] = undefined;
		if (mode === 'missing entity') parser.onlyGameRules = true;
		if (mode === 'unnamed event property') classInfo.propNameById[0] = undefined;
		create();
		write(path(0), 0);
		const reader = new BitBuffer(Uint8Array.of(0x61, 0, 0xac));
		reader.readString = () => {
			throw new Error('Unused value was materialized');
		};
		parser.decodeEntityUpdate(reader, 7, 1);
		expect(reader.ReadByte()).toBe(0xac);
		expect(events.map(([name]) => name)).toEqual(['entitycreated']);
		if (mode === 'missing metadata') expect(parser.directEntities![7]!.properties).toEqual({});
		if (mode === 'missing entity') expect(parser.directEntities![7]).toBeUndefined();
	});

	test('ONLY_GAME_RULES still decodes the game-rules entity', () => {
		const { parser, create, write } = setup(
			[valueField('name', Decoders.StringDecoder)],
			true,
			'CCSGameRulesProxy'
		);
		parser.onlyGameRules = true;
		create();
		write(path(0), 0);
		parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(0x61, 0)), 7, 1);
		expect(parser.directEntities![7]!.properties).toEqual({ 'CCSGameRulesProxy.name': 'a' });
	});

	test.each([false, true])('preserves resizes and nested container values (direct=%s)', direct => {
		const fields = [
			new Field(FieldTypeEnum.Vector, {
				field_enum: valueField('name', Decoders.StringDecoder),
				decoder: Decoders.UnsignedDecoder,
				varName: 'names'
			}),
			new Field(FieldTypeEnum.Array, {
				field_enum: valueField('id', Decoders.Fixed64Decoder),
				length: 2,
				varName: 'ids',
				elementBaseType: 'ResourceId_t'
			}),
			new Field(FieldTypeEnum.Vector, {
				field_enum: new Field(FieldTypeEnum.Serializer, {
					serializer: { name: 'Child', fields: [valueField('label', Decoders.StringDecoder)] }
				}),
				decoder: Decoders.UnsignedDecoder,
				varName: 'objects'
			})
		];
		const { parser, create, events, write } = setup(fields, direct);
		create();
		for (const [i, fp] of [path(0), path(0, 1), path(1, 0), path(2, 0, 0)].entries()) write(fp, i);
		const reader = new BitBuffer(Uint8Array.of(3, 0x61, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0x62, 0, 0xac));
		parser.decodeEntityUpdate(reader, 7, 4);
		expect(reader.ReadByte()).toBe(0xac);
		if (direct) {
			const props = parser.directEntities![7]!.properties;
			expect(props['CWeaponTest.names']).toEqual([, 'a', ,]);
			expect(props['CWeaponTest.ids']).toEqual(BigUint64Array.of(5n, 0n));
			expect(props['CWeaponTest.objects']).toEqual([{ label: 'b' }]);
			expect(events).toHaveLength(1);
		} else {
			expect(events.slice(1)).toEqual([
				['entityupdated', { entityId: 7, propId: 0, value: 3, arrayIndex: undefined, isResize: true }],
				['entityupdated', { entityId: 7, propId: 0, value: 'a', arrayIndex: 1, isResize: undefined }],
				['entityupdated', { entityId: 7, propId: 1, value: 5n, arrayIndex: 0, isResize: undefined }],
				['entityupdated', { entityId: 7, propId: 3, value: 'b', arrayIndex: 0, isResize: undefined }]
			]);
		}
	});
});

describe('serializer vector lengths', () => {
	test.each(['direct', 'events', 'wasm'])('shrinks, clears and regrows object vectors (%s)', mode => {
		const { parser, classInfo, create, write, events } = setup(
			[
				new Field(FieldTypeEnum.Vector, {
					varName: 'attributes',
					decoder: Decoders.UnsignedDecoder,
					field_enum: new Field(FieldTypeEnum.Serializer, {
						serializer: { name: 'Attribute', fields: [valueField('id', Decoders.UnsignedDecoder)] }
					})
				})
			],
			mode !== 'events'
		);
		create();
		const props = parser.directEntities?.[7]?.properties ?? {};
		const flush = () => {
			for (const [name, data] of events.splice(0)) {
				if (name !== 'entityupdated') continue;
				const update = data as { propId: number; value: unknown; arrayIndex?: number; isResize?: boolean };
				applyPropUpdate(
					props,
					classInfo.propInfoById[update.propId]!,
					update.value,
					update.arrayIndex ?? -1,
					!!update.isResize
				);
			}
		};
		const element = (index: number, id: number) => {
			write(path(0, index, 0), 0);
			parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(id)), 7, 1);
			flush();
		};
		const resize = (length: number) => {
			if (mode === 'wasm') {
				const decode = spyOn(EntityWasm.prototype, 'decode');
				try {
					// Entity 7, delta update, PlusOne + Finish, unsigned vector length.
					parser.parseEntityPacket(
						{
							entity_data: bits([7, 6], [0, 2], [2, 3], [length, 8]),
							updated_entries: 1,
							alternate_baselines: [],
							cmd_recv_status: []
						},
						[]
					);
					expect(decode.mock.results[0]?.value).toBe(1);
				} finally {
					decode.mockRestore();
				}
			} else {
				write(path(0), 0);
				parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(length)), 7, 1);
			}
			flush();
		};
		resize(3);
		expect(props['CWeaponTest.attributes']).toHaveLength(3);
		element(0, 10);
		element(1, 20);
		element(2, 30);
		const original = props['CWeaponTest.attributes'];
		resize(1);
		expect(props['CWeaponTest.attributes']).toBe(original);
		expect(props['CWeaponTest.attributes']).toEqual([{ id: 10 }]);
		resize(3);
		expect(props['CWeaponTest.attributes']).toEqual([{ id: 10 }, , ,]);
		element(2, 40);
		expect(props['CWeaponTest.attributes']).toEqual([{ id: 10 }, , { id: 40 }]);
		resize(0);
		expect(props['CWeaponTest.attributes']).toEqual([]);
	});

	test('resizes vectors of empty serializers', () => {
		const { parser, create, write } = setup(
			[
				new Field(FieldTypeEnum.Vector, {
					varName: 'objects',
					decoder: Decoders.UnsignedDecoder,
					field_enum: new Field(FieldTypeEnum.Serializer, { serializer: { name: 'Empty', fields: [] } })
				})
			],
			true
		);
		create();
		write(path(0), 0);
		parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(2)), 7, 1);
		expect(parser.directEntities![7]!.properties['CWeaponTest.objects']).toHaveLength(2);
	});
});

describe('EntityParser baselines', () => {
	// Huffman PlusOne (0), then Finish (1, 0): one update to the first field.
	const firstFieldPath: [number, number] = [2, 3];

	test('applies a baseline to a retained entity', () => {
		const { parser, create } = setup([valueField('name', Decoders.StringDecoder)], true);
		create([bits(firstFieldPath, [0x61, 8], [0, 8])]);
		expect(parser.directEntities![7]!.properties).toEqual({ 'CWeaponTest.name': 'a' });
	});

	test('still validates unsupported values in an ignored entity baseline', () => {
		const { parser, create } = setup([valueField('transform', Decoders.CTransformDecoder)], true);
		parser.onlyGameRules = true;
		expect(() => create([bits(firstFieldPath)])).toThrow('CTransform decoding is not implemented');
	});

	test('still validates field paths in an ignored entity baseline', () => {
		const { parser, create } = setup([], true);
		parser.onlyGameRules = true;
		expect(() => create([bits(firstFieldPath)])).toThrow('Noo field');
	});

	test.each([false, true])('rejects truncated baseline values (ignored=%s)', ignored => {
		const { parser, create } = setup([valueField('name', Decoders.StringDecoder)], true);
		parser.onlyGameRules = ignored;
		expect(() => create([bits(firstFieldPath, [0x61, 8])])).toThrow('BitBuffer exhausted');
	});
});

describe('EntityParser update-local container cache', () => {
	const vector = () =>
		new Field(FieldTypeEnum.Vector, {
			field_enum: valueField('element', Decoders.UnsignedDecoder),
			decoder: Decoders.UnsignedDecoder,
			varName: 'values',
			elementBaseType: 'uint32'
		});

	test('looks up consecutive elements once, but observes user replacements on the next update', () => {
		const { parser, write, create } = setup([vector()], true);
		create();
		let stored: unknown;
		let reads = 0;
		const props = parser.directEntities![7]!.properties;
		Object.defineProperty(props, 'CWeaponTest.values', {
			get() {
				reads++;
				return stored;
			},
			set(value: unknown) {
				stored = value;
			},
			configurable: true,
			enumerable: true
		});
		for (let i = 0; i < 3; i++) write(path(0, i), i);
		parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(1, 2, 3)), 7, 3);
		expect(reads).toBe(1);
		expect((stored as Uint32Array).subarray(0, 3)).toEqual(Uint32Array.of(1, 2, 3));
		stored = Uint32Array.of(9, 8, 7);
		write(path(0, 2), 0);
		parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(4)), 7, 1);
		expect(reads).toBe(2);
		expect(stored).toEqual(Uint32Array.of(9, 8, 4));
		parser.directEntities![7]!.properties = { 'CWeaponTest.values': Uint32Array.of(5, 6, 7) };
		parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(8)), 7, 1);
		expect(parser.directEntities![7]!.properties['CWeaponTest.values']).toEqual(Uint32Array.of(5, 6, 8));
	});

	test('refreshes the cached typed array after growth, preserving earlier elements', () => {
		const { parser, write, create } = setup([vector()], true);
		create();
		for (const [i, index] of [0, 1, 40, 41].entries()) write(path(0, index), i);
		parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(11, 12, 13, 14)), 7, 4);
		const values = parser.directEntities![7]!.properties['CWeaponTest.values'] as Uint32Array;
		expect(values.length).toBe(64);
		expect([values[0], values[1], values[40], values[41]]).toEqual([11, 12, 13, 14]);
	});

	test('invalidates the cached array for ordered resizes in the same update', () => {
		const { parser, write, create } = setup([vector()], true);
		create();
		const paths = [path(0), path(0, 0), path(0, 1), path(0), path(0, 0), path(0), path(0, 2)];
		paths.forEach((fp, i) => write(fp, i));
		parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(4, 11, 12, 1, 18, 3, 19)), 7, paths.length);
		expect(parser.directEntities![7]!.properties['CWeaponTest.values']).toEqual(Uint32Array.of(18, 0, 19));
	});

	test('shares a container across different serializer leaves without sharing element objects', () => {
		const { parser, write, create } = setup(
			[
				new Field(FieldTypeEnum.Vector, {
					field_enum: new Field(FieldTypeEnum.Serializer, {
						serializer: {
							name: 'Child',
							fields: [valueField('x', Decoders.UnsignedDecoder), valueField('y', Decoders.StringDecoder)]
						}
					}),
					decoder: Decoders.UnsignedDecoder,
					varName: 'objects'
				})
			],
			true
		);
		create();
		[path(0, 1, 0), path(0, 1, 1), path(0, 2, 1)].forEach((fp, i) => write(fp, i));
		parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(7, 0x61, 0, 0x62, 0)), 7, 3);
		const objects = parser.directEntities![7]!.properties['CWeaponTest.objects'] as unknown[];
		expect(objects).toEqual([, { x: 7, y: 'a' }, { y: 'b' }]);
		expect(objects[1]).not.toBe(objects[2]);
	});

	test('invalidates on a scalar replacement of the same property key', () => {
		const { parser, write, create } = setup([vector(), valueField('values', Decoders.BinaryBlockDecoder)], true);
		create();
		[path(0, 0), path(1), path(0, 1)].forEach((fp, i) => write(fp, i));
		parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(11, 2, 20, 21, 23)), 7, 3);
		expect(parser.directEntities![7]!.properties['CWeaponTest.values']).toEqual(Uint8Array.of(20, 23));
	});
});

describe('EntityParser compact updates', () => {
	test('owns reusable records rather than copying or retaining paths, preserving full element indices', () => {
		const { parser, write, create } = setup(
			[
				valueField('scalar', Decoders.UnsignedDecoder),
				new Field(FieldTypeEnum.Vector, {
					field_enum: valueField('element', Decoders.UnsignedDecoder),
					decoder: Decoders.UnsignedDecoder,
					varName: 'values'
				})
			],
			true
		);
		const { updates, arrayIndices } = parser as unknown as {
			updates: { isResize: boolean }[];
			arrayIndices: number[];
		};
		expect(updates).toHaveLength(0);
		const scratch = path(1, 65537);
		write(scratch, 0);
		const first = updates[0]!;
		expect(arrayIndices[0]).toBe(65537);
		expect(first).not.toHaveProperty('path');
		scratch.path[1] = 2;
		expect(arrayIndices[0]).toBe(65537);
		write(path(1), 0);
		expect(updates[0]!.isResize).toBe(true);
		expect(arrayIndices[0]).toBe(-1);
		write(path(0), 0);
		expect(updates[0]!.isResize).toBe(false);
		write(path(1, 65537), 1);
		expect(updates).toHaveLength(2);
		expect(updates[1]).toBe(first);
		create();
		parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(3, 4)), 7, 2);
		const props = parser.directEntities![7]!.properties;
		expect(props['CWeaponTest.scalar']).toBe(3);
		expect((props['CWeaponTest.values'] as number[])[65537]).toBe(4);
		expect((props['CWeaponTest.values'] as number[])[1]).toBeUndefined();
	});

	test('retains the 8192-path limit', () => {
		const { parser, write } = setup([valueField('value', Decoders.UnsignedDecoder)], false);
		const fp = path(0);
		for (let i = 0; i < 8192; i++) write(fp, i);
		expect(() => write(fp, 8192)).toThrow('Too many entity field paths');
		expect((parser as unknown as { updates: unknown[] }).updates).toHaveLength(8192);
	});

	test('does not truncate indices to 16 or 32 bits', () => {
		const { parser, write, create } = setup(
			[
				new Field(FieldTypeEnum.Array, {
					field_enum: valueField('value', Decoders.UnsignedDecoder),
					length: 1,
					varName: 'values'
				})
			],
			true
		);
		create();
		write(path(0, 0x100000001), 0);
		parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(42)), 7, 1);
		const values = parser.directEntities![7]!.properties['CWeaponTest.values'] as number[];
		expect(values[0x100000001]).toBe(42);
		expect(values[1]).toBeUndefined();
	});

	test('plans use class-local metadata when cloned container fields share a leaf name', () => {
		const source = new Field(FieldTypeEnum.Array, {
			field_enum: valueField('reserve', Decoders.UnsignedDecoder),
			length: 2,
			varName: 'ammo',
			elementBaseType: 'int32'
		});
		const a = setup([source.clone()], true, 'CWeaponA');
		const fieldsB = [source.clone()];
		const info = a.classInfo;
		constructorFieldHelper.traverseFields(
			fieldsB,
			'CWeaponB',
			info.propIdToName,
			{ id: 1 },
			info.propIdToDecoder,
			info.propIdToInfo
		);
		info.classes.push({ class_id: 1, name: 'CWeaponB', serializer: { name: 'CWeaponB', fields: fieldsB } });
		info.classIdBits = 2;
		info.propInfoById[1] = info.propIdToInfo[1];
		info.propNameById[1] = info.propIdToName[1];
		const parser = new EntityParser(info, () => {});
		parser.directEntities = [];
		parser.directPropInfoById = info.propInfoById;
		for (const classId of [0, 1, 0, 1]) {
			parser.createEntity(new BitBuffer(bits([classId, 2], [0, 17], [0, 8])), classId + 7, []);
			parser.writeFp(path(0, 1), 0, info.classes[classId]!.serializer);
			parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(10 + classId)), classId + 7, 1);
		}
		expect(parser.directEntities[7]!.properties).toEqual({ 'CWeaponA.ammo': Int32Array.of(0, 10) });
		expect(parser.directEntities[8]!.properties).toEqual({ 'CWeaponB.ammo': Int32Array.of(0, 11) });
	});

	test('separate parser instances own their paths and pending updates', () => {
		const a = setup([valueField('a', Decoders.UnsignedDecoder)], true);
		const b = setup([valueField('b', Decoders.StringDecoder)], true);
		a.create();
		b.create();
		a.write(path(0), 0);
		b.write(path(0), 0);
		b.parser.fieldPath.path[0] = 500;
		expect(a.parser.fieldPath.path[0]).toBe(-1);
		a.parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(42)), 7, 1);
		b.parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(0x61, 0)), 7, 1);
		expect(a.parser.directEntities![7]!.properties).toEqual({ 'CWeaponTest.a': 42 });
		expect(b.parser.directEntities![7]!.properties).toEqual({ 'CWeaponTest.b': 'a' });
	});

	test('validates all field paths before consuming values', () => {
		const { parser, create } = setup([valueField('a', Decoders.UnsignedDecoder)], true);
		create();
		// Two PlusOne paths followed by Finish, then a value. The second field does not exist.
		const reader = new BitBuffer(bits([0, 1], [0, 1], [1, 2], [42, 8]));
		expect(() => parser.updateEntity(reader, 7)).toThrow('Noo field');
		expect(parser.directEntities![7]!.properties).toEqual({});
	});

	test.each([FieldTypeEnum.Value, FieldTypeEnum.Serializer, FieldTypeEnum.Pointer])(
		'rejects invalid children of field type %s',
		type => {
			const field =
				type === FieldTypeEnum.Value
					? valueField('value', Decoders.UnsignedDecoder)
					: type === FieldTypeEnum.Serializer
						? new Field(type, { serializer: { name: 'Child', fields: [null] } })
						: new Field(type, {
								serializer: { name: 'Child', fields: [null] },
								decoder: Decoders.BooleanDecoder
							});
			const { write } = setup([field], false);
			expect(() => write(path(0, 0), 0)).toThrow('ILLEGAL PATH');
		}
	);
});

describe('demo-derived plans', () => {
	test('an explicit direct-write metadata table still controls destinations after planning', () => {
		const demo = setup([valueField('count', Decoders.UnsignedDecoder)], true);
		demo.create();
		demo.write(path(0), 0);
		demo.parser.directPropInfoById = [{ ...demo.classInfo.propInfoById[0]!, name: 'custom.count' }];
		demo.parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(42)), 7, 1);
		expect(demo.parser.directEntities![7]!.properties).toEqual({ 'custom.count': 42 });
	});

	test('quantized float parameters and bit widths come from each serializer definition', () => {
		for (const [width, low, high] of [
			[4, 0, 15],
			[8, -100, 100],
			[4, 0, 15]
		] as const) {
			const decoder: Decoder = { type: 0, decoder: getQuantalizedFloat(width, 0, low, high) };
			const demo = setup([valueField('value', decoder)], true);
			demo.create();
			demo.write(path(0), 0);
			const input = bits([(1 << width) - 1, width], [0xab, 8]);
			const reader = new BitBuffer(input);
			demo.parser.decodeEntityUpdate(reader, 7, 1);
			expect(demo.parser.directEntities![7]!.properties['CWeaponTest.value']).toBeCloseTo(high, 5);
			expect(reader.ReadByte()).toBe(0xab);
		}
	});

	test('same serializer name can have reordered fields and different decoders in consecutive demos', () => {
		const first = setup(
			[valueField('count', Decoders.UnsignedDecoder), valueField('label', Decoders.StringDecoder)],
			true
		);
		const second = setup(
			[valueField('label', Decoders.StringDecoder), valueField('count', Decoders.SignedDecoder)],
			true
		);
		for (const [demo, bytes, expected] of [
			[first, Uint8Array.of(42, 65, 0), { 'CWeaponTest.count': 42, 'CWeaponTest.label': 'A' }],
			[second, Uint8Array.of(66, 0, 3), { 'CWeaponTest.label': 'B', 'CWeaponTest.count': -2 }],
			[first, Uint8Array.of(7, 67, 0), { 'CWeaponTest.count': 7, 'CWeaponTest.label': 'C' }]
		] as const) {
			demo.create();
			demo.write(path(0), 0);
			demo.write(path(1), 1);
			const reader = new BitBuffer(bytes);
			demo.parser.decodeEntityUpdate(reader, 7, 2);
			expect(reader.RemainingBits).toBe(0);
			expect(demo.parser.directEntities![7]!.properties).toEqual(expected);
		}
	});

	test('a replacement serializer object with the same name gets fresh decoder plans', () => {
		const first = setup([valueField('count', Decoders.UnsignedDecoder)], true);
		const second = setup([valueField('label', Decoders.StringDecoder)], true);
		first.create();
		first.write(path(0), 0);
		first.parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(42)), 7, 1);
		Object.assign(first.classInfo, second.classInfo);
		first.parser.directPropInfoById = first.classInfo.propInfoById;
		first.create();
		first.write(path(0), 0);
		first.parser.decodeEntityUpdate(new BitBuffer(Uint8Array.of(65, 0)), 7, 1);
		expect(first.parser.directEntities![7]!.properties).toEqual({ 'CWeaponTest.label': 'A' });
	});
});

describe('polymorphic pointers', () => {
	// CCSGameRules.m_pGameModeRules: own serializer (no fields), Noop (no fields), Deathmatch.
	const gameModeRules = () => {
		const base = { name: 'CCSGameModeRules', fields: [] };
		const noop = { name: 'CCSGameModeRules_Noop', fields: [] };
		const deathmatch = {
			name: 'CCSGameModeRules_Deathmatch',
			fields: [
				valueField('m_flDMBonusTimeLength', Decoders.NoscaleDecoder),
				valueField('m_sDMBonusWeapon', Decoders.StringDecoder)
			]
		};
		return new Field(FieldTypeEnum.Pointer, {
			serializer: base,
			decoder: Decoders.PolymorphicPointerDecoder,
			variants: [base, noop, deathmatch]
		});
	};
	const float = (value: number) => {
		const view = new DataView(new ArrayBuffer(4));
		view.setFloat32(0, value, true);
		return view.getUint32(0, true);
	};
	const select = (index: number): [number, number][] => [
		[1, 1],
		[index, 6]
	];

	test.each([true, false])('the type selected earlier in an update decides later paths (direct=%s)', direct => {
		const { parser, create, write, events, classInfo } = setup([gameModeRules()], direct, 'CCSGameRules');
		create();
		const deathmatchWeapon = 'CCSGameRules.CCSGameModeRules_Deathmatch.m_sDMBonusWeapon';
		expect(classInfo.propNameById).toContain(deathmatchWeapon);

		// Pointer -> Deathmatch, then its weapon string, in one update.
		write(path(0), 0);
		write(path(0, 1), 1);
		parser.decodeEntityUpdate(new BitBuffer(bits(...select(2), [0x61, 8], [0, 8])), 7, 2);
		// A later update addresses the Deathmatch layout without re-selecting it.
		write(path(0, 0), 0);
		parser.decodeEntityUpdate(new BitBuffer(bits([float(15), 32])), 7, 1);

		if (direct) {
			expect(parser.directEntities![7]!.properties).toEqual({
				[deathmatchWeapon]: 'a',
				'CCSGameRules.CCSGameModeRules_Deathmatch.m_flDMBonusTimeLength': 15
			});
		} else {
			const updates = events.filter(([name]) => name === 'entityupdated').map(([, data]) => data);
			expect(updates.map(u => classInfo.propNameById[(u as { propId: number }).propId])).toEqual([
				deathmatchWeapon,
				'CCSGameRules.CCSGameModeRules_Deathmatch.m_flDMBonusTimeLength'
			]);
		}
	});

	test('a type without the field rejects the path instead of misreading it', () => {
		const { parser, create, write } = setup([gameModeRules()], true, 'CCSGameRules');
		create();
		write(path(0), 0);
		parser.decodeEntityUpdate(new BitBuffer(bits(...select(1))), 7, 1);
		write(path(0, 0), 0);
		expect(() => parser.decodeEntityUpdate(new BitBuffer(bits([0, 32])), 7, 1)).toThrow();
	});

	test('a cleared pointer reads one bit and leaves no active type', () => {
		const { parser, create, write } = setup([gameModeRules()], true, 'CCSGameRules');
		create();
		write(path(0), 0);
		write(path(0), 1);
		// Select Deathmatch, then clear it: 7 + 1 bits.
		const reader = new BitBuffer(bits(...select(2), [0, 1], [0xff, 8]));
		parser.decodeEntityUpdate(reader, 7, 2);
		expect(reader.ReadUBits(8)).toBe(0xff);
		write(path(0, 0), 0);
		expect(() => parser.decodeEntityUpdate(new BitBuffer(bits([0, 32])), 7, 1)).toThrow('without an active type');
	});

	test('re-creating the entity forgets the active type', () => {
		const { parser, create, write } = setup([gameModeRules()], true, 'CCSGameRules');
		create();
		write(path(0), 0);
		parser.decodeEntityUpdate(new BitBuffer(bits(...select(2))), 7, 1);
		create();
		write(path(0, 0), 0);
		expect(() => parser.decodeEntityUpdate(new BitBuffer(bits([0, 32])), 7, 1)).toThrow('without an active type');
	});
});

describe('snapshot refresh of a live entity', () => {
	// FullPacket snapshots re-send every live entity as a create with its current serial.
	const createWith = (parser: EntityParser, serial: number, baselines: Uint8Array[] = []) =>
		parser.createEntity(new BitBuffer(bits([0, 1], [serial, 17], [0, 8])), 7, baselines);
	const created = (events: [string, unknown][]) => events.filter(([name]) => name === 'entitycreated').length;

	test('the same serial rebuilds state in place without a second entitycreated', () => {
		const { parser, events } = setup([valueField('name', Decoders.StringDecoder)], true);
		createWith(parser, 3, [bits([2, 3], [0x61, 8], [0, 8])]);
		const entity = parser.directEntities![7]!;
		entity.properties['CWeaponTest.stale'] = 1;
		createWith(parser, 3, [bits([2, 3], [0x62, 8], [0, 8])]);
		expect(created(events)).toBe(1);
		// Same object, properties rebuilt from baseline + sent values (as a seek restores them).
		expect(parser.directEntities![7]).toBe(entity);
		expect(entity.properties).toEqual({ 'CWeaponTest.name': 'b' });
	});

	test('a new serial, or a create after a delete, is a new entity', () => {
		const { parser, events } = setup([], true);
		createWith(parser, 3);
		createWith(parser, 4);
		expect(created(events)).toBe(2);
		// Delete (0b11), then the same serial again.
		parser.parseEntityPacket(
			{ entity_data: bits([7, 6], [3, 2]), updated_entries: 1, legacy_is_delta: true } as never,
			[],
			true
		);
		createWith(parser, 4);
		expect(created(events)).toBe(3);
	});
});
