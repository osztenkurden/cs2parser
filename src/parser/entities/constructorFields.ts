import type { BitBuffer } from '../ubitreader.js';
import { generateEnum, type GetEnumType } from './brandedEnum.js';
import { decodeQfloat, getQuantalizedFloat, type QuantalizedFloat } from './quantizedFloat.js';
type FieldType = {
	baseType: string;
	genericType: FieldType | null;
	pointer: boolean;
	count: number | null;
	elementType: FieldType | null;
};

const isPointerFromName = (name: string) => {
	switch (name) {
		case 'CBodyComponent':
		case 'CLightComponent':
		case 'CPhysicsComponent':
		case 'CRenderComponent':
		case 'CPlayerLocalData':
			return true;
		default:
			return false;
	}
};

const isPointer = (field: ConstructorField) => {
	if (field.fieldType.pointer) return true;

	return isPointerFromName(field.fieldType.baseType);
};

const isArray = (field: ConstructorField) => {
	if (field.fieldType.count !== null) {
		if (field.fieldType.baseType !== 'char') {
			return true;
		}
	}
	return false;
};

const isVector = (field: ConstructorField) => {
	if (field.serializer_name !== null) return true;
	if (field.fieldType.baseType === 'CUtlVector') return true;
	if (field.fieldType.baseType === 'CNetworkUtlVectorBase') return true;

	return false;
};

const getBaseFieldType = (baseName: string, count: number | null): FieldType => {
	const isFieldTypePointer = baseName.includes('*') || isPointerFromName(baseName);
	const baseNameElements = baseName.split('[');
	const baseNameFirst = baseNameElements[0]!;

	let elType: null | FieldType = null;

	if (count !== null) {
		elType = getBaseFieldType(baseNameFirst, null);
	}

	const ft: FieldType = {
		baseType: baseNameFirst,
		genericType: null,
		pointer: isFieldTypePointer,
		count,
		elementType: elType
	};

	return ft;
};

const clearName = (name: string) => {
	const splitNames = name.split('< ');
	const baseNameFirstPart = splitNames.shift()!;

	const splitNames2 = baseNameFirstPart.split(' >');
	return splitNames2[0]!;
};

export const findFieldType = (name: string): FieldType => {
	const splitNames = name.split('< ');

	const baseName = splitNames.shift()!;

	let count = null as null | number;

	const bracketPos = name.indexOf('[');
	if (bracketPos !== -1) {
		const c = name.slice(bracketPos + 1);

		const elementCountIt = c.split(']');
		count = parseInt(elementCountIt[0]!);
	}

	if (!baseName) {
		throw 'No Base Name Found';
	}

	const ft = getBaseFieldType(baseName, count);
	let lastType = ft;
	let genericName;
	while ((genericName = splitNames.shift())) {
		const baseGenericName = clearName(genericName);
		const genericType = getBaseFieldType(baseGenericName, null);
		lastType.genericType = genericType;
		lastType = genericType;
	}

	return ft;
};

// Numeric decoder IDs for fast switch/jump-table dispatch
const D_QUANTALIZED_FLOAT = 0;
const D_VECTOR_NORMAL = 1;
const D_VECTOR_NOSCALE = 2;
const D_VECTOR_FLOAT_COORD = 3;
const D_UNSIGNED64 = 4;
const D_CENTITY_HANDLE = 5;
const D_NOSCALE = 6;
const D_BOOLEAN = 7;
const D_STRING = 8;
const D_SIGNED = 9;
const D_UNSIGNED = 10;
const D_COMPONENT = 11;
const D_FLOAT_COORD = 12;
const D_FLOAT_SIMULATION_TIME = 13;
const D_FIXED64 = 14;
const D_QANGLE_PITCH_YAW = 15;
const D_QANGLE3 = 16;
const D_QANGLE_VAR = 17;
const D_BASE = 18;
const D_AMMO = 19;
const D_QANGLE_PRES = 20;
/** Base update of a polymorphic pointer: presence bit, then (if set) a ubitvar type index. */
const D_POLYMORPHIC_POINTER = 21;
const D_BINARY_BLOCK = 22;
const D_CTRANSFORM = 23;
// `fixedN` integers are N raw bits. The three variants per width keep the value type the field's
// varint decoder produced before CS2 moved 8-bit integers and enums to `fixed8`.
const D_FIXED8_SIGNED = 24;
const D_FIXED8_UNSIGNED = 25;
const D_FIXED8_UNSIGNED64 = 26;
const D_FIXED16_SIGNED = 27;
const D_FIXED16_UNSIGNED = 28;
const D_FIXED16_UNSIGNED64 = 29;
const D_FIXED32_SIGNED = 30;
const D_FIXED32_UNSIGNED = 31;
const D_FIXED32_UNSIGNED64 = 32;
// Parameterized decoders are objects tagged with one of these.
const D_QANGLE_BITS = 33;
const D_VECTOR = 34;

