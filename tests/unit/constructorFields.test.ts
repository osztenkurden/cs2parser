import { describe, test, expect } from 'bun:test';
import {
	Field,
	FieldTypeEnum,
	Decoders,
	DecoderTypes,
	constructorFieldHelper,
	findFieldType,
	type ConstructorField,
	type Decoder,
	type PropInfo
} from '../../src/parser/entities/constructorFields.js';
import { BitBuffer } from '../../src/parser/ubitreader.js';

// Minimal structural views of the (unexported) internal field-value shapes, enough to reach the
// element ValueField that carries prop_id/name.
type InnerValue = { decoder: unknown; name: string; prop_id: number };
type Container = { field_enum: Field };
const innerOf = (f: Field): InnerValue => (f.value as Container).field_enum.value as InnerValue;

/** A Vector<int32> field named like a weapon's `m_pReserveAmmo` (the field that regressed). */
const makeReserveVector = (): Field =>
	new Field(FieldTypeEnum.Vector, {
		field_enum: new Field(FieldTypeEnum.Value, {
			decoder: Decoders.UnsignedDecoder,
			name: 'm_pReserveAmmo',
			prop_id: 0
		}),
		decoder: Decoders.UnsignedDecoder,
		varName: 'm_pReserveAmmo',
		elementBaseType: 'int32'
	});

/** A fixed int32[2] array field (same container class of bug as Vector). */
const makeReserveArray = (): Field =>
	new Field(FieldTypeEnum.Array, {
		field_enum: new Field(FieldTypeEnum.Value, {
			decoder: Decoders.UnsignedDecoder,
			name: 'm_someArray',
			prop_id: 0
		}),
		length: 2,
		varName: 'm_someArray',
		elementBaseType: 'int32'
	});

describe('Field.clone()', () => {
	// The bug: clone() shallow-spread `{ ...this.value }` for Array/Vector, copying the inner
	// `field_enum` BY REFERENCE — so two clones shared one element Field (and one prop_id).
	test('Vector clone gets its own inner field_enum (not shared by reference)', () => {
		const orig = makeReserveVector();
		const clone = orig.clone();
		expect((clone.value as Container).field_enum).not.toBe((orig.value as Container).field_enum);
		expect(innerOf(clone)).not.toBe(innerOf(orig));
	});

	test('Array clone gets its own inner field_enum', () => {
		const orig = makeReserveArray();
		const clone = orig.clone();
		expect((clone.value as Container).field_enum).not.toBe((orig.value as Container).field_enum);
	});

	test('mutating a clone element prop_id does not leak into the original', () => {
		const orig = makeReserveVector();
		const clone = orig.clone();
		innerOf(clone).prop_id = 4242;
		expect(innerOf(orig).prop_id).toBe(0); // pre-fix: this was 4242 (shared object)
	});

	test('two clones of the same source are independent', () => {
		const source = makeReserveVector();
		const a = source.clone();
		const b = source.clone();
		innerOf(a).prop_id = 1;
		innerOf(b).prop_id = 2;
		expect(innerOf(a).prop_id).toBe(1);
		expect(innerOf(b).prop_id).toBe(2);
	});
});

describe('traverseFields — per-class naming of shared container fields', () => {
	// Reproduces the exact production scenario: many weapon classes (CAK47, CWeaponXM1014, …) share
	// ONE source `m_pReserveAmmo` field; classInfo hands each class a `.clone()`. traverseFields must
	// give each class its own prop_id + "Class.m_pReserveAmmo" key. Pre-fix, the shared inner Field
	// meant the last class traversed overwrote the prop_id, so every weapon resolved to
	// "CWeaponXM1014.m_pReserveAmmo" and a typed read of "CAK47.m_pReserveAmmo" was empty.
	test('each class gets a distinct prop_id and its own-class key', () => {
		const source = makeReserveVector(); // one shared source field (as classInfo builds once)
		const ak = source.clone();
		const xm = source.clone();

		const map: Record<number, string> = {};
		const propInfo: Record<number, PropInfo> = {};
		const counter = { id: 1000 };
		constructorFieldHelper.traverseFields([ak], 'CAK47', map, counter, undefined, propInfo);
		constructorFieldHelper.traverseFields([xm], 'CWeaponXM1014', map, counter, undefined, propInfo);

		const akId = innerOf(ak).prop_id;
		const xmId = innerOf(xm).prop_id;

		expect(akId).not.toBe(xmId); // distinct ids (pre-fix: identical — shared inner Field)
		expect(map[akId]).toBe('CAK47.m_pReserveAmmo'); // pre-fix: 'CWeaponXM1014.m_pReserveAmmo'
		expect(map[xmId]).toBe('CWeaponXM1014.m_pReserveAmmo');

		// The stored container key follows the same rule — this is what decode-time writes land under.
		expect(propInfo[akId]?.containerKey).toBe('CAK47.m_pReserveAmmo');
		expect(propInfo[xmId]?.containerKey).toBe('CWeaponXM1014.m_pReserveAmmo');
		// int32 element type resolves to an Int32Array backing store.
		expect(propInfo[akId]?.elementCtor).toBe(Int32Array);
	});

	// Control: plain top-level Value fields were always cloned by value, so they never collided —
	// which is why m_iClip1 worked while m_pReserveAmmo didn't. Guards against a regression there.
	test('plain Value fields also stay per-class (control)', () => {
		const source = new Field(FieldTypeEnum.Value, {
			decoder: Decoders.UnsignedDecoder,
			name: 'm_iClip1',
			prop_id: 0
		});
		const ak = source.clone();
		const xm = source.clone();
		const map: Record<number, string> = {};
		const counter = { id: 1000 };
		constructorFieldHelper.traverseFields([ak], 'CAK47', map, counter);
		constructorFieldHelper.traverseFields([xm], 'CWeaponXM1014', map, counter);
		expect((ak.value as InnerValue).prop_id).not.toBe((xm.value as InnerValue).prop_id);
		expect(map[(ak.value as InnerValue).prop_id]).toBe('CAK47.m_iClip1');
		expect(map[(xm.value as InnerValue).prop_id]).toBe('CWeaponXM1014.m_iClip1');
	});
});

describe('findDecoder: QAngle with qangle_precise and 32 bits', () => {
	// CS2 declares CBodyComponentBaseModelEntity.m_angRotation (conveyor belts on rush_001) as
	// qangle_precise with a bit count of 32, and the server writes three raw floats. Choosing the
	// precise decoder read 3 bits instead of 96 and desynced the rest of the entity.
	const qangleField = (encoder: string, bitcount: number) =>
		({ varName: 'm_angRotation', encoder, bitcount, fieldType: findFieldType('QAngle') }) as ConstructorField;

	test('qangle_precise with 32 bits resolves to Qangle3Decoder', () => {
		expect(constructorFieldHelper.findDecoder(qangleField('qangle_precise', 32))).toBe(Decoders.Qangle3Decoder);
	});

	test('qangle_precise without a bit count still resolves to QanglePresDecoder', () => {
		expect(constructorFieldHelper.findDecoder(qangleField('qangle_precise', 0))).toBe(Decoders.QanglePresDecoder);
	});

	test('consumes all 96 bits and leaves the next byte in place', () => {
		// A zero angle is the case that desynced: the precise decoder reads just its 3 presence bits.
		const bytes = new Uint8Array(20);
		bytes[12] = 0xaa;
		const reader = new BitBuffer(bytes);

		const decoder = constructorFieldHelper.findDecoder(qangleField('qangle_precise', 32));
		constructorFieldHelper.decode(reader, decoder);
		expect(reader.ReadUBits(8)).toBe(0xaa);
	});
});

describe('findDecoder: fixed8 encoder', () => {
	// The 2026-11-11 CS2 update sends every 8-bit integer and 8-bit enum as one raw byte with the
	// `fixed8` encoder. Reading those as varints desynced the first entity creation.
	const field = (varType: string, encoder = 'fixed8') =>
		({ varName: 'm_field', encoder, bitcount: 0, fieldType: findFieldType(varType) }) as ConstructorField;
	const decodeByte = (varType: string, byte: number) => {
		const reader = new BitBuffer(new Uint8Array([byte, 0xaa]));
		const value = constructorFieldHelper.decode(reader, constructorFieldHelper.findDecoder(field(varType)));
		expect(reader.ReadUBits(8)).toBe(0xaa);
		return value;
	};

	test.each([
		['int8', Decoders.Fixed8SignedDecoder],
		['uint8', Decoders.Fixed8UnsignedDecoder],
		// Enums the parser has always exposed as bigint keep that type.
		['MoveType_t', Decoders.Fixed8Unsigned64Decoder],
		['AttachmentHandle_t', Decoders.Fixed8Unsigned64Decoder],
		// Enums without a decoderMap entry fall back to unsigned numbers, as before.
		['ShardSolid_t', Decoders.Fixed8UnsignedDecoder],
		// Vector elements: the m_VoxelFrameData smoke journal and pose-recipe bytes.
		['CNetworkUtlVectorBase< uint8 >', Decoders.Fixed8UnsignedDecoder]
	])('%s resolves to its raw-byte decoder', (varType, decoder) => {
		expect(constructorFieldHelper.findDecoder(field(varType))).toBe(decoder);
	});

	test('reads exactly one byte with the value type of the base decoder', () => {
		expect(decodeByte('int8', 0xff)).toBe(-1);
		expect(decodeByte('int8', 0x7f)).toBe(127);
		expect(decodeByte('uint8', 0xff)).toBe(255);
		expect(decodeByte('MoveType_t', 0x08)).toBe(8n);
	});

	test('8-bit fields from older demos keep their varint decoders', () => {
		expect(constructorFieldHelper.findDecoder(field('uint8', ''))).toBe(Decoders.UnsignedDecoder);
		expect(constructorFieldHelper.findDecoder(field('int8', ''))).toBe(Decoders.SignedDecoder);
		expect(constructorFieldHelper.findDecoder(field('MoveType_t', ''))).toBe(Decoders.Unsigned64Decoder);
	});
});