export type QuantalizedFloatDecoder = {
	type: typeof D_QUANTALIZED_FLOAT;
	/** Parameters owned by the schema and shared by its cloned fields. */
	decoder: Readonly<QuantalizedFloat>;
};
/** QAngle with 1-31 bits per component: each is `bits * 360 / 2^bits` degrees. */
export type QAngleBitsDecoder = { type: typeof D_QANGLE_BITS; bits: number };
/** Vector whose components use their own float decoder (Vector2D/Vector4D, quantized vectors). */
export type VectorDecoder = { type: typeof D_VECTOR; size: number; component: Decoder };
export type Decoder = number | QuantalizedFloatDecoder | QAngleBitsDecoder | VectorDecoder;
/** Tags of the parameterized (object) decoders. */
export const DecoderTypes = {
	QuantizedFloat: D_QUANTALIZED_FLOAT,
	QAngleBits: D_QANGLE_BITS,
	Vector: D_VECTOR
} as const;

export const Decoders = {
	VectorNormalDecoder: D_VECTOR_NORMAL,
	VectorNoscaleDecoder: D_VECTOR_NOSCALE,
	VectorFloatCoordDecoder: D_VECTOR_FLOAT_COORD,
	Unsigned64Decoder: D_UNSIGNED64,
	CentityHandleDecoder: D_CENTITY_HANDLE,
	NoscaleDecoder: D_NOSCALE,
	BooleanDecoder: D_BOOLEAN,
	StringDecoder: D_STRING,
	SignedDecoder: D_SIGNED,
	UnsignedDecoder: D_UNSIGNED,
	ComponentDecoder: D_COMPONENT,
	FloatCoordDecoder: D_FLOAT_COORD,
	FloatSimulationTimeDecoder: D_FLOAT_SIMULATION_TIME,
	Fixed64Decoder: D_FIXED64,
	QanglePitchYawDecoder: D_QANGLE_PITCH_YAW,
	Qangle3Decoder: D_QANGLE3,
	QangleVarDecoder: D_QANGLE_VAR,
	BaseDecoder: D_BASE,
	AmmoDecoder: D_AMMO,
	QanglePresDecoder: D_QANGLE_PRES,
	PolymorphicPointerDecoder: D_POLYMORPHIC_POINTER,
	BinaryBlockDecoder: D_BINARY_BLOCK,
	CTransformDecoder: D_CTRANSFORM,
	Fixed8SignedDecoder: D_FIXED8_SIGNED,
	Fixed8UnsignedDecoder: D_FIXED8_UNSIGNED,
	Fixed8Unsigned64Decoder: D_FIXED8_UNSIGNED64,
	Fixed16SignedDecoder: D_FIXED16_SIGNED,
	Fixed16UnsignedDecoder: D_FIXED16_UNSIGNED,
	Fixed16Unsigned64Decoder: D_FIXED16_UNSIGNED64,
	Fixed32SignedDecoder: D_FIXED32_SIGNED,
	Fixed32UnsignedDecoder: D_FIXED32_UNSIGNED,
	Fixed32Unsigned64Decoder: D_FIXED32_UNSIGNED64
};

const FIXED_DECODERS: Record<number, readonly [signed: number, unsigned: number, unsigned64: number]> = {
	8: [D_FIXED8_SIGNED, D_FIXED8_UNSIGNED, D_FIXED8_UNSIGNED64],
	16: [D_FIXED16_SIGNED, D_FIXED16_UNSIGNED, D_FIXED16_UNSIGNED64],
	32: [D_FIXED32_SIGNED, D_FIXED32_UNSIGNED, D_FIXED32_UNSIGNED64]
};

/**
 * Raw-bit decoder for a `fixed8`/`fixed16`/`fixed32` integer, chosen from the decoder its base
 * type would otherwise get so int8 stays signed and enums decoded as bigint stay bigint.
 * Floats, bools, strings and vectors keep their own decoder: the encoder only applies to integers.
 */
const fixedDecoder = (decoder: Decoder, bits: number): Decoder => {
	const [signed, unsigned, unsigned64] = FIXED_DECODERS[bits]!;
	if (decoder === D_SIGNED) return signed;
	if (decoder === D_UNSIGNED64) return unsigned64;
	if (decoder === D_UNSIGNED || decoder === D_BASE || decoder === D_CENTITY_HANDLE) return unsigned;
	return decoder;
};
const FIXED_ENCODER = /^fixed(8|16|32)$/;