describe('findDecoder: fixed16 / fixed32 and non-integer types', () => {
	const field = (varType: string, encoder: string, bitcount = 0) =>
		({ varName: 'm_field', encoder, bitcount, fieldType: findFieldType(varType) }) as ConstructorField;

	test.each([
		['int16', 'fixed16', Decoders.Fixed16SignedDecoder],
		['uint16', 'fixed16', Decoders.Fixed16UnsignedDecoder],
		['int32', 'fixed32', Decoders.Fixed32SignedDecoder],
		['uint32', 'fixed32', Decoders.Fixed32UnsignedDecoder],
		['MoveType_t', 'fixed32', Decoders.Fixed32Unsigned64Decoder]
	])('%s with %s resolves to its raw-bit decoder', (varType, encoder, decoder) => {
		expect(constructorFieldHelper.findDecoder(field(varType, encoder))).toBe(decoder);
	});

	test('floats, bools and strings keep their own decoder under a fixedN encoder', () => {
		expect(constructorFieldHelper.findDecoder(field('float32', 'fixed32', 32))).toBe(Decoders.NoscaleDecoder);
		expect(constructorFieldHelper.findDecoder(field('bool', 'fixed8'))).toBe(Decoders.BooleanDecoder);
		expect(constructorFieldHelper.findDecoder(field('CUtlString', 'fixed8'))).toBe(Decoders.StringDecoder);
	});

	test('sign-extends 16 and 32 bits', () => {
		expect(
			constructorFieldHelper.decode(new BitBuffer(Uint8Array.of(0xfe, 0xff)), Decoders.Fixed16SignedDecoder)
		).toBe(-2);
		expect(
			constructorFieldHelper.decode(
				new BitBuffer(Uint8Array.of(0xff, 0xff, 0xff, 0x80)),
				Decoders.Fixed32SignedDecoder
			)
		).toBe(-0x7f000001);
		expect(
			constructorFieldHelper.decode(
				new BitBuffer(Uint8Array.of(0xff, 0xff, 0xff, 0xff)),
				Decoders.Fixed32UnsignedDecoder
			)
		).toBe(0xffffffff);
	});
});