const decoderMap: { [K in string]?: Decoder } = {
	bool: Decoders.BooleanDecoder,
	char: Decoders.StringDecoder,
	int16: Decoders.SignedDecoder,
	int32: Decoders.SignedDecoder,
	int64: Decoders.SignedDecoder,
	int8: Decoders.SignedDecoder,
	uint16: Decoders.UnsignedDecoder,
	uint32: Decoders.UnsignedDecoder,
	uint8: Decoders.UnsignedDecoder,
	color32: Decoders.UnsignedDecoder,
	GameTime_t: Decoders.NoscaleDecoder,
	CBodyComponent: Decoders.ComponentDecoder,
	CGameSceneNodeHandle: Decoders.UnsignedDecoder,
	Color: Decoders.UnsignedDecoder,
	CPhysicsComponent: Decoders.ComponentDecoder,
	CRenderComponent: Decoders.ComponentDecoder,
	CGlobalSymbol: Decoders.StringDecoder,
	CUtlBinaryBlock: Decoders.BinaryBlockDecoder,
	CUtlString: Decoders.StringDecoder,
	CUtlStringToken: Decoders.UnsignedDecoder,
	CUtlSymbolLarge: Decoders.StringDecoder,
	Quaternion: Decoders.NoscaleDecoder,
	// Per demofile-net the wire form is "Vector3 + Quaternion (6 floats)" but is
	// not actually transmitted by CS2 today. Throw rather than silently miscalibrate.
	CTransform: Decoders.CTransformDecoder,
	// ResourceId_t is a 64-bit identifier typedef → decode via UVarInt64 → bigint.
	ResourceId_t: Decoders.Unsigned64Decoder,
	HSequence: Decoders.Unsigned64Decoder,
	AttachmentHandle_t: Decoders.Unsigned64Decoder,
	CEntityIndex: Decoders.Unsigned64Decoder,
	MoveCollide_t: Decoders.Unsigned64Decoder,
	MoveType_t: Decoders.Unsigned64Decoder,
	RenderMode_t: Decoders.Unsigned64Decoder,
	RenderFx_t: Decoders.Unsigned64Decoder,
	SolidType_t: Decoders.Unsigned64Decoder,
	SurroundingBoundsType_t: Decoders.Unsigned64Decoder,
	ModelConfigHandle_t: Decoders.Unsigned64Decoder,
	NPC_STATE: Decoders.Unsigned64Decoder,
	StanceType_t: Decoders.Unsigned64Decoder,
	AbilityPathType_t: Decoders.Unsigned64Decoder,
	WeaponState_t: Decoders.Unsigned64Decoder,
	DoorState_t: Decoders.Unsigned64Decoder,
	RagdollBlendDirection: Decoders.Unsigned64Decoder,
	BeamType_t: Decoders.Unsigned64Decoder,
	BeamClipStyle_t: Decoders.Unsigned64Decoder,
	EntityDisolveType_t: Decoders.Unsigned64Decoder,
	tablet_skin_state_t: Decoders.Unsigned64Decoder,
	CStrongHandle: Decoders.Unsigned64Decoder,
	CSWeaponMode: Decoders.Unsigned64Decoder,
	ESurvivalSpawnTileState: Decoders.Unsigned64Decoder,
	SpawnStage_t: Decoders.Unsigned64Decoder,
	ESurvivalGameRuleDecision_t: Decoders.Unsigned64Decoder,
	RelativeDamagedDirection_t: Decoders.Unsigned64Decoder,
	CSPlayerState: Decoders.Unsigned64Decoder,
	MedalRank_t: Decoders.Unsigned64Decoder,
	CSPlayerBlockingUseAction_t: Decoders.Unsigned64Decoder,
	MoveMountingAmount_t: Decoders.Unsigned64Decoder,
	'QuestProgress::Reason': Decoders.Unsigned64Decoder
};

export const FieldTypeEnum = generateEnum(
	{
		Array: 0,
		Vector: 1,
		Serializer: 2,
		Pointer: 3,
		Value: 4,
		None: 5
	} as const,
	'fieldType'
);
type FieldTypeEnum = GetEnumType<typeof FieldTypeEnum>;
// type FieldTypeEnumKeys = GetEnum<typeof FieldTypeEnum>;

export const FieldCategory = generateEnum(
	{
		Pointer: 0,
		Vector: 1,
		Array: 2,
		Value: 3
	},
	'fieldCategory'
);
export type FieldCategory = GetEnumType<typeof FieldCategory>;

type ArrayField = {
	field_enum: Field;
	length: number;
	varName?: string;
	elementBaseType?: string;
};

type VectorField = {
	field_enum: Field;
	decoder: Decoder;
	/** Container property used by serializer-vector length updates. */
	prop_id?: number;
	varName?: string;
	elementBaseType?: string;
};

export type TypedArrayCtor =
	| Uint8ArrayConstructor
	| Uint16ArrayConstructor
	| Uint32ArrayConstructor
	| Int8ArrayConstructor
	| Int16ArrayConstructor
	| Int32ArrayConstructor
	| Float32ArrayConstructor
	| BigUint64ArrayConstructor
	| BigInt64ArrayConstructor;

export type TypedArray =
	| Uint8Array
	| Uint16Array
	| Uint32Array
	| Int8Array
	| Int16Array
	| Int32Array
	| Float32Array
	| BigUint64Array
	| BigInt64Array;

const typedArrayCtorMap: Record<string, TypedArrayCtor> = {
	uint8: Uint8Array,
	int8: Int8Array,
	uint16: Uint16Array,
	int16: Int16Array,
	uint32: Uint32Array,
	int32: Int32Array,
	float32: Float32Array,
	// 64-bit identifier typedef — wire decode yields bigint via Unsigned64Decoder.
	ResourceId_t: BigUint64Array
};

export const getTypedArrayCtor = (baseTypeName: string | undefined): TypedArrayCtor | undefined =>
	baseTypeName ? typedArrayCtorMap[baseTypeName] : undefined;

export type PropInfo = {
	name: string;
	containerKey?: string;
	subKey?: string;
	elementCtor?: TypedArrayCtor;
	fixedLength?: number;
	elementTsHint?: string;
};

type SerializerField = {
	serializer: SerializerN;
};

type PointerField = {
	serializer: SerializerN;
	decoder: Decoder;
	/**
	 * Polymorphic pointers only: the serializers the wire's type index selects, where 0 is the
	 * field's own serializer and 1..N its `polymorphic_types`. The active one is per entity.
	 */
	variants?: SerializerN[];
};

const initPointerField = (serializer: SerializerN, variants?: SerializerN[]): PointerField =>
	variants
		? { serializer, decoder: Decoders.PolymorphicPointerDecoder, variants }
		: { serializer, decoder: Decoders.BooleanDecoder };

const cloneSerializer = (serializer: SerializerN): SerializerN => ({
	name: serializer.name,
	fields: serializer.fields.map(field => field?.clone() ?? null)
});

type ValueField = {
	decoder: Decoder;
	name: string;
	prop_id: number;
};
export class Field<const T extends FieldTypeEnum = FieldTypeEnum> {
	type: T;
	value: FieldValue<T>;

	constructor(type: T, value: FieldValue<T>) {
		this.type = type;
		this.value = value;
	}

	clone(): Field<T> {
		switch (this.type) {
			case FieldTypeEnum.Value:
			case FieldTypeEnum.None:
				return new Field(this.type, { ...this.value });
			case FieldTypeEnum.Array:
			case FieldTypeEnum.Vector: {
				// Deep-clone the inner `field_enum`: it holds the element ValueField whose `prop_id`
				// is assigned per class in traverseFields. A shallow `{ ...this.value }` shares that
				// inner Field across every class that has this container field (e.g. every weapon's
				// m_pReserveAmmo), so the last class traversed overwrites the shared prop_id and the
				// value ends up under the wrong "Class.field" key — a field-naming collision.
				const value = this.value as ArrayField | VectorField;
				return new Field(this.type, {
					...value,
					field_enum: value.field_enum.clone()
				} as FieldValue<T>) as Field<T>;
			}
			case FieldTypeEnum.Serializer: {
				const value = this.value as SerializerField;
				return new Field(FieldTypeEnum['Serializer'], {
					serializer: {
						name: value.serializer.name,
						fields: value.serializer.fields.map(field => field?.clone() ?? null)
					}
				}) as Field<T>;
			}
			case FieldTypeEnum.Pointer: {
				const value = this.value as PointerField;
				const variants = value.variants?.map(cloneSerializer);
				return new Field(FieldTypeEnum['Pointer'], {
					// Variant 0 is the pointer's own serializer, so both share one clone.
					serializer: variants ? variants[0]! : cloneSerializer(value.serializer),
					decoder: value.decoder,
					...(variants ? { variants } : {})
				}) as Field<T>;
			}

			default:
				throw 'ILLEGAL PATH #5';
		}
	}
}

const getNameExt = (field: Field): string => {
	switch (field.type) {
		case FieldTypeEnum.Array:
			return getNameExt((field.value as ArrayField).field_enum);
		case FieldTypeEnum.Vector:
			return getNameExt((field.value as VectorField).field_enum);
		case FieldTypeEnum.Serializer: {
			return (field.value as SerializerField).serializer.name;
		}
		case FieldTypeEnum.Pointer: {
			return (field.value as PointerField).serializer.name;
		}

		case FieldTypeEnum.Value:
			return (field.value as ValueField).name;
		case FieldTypeEnum.None:
			return '';

		default:
			throw 'ILLEGAL PATH #5';
	}
};

type FieldValue<T extends FieldTypeEnum> = T extends (typeof FieldTypeEnum)['Array']
	? ArrayField
	: T extends (typeof FieldTypeEnum)['Vector']
		? VectorField
		: T extends (typeof FieldTypeEnum)['Serializer']
			? SerializerField
			: T extends (typeof FieldTypeEnum)['Pointer']
				? PointerField
				: T extends (typeof FieldTypeEnum)['Value']
					? ValueField
					: 0;

export type SerializerN = {
	name: string;
	fields: (Field | null)[];
};

export type Class = {
	class_id: number;
	name: string;
	serializer: SerializerN;
};