describe('findDecoder: container elements use the field encoding', () => {
	// demoinfocs 3cce79a: elements decode as the generic type with the field's encoder, bit count
	// and range. These resolved to the varint UnsignedDecoder and would desync on any data.
	const field = (varType: string, encoder: string, bitcount: number, varName = 'm_field') =>
		({
			varName,
			encoder,
			bitcount,
			encodeFlags: 0,
			lowValue: -100,
			highValue: 100,
			fieldType: findFieldType(varType)
		}) as ConstructorField;

	test('CRagdollProp.m_ragPos: coord vectors', () => {
		expect(
			constructorFieldHelper.findDecoder(field('CNetworkUtlVectorBase< Vector >', 'coord', 0, 'm_ragPos'))
		).toBe(Decoders.VectorFloatCoordDecoder);
	});

	test('CRagdollProp.m_ragAngles: 13-bit angles', () => {
		expect(
			constructorFieldHelper.findDecoder(field('CNetworkUtlVectorBase< QAngle >', 'qangle', 13, 'm_ragAngles'))
		).toEqual({ type: DecoderTypes.QAngleBits, bits: 13 });
	});

	test('CPathParticleRope.m_PathNodes_*: noscale floats and vectors', () => {
		expect(constructorFieldHelper.findDecoder(field('CNetworkUtlVectorBase< float32 >', '', 32))).toBe(
			Decoders.NoscaleDecoder
		);
		expect(constructorFieldHelper.findDecoder(field('CNetworkUtlVectorBase< Vector >', '', 32))).toBe(
			Decoders.VectorNoscaleDecoder
		);
	});

	test('CShatterGlassShardPhysics vertices and render attributes: 2 and 4 components', () => {
		expect(constructorFieldHelper.findDecoder(field('CNetworkUtlVectorBase< Vector2D >', '', 32))).toEqual({
			type: DecoderTypes.Vector,
			size: 2,
			component: Decoders.NoscaleDecoder
		});
		expect(constructorFieldHelper.findDecoder(field('Vector4D', '', 32))).toEqual({
			type: DecoderTypes.Vector,
			size: 4,
			component: Decoders.NoscaleDecoder
		});
	});

	test('quantized vector components are not decoded as normals', () => {
		const decoder = constructorFieldHelper.findDecoder(field('Vector', '', 10));
		expect(typeof decoder === 'object' && decoder.type).toBe(DecoderTypes.Vector);
	});

	test('n-bit angles scale to degrees', () => {
		// 13 bits: 4096 is half a turn, 8191 just under a full one.
		const reader = new BitBuffer(Uint8Array.of(0x00, 0x00, 0x00, 0xfe, 0x7f, 0x00, 0x00, 0x00));
		const [a, b, c] = constructorFieldHelper.decode(reader, {
			type: DecoderTypes.QAngleBits,
			bits: 13
		}) as number[];
		expect(a).toBe(0);
		expect(b).toBe(180);
		expect(c).toBeCloseTo(360 - 360 / 8192, 10);
	});
});

describe('simulation time', () => {
	test('m_flSimulationTime counts 64 Hz server ticks', () => {
		const decoder = constructorFieldHelper.findDecoder({
			varName: 'm_flSimulationTime',
			encoder: '',
			bitcount: 0,
			fieldType: findFieldType('float32')
		} as ConstructorField);
		expect(decoder).toBe(Decoders.FloatSimulationTimeDecoder);
		// varint 128 → two seconds
		expect(constructorFieldHelper.decode(new BitBuffer(Uint8Array.of(0x80, 0x01)), decoder)).toBe(2);
	});
});

describe('polymorphic pointers', () => {
	const serializer = (name: string, fields: (Field | null)[] = []) => ({ name, fields });

	test('createField builds the variant list (0 = own serializer) and the pointer decoder', () => {
		const serializers = {
			CCSGameModeRules: serializer('CCSGameModeRules'),
			CCSGameModeRules_Noop: serializer('CCSGameModeRules_Noop'),
			CCSGameModeRules_Deathmatch: serializer('CCSGameModeRules_Deathmatch')
		};
		const field = {
			varName: 'm_pGameModeRules',
			sendNode: '',
			varType: 'CCSGameModeRules*',
			serializer_name: 'CCSGameModeRules',
			polymorphicTypes: ['CCSGameModeRules_Noop', 'CCSGameModeRules_Deathmatch'],
			encoder: '',
			encodeFlags: 0,
			bitcount: 0,
			lowValue: 0,
			highValue: 0,
			fieldType: findFieldType('CCSGameModeRules*'),
			decoder: Decoders.BaseDecoder,
			category: constructorFieldHelper.findCategory({
				fieldType: findFieldType('CCSGameModeRules*'),
				polymorphicTypes: ['x'],
				serializer_name: 'CCSGameModeRules'
			} as ConstructorField),
			fieldEnumType: null
		} as ConstructorField;
		const created = constructorFieldHelper.createField(field, serializers);
		expect(created.type).toBe(FieldTypeEnum.Pointer);
		const value = created.value as { decoder: Decoder; variants: { name: string }[] };
		expect(value.decoder).toBe(Decoders.PolymorphicPointerDecoder);
		expect(value.variants.map(v => v.name)).toEqual([
			'CCSGameModeRules',
			'CCSGameModeRules_Noop',
			'CCSGameModeRules_Deathmatch'
		]);
		const clone = created.clone().value as { serializer: unknown; variants: unknown[] };
		expect(clone.serializer).toBe(clone.variants[0]);
	});

	test('the base update is a presence bit then a ubitvar index', () => {
		const decode = (bytes: number[]) =>
			constructorFieldHelper.decode(new BitBuffer(Uint8Array.from(bytes)), Decoders.PolymorphicPointerDecoder);
		expect(decode([0b0])).toBe(-1);
		expect(decode([0b101])).toBe(2);
	});
});