export const constructorFieldHelper = {
	findCategory: (field: ConstructorField) => {
		// A field with polymorphic types is a pointer even when its type name isn't one.
		if (isPointer(field) || field.polymorphicTypes?.length) return FieldCategory.Pointer;
		if (isVector(field)) return FieldCategory.Vector;
		if (isArray(field)) return FieldCategory.Array;
		return FieldCategory.Value;
	},
	findVectorType: (field: ConstructorField, n: number): Decoder => {
		if (n === 3 && field.encoder === 'normal') {
			return Decoders.VectorNormalDecoder;
		}

		// Every component goes through the field's float decoder. The two common 3-component
		// shapes keep their dedicated (WASM-accelerated) decoders.
		const component = constructorFieldHelper.findFloatDecoder(field);
		if (n === 3 && component === Decoders.NoscaleDecoder) return Decoders.VectorNoscaleDecoder;
		if (n === 3 && component === Decoders.FloatCoordDecoder) return Decoders.VectorFloatCoordDecoder;
		return { type: D_VECTOR, size: n, component };
	},
	findFloatDecoder: (field: ConstructorField): Decoder => {
		if (field.varName === 'm_flSimulationTime' || field.varName === 'm_flAnimTime') {
			return Decoders.FloatSimulationTimeDecoder;
		}

		if (field.encoder === 'coord') {
			return Decoders.FloatCoordDecoder;
		}

		if (field.encoder === 'm_flSimulationTime') {
			return Decoders.FloatSimulationTimeDecoder;
		}

		if (field.bitcount <= 0 || field.bitcount >= 32) {
			return Decoders.NoscaleDecoder;
		}

		return {
			type: D_QUANTALIZED_FLOAT,
			decoder: getQuantalizedFloat(field.bitcount, field.encodeFlags, field.lowValue, field.highValue)
		};
	},
	findUintDecoder: (field: ConstructorField): Decoder => {
		if (field.encoder === 'fixed64') return Decoders.Fixed64Decoder;
		return Decoders.Unsigned64Decoder;
	},
	findQAngleDecoder: (field: ConstructorField): Decoder => {
		if (field.encoder === 'm_angEyeAngles') {
			return Decoders.QanglePitchYawDecoder;
		}
		// 32 bits are three raw floats; fewer are fixed-point angles; none means presence bits + coords.
		if (field.bitcount >= 32) return Decoders.Qangle3Decoder;
		if (field.bitcount > 0) return { type: D_QANGLE_BITS, bits: field.bitcount };
		return Decoders.QangleVarDecoder;
	},
	decode: (reader: BitBuffer, decoder: Decoder): unknown => {
		if (typeof decoder === 'object') {
			switch (decoder.type) {
				case D_QUANTALIZED_FLOAT:
					return decodeQfloat(reader, decoder.decoder);
				case D_QANGLE_BITS:
					return [
						reader.readAngle(decoder.bits),
						reader.readAngle(decoder.bits),
						reader.readAngle(decoder.bits)
					];
				case D_VECTOR: {
					const out = new Array<unknown>(decoder.size);
					for (let i = 0; i < decoder.size; i++)
						out[i] = constructorFieldHelper.decode(reader, decoder.component);
					return out;
				}
			}
		}
		// Fast checks for the 3 most common decoder types
		if (decoder === D_UNSIGNED) return reader.ReadUVarInt32();
		if (decoder === D_BOOLEAN) return reader.readBoolean();
		if (decoder === D_NOSCALE) return reader.readFloat32LE();
		switch (decoder) {
			case D_NOSCALE:
				return reader.readFloat32LE();
			case D_FLOAT_SIMULATION_TIME:
				// Server ticks at CS2's fixed 64 Hz tick rate (1/30 was a Dota leftover).
				return reader.ReadUVarInt32() * (1 / 64);
			case D_UNSIGNED:
				return reader.ReadUVarInt32();
			case D_QANGLE3:
				return reader.decodeQangleAll3();
			case D_SIGNED:
				return reader.readVarInt32();
			case D_VECTOR_NOSCALE:
				return reader.decodeVectorNoScale();
			case D_BOOLEAN:
				return reader.readBoolean();
			case D_BASE:
				return reader.ReadUVarInt32();
			case D_CENTITY_HANDLE:
				return reader.ReadUVarInt32();
			case D_COMPONENT:
				return reader.readBoolean();
			case D_FLOAT_COORD:
				return reader.readBitCoord();
			case D_STRING:
				return reader.readString();
			case D_QANGLE_PITCH_YAW:
				return reader.decodeQanglePitchYaw();
			case D_QANGLE_VAR:
				return reader.decodeQangleVariant();
			case D_VECTOR_NORMAL:
				return reader.decodeNormalVec();
			case D_UNSIGNED64:
				return reader.readUVarInt64();
			case D_FIXED64:
				return reader.decudeUint64();
			case D_VECTOR_FLOAT_COORD:
				return reader.decodeVectorFloatCoord();
			case D_AMMO:
				return reader.decodeAmmo();
			case D_QANGLE_PRES:
				return reader.decodeQangleVariantPres();
			case D_POLYMORPHIC_POINTER:
				// -1 = no object; otherwise the index into the pointer's variants (0 = own serializer).
				return reader.readBoolean() ? reader.readUbitVar() : -1;
			case D_FIXED8_SIGNED:
				return (reader.ReadUBits(8) << 24) >> 24;
			case D_FIXED8_UNSIGNED:
				return reader.ReadUBits(8);
			case D_FIXED8_UNSIGNED64:
				return BigInt(reader.ReadUBits(8));
			case D_FIXED16_SIGNED:
				return (reader.ReadUBits(16) << 16) >> 16;
			case D_FIXED16_UNSIGNED:
				return reader.ReadUBits(16);
			case D_FIXED16_UNSIGNED64:
				return BigInt(reader.ReadUBits(16));
			case D_FIXED32_SIGNED:
				return reader.ReadUBits(32) | 0;
			case D_FIXED32_UNSIGNED:
				return reader.ReadUBits(32);
			case D_FIXED32_UNSIGNED64:
				return BigInt(reader.ReadUBits(32));
			case D_BINARY_BLOCK: {
				const length = reader.ReadUVarInt32();
				if (length > reader.RemainingBytes) throw new RangeError('Truncated binary block');
				const out = new Uint8Array(length);
				reader.readBytes(out);
				return out;
			}
			case D_CTRANSFORM:
				// CTransform wire format is Vector3 + Quaternion (~6 floats) but has not
				// been observed in CS2 demos. demofile-net throws here for the same reason;
				// mirror that — if a future demo emits the field we'll fail loud rather
				// than silently desync the bitstream.
				throw new Error(
					'CTransform decoding is not implemented — wire format unknown (no CS2 demo seen using it)'
				);
			default:
				throw Error('unknown decoder');
		}
	},
	/** Consume an unused value without allocating its array, bigint, string or binary output. */
	skip: (reader: BitBuffer, decoder: Decoder): void => {
		// Keep the switch numeric and cheap scalar reads out of its allocating-decoder fallback.
		if (typeof decoder === 'object') {
			switch (decoder.type) {
				case D_QUANTALIZED_FLOAT:
					decodeQfloat(reader, decoder.decoder);
					return;
				case D_QANGLE_BITS:
					reader.consumePeeked(decoder.bits);
					reader.consumePeeked(decoder.bits);
					reader.consumePeeked(decoder.bits);
					return;
				case D_VECTOR:
					for (let i = 0; i < decoder.size; i++) constructorFieldHelper.skip(reader, decoder.component);
					return;
			}
		}
		if (decoder === D_UNSIGNED) {
			reader.ReadUVarInt32();
			return;
		}
		if (decoder === D_BOOLEAN) {
			reader.readBoolean();
			return;
		}
		if (decoder === D_NOSCALE) {
			reader.consumePeeked(32);
			return;
		}
		switch (decoder) {
			case D_VECTOR_NOSCALE:
			case D_QANGLE3:
			case D_QANGLE_PITCH_YAW:
				// Keep component read boundaries so truncation leaves the same cursor as decode.
				reader.consumePeeked(32);
				reader.consumePeeked(32);
				reader.consumePeeked(32);
				return;
			case D_FIXED64:
				reader.skipBytesBetter(8);
				return;
			case D_FIXED8_SIGNED:
			case D_FIXED8_UNSIGNED:
			case D_FIXED8_UNSIGNED64:
				reader.consumePeeked(8);
				return;
			case D_FIXED16_SIGNED:
			case D_FIXED16_UNSIGNED:
			case D_FIXED16_UNSIGNED64:
				reader.consumePeeked(16);
				return;
			case D_FIXED32_SIGNED:
			case D_FIXED32_UNSIGNED:
			case D_FIXED32_UNSIGNED64:
				reader.consumePeeked(32);
				return;
			case D_VECTOR_NORMAL: {
				const hasX = reader.readBoolean();
				const hasY = reader.readBoolean();
				if (hasX) reader.decodeNormal();
				if (hasY) reader.decodeNormal();
				reader.readBoolean();
				return;
			}
			case D_VECTOR_FLOAT_COORD:
				reader.readBitCoord();
				reader.readBitCoord();
				reader.readBitCoord();
				return;
			case D_QANGLE_VAR: {
				const flags = reader.ReadUBits(3);
				if (flags & 1) reader.readBitCoord();
				if (flags & 2) reader.readBitCoord();
				if (flags & 4) reader.readBitCoord();
				return;
			}
			case D_QANGLE_PRES: {
				const flags = reader.ReadUBits(3);
				if (flags & 1) reader.ReadUBits(20);
				if (flags & 2) reader.ReadUBits(20);
				if (flags & 4) reader.ReadUBits(20);
				return;
			}
			case D_UNSIGNED64: {
				// Match readUVarInt64's wire validation without constructing a bigint.
				for (let count = 0; ; count++) {
					const byte = reader.ReadByte();
					if (count === 9 && byte > 1) throw new Error('MALFORMED U64');
					if (byte < 0x80) return;
				}
			}
			case D_STRING:
				while (reader.ReadByte() !== 0) {}
				return;
			case D_BINARY_BLOCK:
				reader.skipBytesBetter(reader.ReadUVarInt32());
				return;
			default:
				// Numeric values are cheap; reuse their decode and unsupported-format errors.
				constructorFieldHelper.decode(reader, decoder);
		}
	},
	findDecoder: (field: ConstructorField): Decoder => {
		const decoder = constructorFieldHelper.findBaseDecoder(field);
		// Since the 2026-11-11 CS2 update, every 8-bit integer and 8-bit enum (uint8 vector elements
		// such as m_VoxelFrameData included) is sent with the `fixed8` encoder as raw bits instead of
		// a varint; `fixed16`/`fixed32` follow the same rule. Vector lengths are unaffected.
		const fixed = FIXED_ENCODER.exec(field.encoder);
		return fixed ? fixedDecoder(decoder, Number(fixed[1])) : decoder;
	},
	/** Decoder for the field's type and name, before encoder-only wire changes such as `fixed8`. */
	findBaseDecoder: (field: ConstructorField): Decoder => {
		// A bit count of 32 means three raw floats and takes precedence over the encoder name:
		// CS2 declares CBodyComponentBaseModelEntity.m_angRotation (conveyor belts on rush_001)
		// as qangle_precise with 32 bits, and the server writes full floats. findQAngleDecoder
		// picks Qangle3Decoder for it.
		if (field.encoder === 'qangle_precise' && field.bitcount !== 32) return Decoders.QanglePresDecoder;
		// "m_OwnerOnlyPredNetFloatVariables
		if (field.varName === 'm_PredFloatVariables' || field.varName === 'm_OwnerOnlyPredNetFloatVariables') {
			return Decoders.NoscaleDecoder;
		}

		if (field.varName === 'm_OwnerOnlyPredNetVectorVariables' || field.varName === 'm_PredVectorVariables') {
			return Decoders.VectorNoscaleDecoder;
		}

		if (field.varName === 'm_iClip1') {
			return Decoders.AmmoDecoder;
		}

		// Container elements decode as the inner generic type, keeping this field's encoder, bit
		// count and range (CNetworkUtlVectorBase<CGlobalSymbol> → strings, <Vector> with `coord` →
		// coord vectors, <QAngle> with 13 bits → 13-bit angles).
		if (
			field.fieldType.genericType &&
			(field.fieldType.baseType === 'CNetworkUtlVectorBase' ||
				field.fieldType.baseType === 'CUtlVectorEmbeddedNetworkVar' ||
				field.fieldType.baseType === 'CUtlVector')
		) {
			return constructorFieldHelper.findBaseDecoder({ ...field, fieldType: field.fieldType.genericType });
		}

		const decoder = decoderMap[field.fieldType.baseType];

		if (decoder) return decoder;

		if (field.fieldType.baseType === 'float32') {
			return constructorFieldHelper.findFloatDecoder(field);
		}

		if (field.fieldType.baseType === 'Vector' || field.fieldType.baseType === 'VectorWS') {
			return constructorFieldHelper.findVectorType(field, 3);
		}

		if (field.fieldType.baseType === 'Vector2D') {
			return constructorFieldHelper.findVectorType(field, 2);
		}

		if (field.fieldType.baseType === 'Vector4D') {
			return constructorFieldHelper.findVectorType(field, 4);
		}

		if (field.fieldType.baseType === 'uint64') {
			return constructorFieldHelper.findUintDecoder(field);
		}

		if (field.fieldType.baseType === 'QAngle') {
			return constructorFieldHelper.findQAngleDecoder(field);
		}

		if (field.fieldType.baseType === 'CHandle') {
			return Decoders.UnsignedDecoder;
		}

		if (field.fieldType.baseType === 'CNetworkedQuantizedFloat') {
			return constructorFieldHelper.findFloatDecoder(field);
		}

		if (field.fieldType.baseType === 'CStrongHandle') {
			return constructorFieldHelper.findUintDecoder(field);
		}

		if (field.fieldType.baseType === 'CEntityHandle') {
			return constructorFieldHelper.findUintDecoder(field);
		}

		return Decoders.UnsignedDecoder;
	},
	traverseFields: (
		fields: (Field | null)[],
		serializerName: string,
		map: Record<number, string>,
		currentEntityId: { id: number },
		decoderMap?: Record<number, Decoder>,
		propInfoMap?: Record<number, PropInfo>,
		container?: { key: string }
	) => {
		const emitInfo = (
			id: number,
			name: string,
			decoder: Decoder,
			extras?: {
				subKey?: string;
				elementCtor?: TypedArrayCtor;
				fixedLength?: number;
				elementTsHint?: string;
				containerOverride?: string;
			}
		) => {
			map[id] = name;
			if (decoderMap) decoderMap[id] = decoder;
			if (propInfoMap) {
				const info: PropInfo = { name };
				const ck = extras?.containerOverride ?? container?.key;
				if (ck !== undefined) info.containerKey = ck;
				if (extras?.subKey) info.subKey = extras.subKey;
				if (extras?.elementCtor) info.elementCtor = extras.elementCtor;
				if (extras?.fixedLength !== undefined) info.fixedLength = extras.fixedLength;
				if (extras?.elementTsHint) info.elementTsHint = extras.elementTsHint;
				propInfoMap[id] = info;
			}
		};

		for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex++) {
			if (!fields[fieldIndex]) {
				continue;
			}

			const field = fields[fieldIndex]!;

			switch (field.type) {
				case FieldTypeEnum.Value: {
					const value = field.value as ValueField;
					const result = `${serializerName}.${value.name}`;
					emitInfo(currentEntityId.id, result, value.decoder, container ? { subKey: value.name } : undefined);
					value.prop_id = currentEntityId.id;
					currentEntityId.id++;
					break;
				}
				case FieldTypeEnum.Serializer: {
					const value = field.value as SerializerField;
					const result = `${serializerName}.${value.serializer.name}`;

					constructorFieldHelper.traverseFields(
						value.serializer.fields,
						result,
						map,
						currentEntityId,
						decoderMap,
						propInfoMap,
						container
					);
					break;
				}

				case FieldTypeEnum.Pointer: {
					const value = field.value as PointerField;
					// A polymorphic pointer's variants each get their own names (and prop ids), keyed by
					// the variant serializer; variant 0 is the pointer's own serializer.
					for (const serializer of value.variants ?? [value.serializer]) {
						constructorFieldHelper.traverseFields(
							serializer.fields,
							`${serializerName}.${serializer.name}`,
							map,
							currentEntityId,
							decoderMap,
							propInfoMap,
							container
						);
					}
					break;
				}
				case FieldTypeEnum.Array: {
					const value = field.value as ArrayField;
					const containerName = `${serializerName}.${value.varName ?? getNameExt(value.field_enum)}`;
					const elementCtor = getTypedArrayCtor(value.elementBaseType);
					// Nested containers degrade to outermost-only — wire's deeper element
					// indices can't be addressed with a single arrayIndex slot.
					const nextContainer = container ?? { key: containerName };

					switch (value.field_enum.type) {
						case FieldTypeEnum.Value: {
							const innerValue = value.field_enum.value as ValueField;
							emitInfo(currentEntityId.id, containerName, innerValue.decoder, {
								elementCtor,
								fixedLength: value.length,
								elementTsHint: value.elementBaseType,
								containerOverride: containerName
							});
							innerValue.prop_id = currentEntityId.id;
							currentEntityId.id++;
							break;
						}
						case FieldTypeEnum.Serializer: {
							const innerSer = value.field_enum.value as SerializerField;
							constructorFieldHelper.traverseFields(
								innerSer.serializer.fields,
								containerName,
								map,
								currentEntityId,
								decoderMap,
								propInfoMap,
								nextContainer
							);
							break;
						}
						default:
							break;
					}
					break;
				}
				case FieldTypeEnum.Vector: {
					const value = field.value as VectorField;
					const containerName = `${serializerName}.${value.varName ?? getNameExt(value.field_enum)}`;
					const elementCtor = getTypedArrayCtor(value.elementBaseType);
					const nextContainer = container ?? { key: containerName };
					if (value.field_enum.type === FieldTypeEnum.Serializer && !container) {
						// Serializer vectors need their own property for length updates.
						// Nested containers retain outermost-only storage; their lengths
						// must not resize the outer vector.
						value.prop_id = currentEntityId.id;
						emitInfo(currentEntityId.id++, containerName, value.decoder, {
							containerOverride: containerName
						});
					}

					switch (value.field_enum.type) {
						case FieldTypeEnum.Serializer: {
							const innerSer = value.field_enum.value as SerializerField;
							constructorFieldHelper.traverseFields(
								innerSer.serializer.fields,
								containerName,
								map,
								currentEntityId,
								decoderMap,
								propInfoMap,
								nextContainer
							);
							break;
						}
						case FieldTypeEnum.Value: {
							const innerValue = value.field_enum.value as ValueField;
							emitInfo(currentEntityId.id, containerName, innerValue.decoder, {
								elementCtor,
								elementTsHint: value.elementBaseType,
								containerOverride: containerName
							});
							innerValue.prop_id = currentEntityId.id;
							currentEntityId.id++;
							break;
						}
						default:
							break;
					}
					break;
				}
				default:
					break;
			}
		}
	},

	createField: (field: ConstructorField, serializers: Record<string, SerializerN>): Field => {
		let elementField: Field | null = null;
		// Qualify the field's leaf name with its `send_node` so inlined by-value embeds of the same
		// type (e.g. m_agentItem/m_glovesItem/m_weaponItem, each a CEconItemView flattened into the
		// parent) get distinct names instead of colliding. Empty send_node → unqualified (the norm).
		const qualified = field.sendNode ? `${field.sendNode}.${field.varName}` : field.varName;
		if (field.serializer_name) {
			const serializer = serializers[field.serializer_name];
			if (!serializer) {
				throw 'NO SERIALIZER FOUND';
			}

			if (field.category === FieldCategory.Pointer) {
				const variants = field.polymorphicTypes?.length
					? [
							serializer,
							...field.polymorphicTypes.map(name => {
								const variant = serializers[name];
								if (!variant)
									throw new Error(`Polymorphic field ${field.varName}: unknown serializer ${name}`);
								return variant;
							})
						]
					: undefined;
				elementField = new Field(FieldTypeEnum.Pointer, initPointerField(serializer, variants));
			} else {
				elementField = new Field(FieldTypeEnum.Serializer, { serializer });
			}
		} else {
			elementField = new Field(FieldTypeEnum.Value, {
				decoder: field.decoder,
				prop_id: 0,
				name: qualified
			});
		}

		if (field.category === FieldCategory.Array) {
			elementField = new Field(FieldTypeEnum.Array, {
				field_enum: elementField,
				length: field.fieldType.count ?? 0,
				varName: qualified,
				// For fixed arrays the parsed FieldType keeps the per-element base name in `baseType`.
				elementBaseType: field.fieldType.baseType
			});
		} else if (field.category === FieldCategory.Vector) {
			elementField = new Field(FieldTypeEnum.Vector, {
				field_enum: elementField,
				decoder: Decoders.UnsignedDecoder,
				varName: qualified,
				elementBaseType: field.fieldType.genericType?.baseType
			});
		}

		return elementField;
	}
};

export type ConstructorField = {
	varName: string;
	/** Dot-joined embed path (e.g. `m_agentItem`); '' for normal/recursed/direct fields. */
	sendNode: string;
	varType: string;
	serializer_name: string | null;
	/** Serializer names a polymorphic pointer can switch to (`polymorphic_types`); usually empty. */
	polymorphicTypes: string[];
	encoder: string;
	encodeFlags: number;
	bitcount: number;
	lowValue: number;
	highValue: number;
	fieldType: FieldType;

	decoder: Decoder;
	category: FieldCategory;
	fieldEnumType: Field | null;
};
