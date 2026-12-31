import type { CSVCMsg_PacketEntities } from '../../ts-proto/netmessages.js';
import { BitBuffer } from '../ubitreader.js';
import type { ClassInfo } from './classInfo.js';
import {
	constructorFieldHelper,
	Decoders,
	FieldTypeEnum,
	type Decoder,
	type Field,
	type PropInfo,
	type SerializerN,
	type TypedArray
} from './constructorFields.js';
import { generateEnum, type GetEnumType } from './brandedEnum.js';
import type { FieldPath } from './fieldPathOps.js';
import { parsePaths } from './fieldPaths.js';
import { EntityWasm, planLazyBytes } from './entityWasm.js';
import type { LazyMirror } from './lazyBytes.js';
import { CreateFlag, FIRST_ELEMENT_STORE, RecordKind, type EntityRecords, type RecordWriter } from './entityRecords.js';
import { type emit } from './types.js';
import type { EntityClassFilter } from './entityMode.js';
import { gameplayClassesFromPropNames } from './gameplayClasses.js';
import type { PropertyFilter } from './propertyFilter.js';

const NSERIALBITS = 17;

const EntityTypeEnum = generateEnum(
	{
		PlayerController: 0,
		Rules: 1,
		Projectile: 2,
		Team: 3,
		Normal: 4,
		C4: 5
	},
	'entityType'
);
export type EntityTypeEnum = GetEnumType<typeof EntityTypeEnum>;

export type Entity = {
	entityId: number;
	classId: number;
	entityType: EntityTypeEnum;
};

const getEntityType = (name: string) => {
	if (name === 'CCSPlayerController') return EntityTypeEnum.PlayerController;
	if (name === 'CCSGameRulesProxy') return EntityTypeEnum.Rules;
	if (name === 'CTeam') return EntityTypeEnum.Team;
	if (name === 'CC4') return EntityTypeEnum.C4;

	if (name.includes('Projectile') || name === 'CIncendiaryGrenade') return EntityTypeEnum.Projectile;

	return EntityTypeEnum.Normal;
};

/** How a decoded value is stored: one precomputed switch instead of optional metadata lookups per record. */
const Store = {
	/** Decode only. */
	None: 0,
	/** `props[key] = value` */
	Scalar: 1,
	Resize: 2,
	/** `props[key][index] = value`; separate kinds keep each typed array store monomorphic in V8. */
	Uint8: 3,
	Typed: 4,
	Plain: 5,
	/** `props[key][index][subKey] = value` */
	SubKey: 6
} as const;

export type FieldPlan = {
	lifecycle: boolean;
	/** A `Store` value. */
	store: number;
	/** The scalar's property name, or its container's. */
	key: string;
	subKey: string;
	/** Typed containers that grow when an element arrives before its resize. */
	growable: boolean;
	/** Number of the class's deferred byte vector this plan writes (see entityWasm.ts), or -1. */
	lazy: number;
	meta: PropInfo | undefined;
	decoder: Decoder;
	propId: number;
	isResize: boolean;
	indexDepth: number;
	children: (FieldPlan | null)[] | null;
	element: FieldPlan | null;
	/**
	 * Polymorphic pointers: children per variant (0 = the pointer's own serializer). Which one a
	 * sub-field path uses is per entity, set by the pointer's own update; `children` stays null.
	 */
	variants: (FieldPlan | null)[][] | null;
	pathError: string;
};

/** Every plan starts here, so the hot loops see a single hidden class. */
export const emptyPlan = (pathError: string): FieldPlan => ({
	lifecycle: false,
	store: Store.None,
	key: '',
	subKey: '',
	growable: false,
	lazy: -1,
	meta: undefined,
	decoder: Decoders.UnsignedDecoder,
	propId: -1,
	isResize: false,
	indexDepth: -1,
	children: null,
	element: null,
	variants: null,
	pathError
});

/** Stand-in for a field path below a polymorphic pointer, resolved when its value is decoded. */
const POLYMORPHIC_PENDING = emptyPlan('ILLEGAL PATH #6');

// Resolve metadata from this demo's class-local fields, never from serializer names
// or generated snapshots. Plans belong to one EntityParser and hold no entity storage.
const planField = (field: Field, depth: number, indexDepth: number, propInfo: (PropInfo | undefined)[]): FieldPlan => {
	const plan = emptyPlan('ILLEGAL PATH #3');
	switch (field.type) {
		case FieldTypeEnum.Value: {
			const value = (field as Field<typeof FieldTypeEnum.Value>).value;
			plan.decoder = value.decoder;
			plan.propId = value.prop_id;
			plan.indexDepth = indexDepth;
			break;
		}
		case FieldTypeEnum.Array:
		case FieldTypeEnum.Vector: {
			const value = (field as Field<typeof FieldTypeEnum.Array | typeof FieldTypeEnum.Vector>).value;
			// Nested containers retain the existing outermost-element indexing behavior.
			plan.element = planField(value.field_enum, depth + 1, indexDepth === -1 ? depth + 1 : indexDepth, propInfo);
			if (field.type === FieldTypeEnum.Vector) {
				const vector = (field as Field<typeof FieldTypeEnum.Vector>).value;
				plan.propId =
					vector.prop_id ?? (value.field_enum.type === FieldTypeEnum.Value ? plan.element.propId : -1);
				plan.isResize = plan.propId !== -1;
			}
			break;
		}
		case FieldTypeEnum.Serializer:
		case FieldTypeEnum.Pointer: {
			const value = (field as Field<typeof FieldTypeEnum.Serializer | typeof FieldTypeEnum.Pointer>).value;
			const planChildren = (fields: (Field | null)[]) =>
				fields.map(child => (child ? planField(child, depth + 1, indexDepth, propInfo) : null));
			const variants = 'variants' in value ? value.variants : undefined;
			if (variants) plan.variants = variants.map(variant => planChildren(variant.fields));
			else plan.children = planChildren(value.serializer.fields);
			plan.pathError = field.type === FieldTypeEnum.Pointer ? 'ILLEGAL PATH #2x' : 'ILLEGAL PATH #1';
			if (field.type === FieldTypeEnum.Pointer)
				plan.decoder = (field as Field<typeof FieldTypeEnum.Pointer>).value.decoder;
			break;
		}
	}
	plan.meta = plan.propId === -1 ? undefined : propInfo[plan.propId];
	plan.lifecycle =
		/m_hMyWeapons|m_hActiveWeapon|m_iAmmo|m_iItemDefinitionIndex|m_hOwnerEntity|m_hThrower|m_bIsIncGrenade|m_nExplodeEffectTickBegin|m_nSmokeEffectTickBegin/.test(
			plan.meta?.name ?? ''
		);
	setStore(plan);
	return plan;
};

const setStore = (plan: FieldPlan) => {
	const meta = plan.meta;
	plan.store = Store.None;
	if (!meta) return;
	plan.key = meta.containerKey ?? meta.name;
	plan.subKey = meta.subKey ?? '';
	plan.growable = meta.elementCtor !== undefined && meta.fixedLength === undefined;
	if (plan.isResize) plan.store = Store.Resize;
	// Elements outside a container keep their own name, exactly like a scalar.
	else if (meta.containerKey === undefined || plan.indexDepth === -1) {
		plan.store = Store.Scalar;
		plan.key = meta.name;
	} else if (meta.subKey !== undefined) plan.store = Store.SubKey;
	else if (meta.elementCtor === Uint8Array) plan.store = Store.Uint8;
	else plan.store = meta.elementCtor ? Store.Typed : Store.Plain;
};

// Make every property the filter rejects decode-only: its values are still read to keep the
// bitstream in sync, but never stored. A container goes as a whole, with its length.
const filterPlan = (plan: FieldPlan | null, stores: PropertyFilter) => {
	if (plan === null) return;
	if (plan.meta === undefined || !stores(plan.meta.containerKey ?? plan.meta.name)) {
		plan.meta = undefined;
		plan.propId = -1;
		plan.isResize = false;
		plan.lifecycle = false;
		plan.store = Store.None;
	}
	filterPlan(plan.element, stores);
	plan.children?.forEach(child => filterPlan(child, stores));
	plan.variants?.forEach(children => children.forEach(child => filterPlan(child, stores)));
};
const NO_PROPERTIES: PropertyFilter = () => false;

const GROWTH_FALLBACK = 32;

// TypedArray.set has incompatible parameter types across the union
// (ArrayLike<number> vs ArrayLike<bigint>). Caller guarantees both args come
// from the same elementCtor, so the call is safe at runtime.
const copyTyped = (dst: TypedArray, src: TypedArray) => {
	(dst as Uint8Array).set(src as unknown as Uint8Array);
};

const writeToContainer = (props: Record<string, unknown>, info: PropInfo, arrayIndex: number, value: unknown) => {
	const key = info.containerKey!;
	let arr = props[key] as unknown[] | TypedArray | undefined;
	if (arr === undefined) {
		if (info.elementCtor) {
			const len = info.fixedLength ?? Math.max(GROWTH_FALLBACK, arrayIndex + 1);
			arr = new info.elementCtor(len);
		} else {
			arr = new Array(info.fixedLength ?? 0);
		}
		props[key] = arr;
	}
	// Grow typed arrays for dynamic vectors when the element index is out of range
	// (the resize message normally arrives first, but element-before-resize is possible).
	if (info.elementCtor && info.fixedLength === undefined && arrayIndex >= (arr as TypedArray).length) {
		const newLen = Math.max((arr as TypedArray).length * 2, arrayIndex + 1);
		const grown = new info.elementCtor(newLen);
		copyTyped(grown, arr as TypedArray);
		props[key] = grown;
		arr = grown;
	}
	if (info.subKey !== undefined) {
		const plain = arr as unknown[];
		let elem = plain[arrayIndex] as Record<string, unknown> | undefined;
		if (!elem) {
			elem = {};
			plain[arrayIndex] = elem;
		}
		elem[info.subKey] = value;
	} else if (arr instanceof Uint8Array) {
		// Its own site: V8 has no fast path for typed arrays in a megamorphic store.
		arr[arrayIndex] = value as number;
	} else if (info.elementCtor) {
		(arr as TypedArray)[arrayIndex] = value as number;
	} else {
		(arr as unknown[])[arrayIndex] = value;
	}
	return arr;
};

const resizeContainer = (props: Record<string, unknown>, info: PropInfo, newLen: number) => {
	const key = info.containerKey ?? info.name;
	const existing = props[key];
	if (info.elementCtor) {
		const next = new info.elementCtor(newLen);
		if (existing && (existing as TypedArray).buffer instanceof ArrayBuffer) {
			const prev = existing as TypedArray;
			copyTyped(next, prev.subarray(0, Math.min(prev.length, newLen)) as TypedArray);
		}
		props[key] = next;
	} else if (Array.isArray(existing)) {
		existing.length = newLen;
	} else {
		props[key] = new Array(newLen);
	}
};

/**
 * Apply a decoded entity-field update to an entity's `properties` bag. Dispatches
 * to the right storage helper based on `meta`/`arrayIndex`/`isResize`:
 *   - resize message  → grow / shrink the container at `meta.containerKey`
 *   - container write → assign element at `meta.containerKey`[`arrayIndex`]
 *                       (with `meta.subKey` for vector-of-serializer sub-fields)
 *   - scalar write    → assign `props[meta.name]`
 *
 * Shared by direct updates and the `entityupdated` listener. Consecutive direct
 * container writes have an update-local fast path; allocation and growth still
 * go through writeToContainer.
 */
export const applyPropUpdate = (
	props: Record<string, unknown>,
	meta: PropInfo,
	value: unknown,
	arrayIndex: number,
	isResize: boolean
) => {
	if (isResize) {
		resizeContainer(props, meta, value as number);
	} else if (meta.containerKey !== undefined && arrayIndex !== -1) {
		writeToContainer(props, meta, arrayIndex, value);
	} else {
		props[meta.name] = value;
	}
};

/** How the main thread stores one property; see recordPlans(). */
type RecordPlan = { name: string; key: string; subKey: string; growable: boolean; meta: PropInfo };

/** Where the main thread applies pipeline records: the reader's entities and the schema metadata. */
export type RecordTarget = {
	entities: (
		{ className: string; classId: number; entityType: number; properties: Record<string, unknown> } | undefined
	)[];
	/** By prop id. */
	plans: (RecordPlan | undefined)[];
	classes: { name: string }[];
	onLifecycleUpdate?: (entityId: number) => void;
	lazy: LazyMirror;
};
/** Read position in a batch, carried from job to job. */
export type RecordCursor = { int: number; float: number; log: number };

export const recordPlans = (propInfoById: readonly (PropInfo | undefined)[]): (RecordPlan | undefined)[] =>
	Array.from(propInfoById, meta =>
		meta
			? {
					name: meta.name,
					key: meta.containerKey ?? meta.name,
					subKey: meta.subKey ?? '',
					growable: meta.elementCtor !== undefined && meta.fixedLength === undefined,
					meta
				}
			: undefined
	);

const recordStrings = new TextDecoder();

/** Values other than numbers, booleans and 3-vectors. Moves the cursor past them. */
const readRecordValue = (batch: EntityRecords, cursor: RecordCursor, kind: number): unknown => {
	const { ints, floats, bytes } = batch;
	const a = ints[cursor.int++]!;
	if (kind === RecordKind.Numbers) {
		cursor.float += a;
		return Array.from(floats.subarray(cursor.float - a, cursor.float));
	}
	const b = ints[cursor.int++]!;
	if (kind === RecordKind.BigInt) return b === 0 ? BigInt(a >>> 0) : (BigInt(b >>> 0) << 32n) | BigInt(a >>> 0);
	return kind === RecordKind.String ? recordStrings.decode(bytes.subarray(a, a + b)) : bytes.slice(a, a + b);
};

/**
 * Apply records up to `end` of a pipeline batch exactly as the direct-write parser applies its
 * updates, and collect the entitycreated / entitydeleted events in order. This loop only takes
 * updates of existing entities; the first create or delete hands the job to applyLifecycleRecords,
 * for the reason given at EntityParser.applyLifecyclePacket.
 */
export const applyEntityRecords = (
	batch: EntityRecords,
	cursor: RecordCursor,
	end: number,
	target: RecordTarget,
	events: [string, unknown][]
) => {
	const { ints, floats } = batch;
	const { entities, plans, onLifecycleUpdate } = target;
	let i = cursor.int;
	let f = cursor.float;
	let entityId = -1;
	let props: Record<string, unknown> | undefined;
	// The last container written for this entity, by key.
	let containerKey = '';
	let container: unknown[] | TypedArray | undefined;
	// Literal kinds and stores: the loop runs ~6M times per match (see RecordKind and Store).
	while (i < end) {
		const head = ints[i]!;
		const kind = head & 15;
		if (kind >= 7) {
			cursor.int = i;
			cursor.float = f;
			if (kind === 8 || kind === 9) return applyLifecycleRecords(batch, cursor, end, target, events);
			applyLazyRecord(batch, cursor, target);
			i = cursor.int;
			continue;
		}
		const id = head >>> 8;
		if (id !== entityId) {
			entityId = id;
			props = entities[id]?.properties;
			container = undefined;
		}
		const plan = plans[ints[i + 1]!]!;
		const store = (head >> 4) & 7;
		i += 2;
		let index = -1;
		if (store >= 3) index = ints[i++]!;
		let result: unknown;
		if (kind === 0) result = floats[f++]!;
		else if (kind === 1) result = ints[i++] !== 0;
		else if (kind === 2) {
			result = [floats[f]!, floats[f + 1]!, floats[f + 2]!];
			f += 3;
		} else {
			cursor.int = i;
			cursor.float = f;
			result = readRecordValue(batch, cursor, kind);
			i = cursor.int;
			f = cursor.float;
		}
		if (!props) continue;
		if (head & 128) onLifecycleUpdate?.(id);
		if (store === 1) {
			container = undefined;
			props[plan.name] = result;
			continue;
		}
		if (store === 2) {
			container = undefined;
			resizeContainer(props, plan.meta, result as number);
			continue;
		}
		if (
			container === undefined ||
			containerKey !== plan.key ||
			(plan.growable && index >= (container as TypedArray).length)
		) {
			container = writeToContainer(props, plan.meta, index, result);
			containerKey = plan.key;
		} else if (store === 3) (container as Uint8Array)[index] = result as number;
		else if (store === 4) (container as Uint32Array)[index] = result as number;
		else if (store === 5) (container as unknown[])[index] = result;
		else {
			const elements = container as Record<string, unknown>[];
			let element = elements[index];
			if (!element) elements[index] = element = {};
			element[plan.subKey] = result;
		}
	}
	cursor.int = i;
	cursor.float = f;
};

/** Log and Define records: deferred byte vectors. */
const applyLazyRecord = (batch: EntityRecords, cursor: RecordCursor, target: RecordTarget) => {
	const { ints } = batch;
	const i = cursor.int;
	if ((ints[i]! & 15) === RecordKind.Log) {
		target.lazy.apply(batch.log, cursor.log, ints[i + 1]!);
		cursor.log = ints[i + 1]!;
		cursor.int = i + 2;
		return;
	}
	const id = ints[i]! >>> 8;
	const entity = target.entities[id];
	if (entity) target.lazy.define(id, entity.properties, target.plans[ints[i + 1]!]!.meta, ints[i + 2]!);
	cursor.int = i + 3;
};

/** The rest of a job that creates or deletes entities. */
const applyLifecycleRecords = (
	batch: EntityRecords,
	cursor: RecordCursor,
	end: number,
	target: RecordTarget,
	events: [string, unknown][]
) => {
	const { ints, floats } = batch;
	const { entities } = target;
	while (cursor.int < end) {
		const head = ints[cursor.int]!;
		const kind = head & 15;
		const id = head >>> 8;
		if (kind === RecordKind.Create) {
			const classId = ints[cursor.int + 1]!;
			const flags = ints[cursor.int + 3]!;
			const className = target.classes[classId]!.name;
			const entityType = getEntityType(className);
			target.lazy.releaseEntity(id);
			if (flags & CreateFlag.Stored) {
				const existing = flags & CreateFlag.Refresh ? entities[id] : undefined;
				if (existing) existing.properties = {};
				else entities[id] = { classId, entityType, className, properties: {} };
			}
			if (!(flags & CreateFlag.Refresh))
				events.push(['entitycreated', [id, classId, entityType, className, ints[cursor.int + 2]!]]);
			cursor.int += 4;
			continue;
		}
		if (kind === RecordKind.Delete) {
			target.lazy.releaseEntity(id);
			entities[id] = undefined;
			events.push(['entitydeleted', id]);
			cursor.int++;
			continue;
		}
		if (kind === RecordKind.Log || kind === RecordKind.Define) {
			applyLazyRecord(batch, cursor, target);
			continue;
		}
		const plan = target.plans[ints[cursor.int + 1]!]!;
		const store = (head >> 4) & 7;
		cursor.int += 2;
		const index = store >= FIRST_ELEMENT_STORE ? ints[cursor.int++]! : -1;
		let value: unknown;
		if (kind === RecordKind.Number) value = floats[cursor.float++]!;
		else if (kind === RecordKind.Boolean) value = ints[cursor.int++] !== 0;
		else if (kind === RecordKind.Vector3) {
			value = Array.from(floats.subarray(cursor.float, cursor.float + 3));
			cursor.float += 3;
		} else value = readRecordValue(batch, cursor, kind);
		const props = entities[id]?.properties;
		if (!props) continue;
		if (head & 128) target.onLifecycleUpdate?.(id);
		if (store === Store.Scalar) props[plan.name] = value;
		else if (store === Store.Resize) resizeContainer(props, plan.meta, value as number);
		else writeToContainer(props, plan.meta, index, value);
	}
};

export class EntityParser {
	private updates: FieldPlan[] = [];
	private arrayIndices: number[] = [];
	/** Full field paths of POLYMORPHIC_PENDING updates, by update index. */
	private pendingPaths: number[][] = [];
	/** Per entity: the active variant of each polymorphic pointer plan (-1 = no object). */
	private polymorphicStates = new Map<number, Map<FieldPlan, number>>();
	/** Serial of each live entity, to tell a snapshot refresh from a new entity. */
	private serials: (number | undefined)[] = [];
	private plans = new WeakMap<SerializerN, (FieldPlan | null)[]>();
	private planSerializer: SerializerN | null = null;
	private planRoots: (FieldPlan | null)[] = [];
	private wasm: EntityWasm | null | undefined;
	/** Scratch path; resolved plans and full-width indices are saved before reading any values. */
	public fieldPath: FieldPath = { path: [-1, 0, 0, 0, 0, 0, 0], last: 0 };
	private entities: { [EntityId: number]: number }; // Record<number, Entity>;
	private cachedBitBuffer = new BitBuffer(new Uint8Array(0));
	private cachedBitBuffer2 = new BitBuffer(new Uint8Array(0));
	public tick = 0;
	public onLifecycleUpdate?: (entityId: number) => void;
	public directEntities:
		{ className: string; classId: number; entityType: number; properties: Record<string, unknown> }[] | null = null;
	/** Property metadata indexed by prop id for direct entity updates. */
	public directPropInfoById: (PropInfo | undefined)[] | null = null;
	public onlyGameRules = false;
	/**
	 * Record mode (the pipeline worker): creates, deletes and values become records for the main
	 * thread instead of entity events and direct writes. Set `directEntities` to an empty array so
	 * the WASM fast path stays enabled.
	 */
	public records: RecordWriter | null = null;
	/** Record mode: entities whose properties are stored (all, or game rules only). */
	private storedEntities: boolean[] = [];
	/**
	 * Which classes store properties. Set before the first entity packet. The raw parser stores
	 * everything; ParseSession applies the public `'gameplay'` default.
	 */
	public classFilter: EntityClassFilter = 'all';
	private classNames: ReadonlySet<string> | null = null;
	/** Which properties stored classes keep; null keeps all. Set before the first entity packet. */
	public propertyFilter: PropertyFilter | null = null;
	/** Width of the class-id field on entity creation. See `classIdBitWidth` in classInfo.ts. */
	private readonly classIdBits: number;
	constructor(
		private classInfo: ClassInfo,
		private enqueueEvent: emit
	) {
		this.classIdBits = classInfo.classIdBits;
		this.entities = {};
	}

	decodeEntityUpdate = (reader: BitBuffer, entityId: number, nUpdates: number) => {
		const entityClassId = this.entities[entityId];

		if (entityClassId === undefined) {
			throw new Error(`No entiy with id ${entityId}`);
		}
		const cls = this.classInfo.classes[entityClassId];

		if (!cls) {
			throw 'No class';
		}
		if (this.records) return this.recordEntityUpdate(reader, entityId, nUpdates, cls.serializer);

		const updates = this.updates;
		const directEntities = this.directEntities;
		// Hoist per-entity lookups outside the hot loop: entityId is constant for this
		// call, so directEntities[entityId] cannot change between iterations.
		const ent = directEntities ? directEntities[entityId] : null;
		const entProps = ent ? ent.properties : null;
		const propNameById = this.classInfo.propNameById;
		const propInfoById = this.directPropInfoById;
		// Custom direct-write metadata still uses its own table; the normal session
		// uses the same schema metadata that was resolved when building the plans.
		const cachedMetadata = propInfoById === this.classInfo.propInfoById;
		const emitEntityUpdates = !directEntities; // emit only when no direct-write target
		// Update-local only: callers can replace properties or arrays between entity updates.
		let containerKey: string | undefined;
		let container: unknown[] | TypedArray | undefined;

		// Select the value consumer once per entity, not once per field.
		if (entProps) {
			let i = 0;
			while (i < nUpdates) {
				let info = updates[i]!;
				if (info === POLYMORPHIC_PENDING) info = this.resolvePolymorphic(entityId, cls.serializer, i);
				if (info.variants) {
					this.decodePolymorphic(reader, entityId, info);
					i++;
					continue;
				}
				const arrayIndex = this.arrayIndices[i]!;
				const meta = cachedMetadata ? info.meta : info.propId !== -1 ? propInfoById![info.propId] : undefined;
				if (meta !== undefined) {
					if (info.lifecycle) this.onLifecycleUpdate?.(entityId);
					const result = constructorFieldHelper.decode(reader, info.decoder);
					if (
						info.lazy !== -1 &&
						this.wasm?.writeLazy(entProps, entityId, info, arrayIndex, result as number)
					) {
						i++;
						continue;
					}
					if (meta.containerKey !== undefined && arrayIndex !== -1 && !info.isResize) {
						if (
							containerKey !== meta.containerKey ||
							container === undefined ||
							(meta.elementCtor && meta.fixedLength === undefined && arrayIndex >= container.length)
						) {
							container = writeToContainer(entProps, meta, arrayIndex, result);
							containerKey = meta.containerKey;
						} else if (meta.subKey !== undefined) {
							const elements = container as Record<string, unknown>[];
							let element = elements[arrayIndex];
							if (!element) elements[arrayIndex] = element = {};
							element[meta.subKey] = result;
						} else {
							(container as unknown[])[arrayIndex] = result;
						}
					} else {
						containerKey = undefined;
						if (info.isResize) resizeContainer(entProps, meta, result as number);
						else entProps[meta.name] = result;
					}
				} else {
					constructorFieldHelper.skip(reader, info.decoder);
				}
				i++;
			}
			return i;
		}
		let i = 0;
		while (i < nUpdates) {
			let info = updates[i]!;
			if (info === POLYMORPHIC_PENDING) info = this.resolvePolymorphic(entityId, cls.serializer, i);
			if (info.variants) {
				this.decodePolymorphic(reader, entityId, info);
				i++;
				continue;
			}
			const arrayIndex = this.arrayIndices[i]!;
			if (info.propId !== -1 && emitEntityUpdates && propNameById[info.propId] !== undefined) {
				const result = constructorFieldHelper.decode(reader, info.decoder);
				this.enqueueEvent('entityupdated', {
					entityId,
					propId: info.propId,
					value: result,
					arrayIndex: arrayIndex === -1 ? undefined : arrayIndex,
					isResize: info.isResize ? true : undefined
				});
			} else {
				constructorFieldHelper.skip(reader, info.decoder);
			}

			i++;
		}
		return i;
	};

	checkEntityType = (classId: number) => {
		const cls = this.classInfo.classes[classId];
		if (!cls) throw 'NO CLASS';
		return getEntityType(cls.name);
	};

	writeFp(fp_src: FieldPath, idx: number, serializer: SerializerN) {
		if (idx >= 8192) throw new Error('Too many entity field paths');
		if (this.planSerializer !== serializer) {
			const roots = this.getPlans(serializer);
			this.planSerializer = serializer;
			this.planRoots = roots;
		}
		const root = this.planRoots[fp_src.path[0]];
		if (!root) throw 'Noo field';
		let plan: FieldPlan = root;
		for (let depth = 1; depth <= fp_src.last; depth++) {
			if (plan.variants) {
				// Below a polymorphic pointer the layout depends on the entity's active type, which an
				// earlier value of this same update may switch. Resolve when the value is decoded.
				this.updates[idx] = POLYMORPHIC_PENDING;
				this.pendingPaths[idx] = fp_src.path.slice(0, fp_src.last + 1);
				this.arrayIndices[idx] = -1;
				return;
			}
			const child: FieldPlan | null | undefined = plan.element ?? plan.children?.[fp_src.path[depth]!];
			if (!child) throw plan.pathError;
			plan = child;
		}
		this.updates[idx] = plan;
		this.arrayIndices[idx] = plan.indexDepth === -1 ? -1 : fp_src.path[plan.indexDepth]!;
	}

	private resolvePolymorphic(entityId: number, serializer: SerializerN, idx: number): FieldPlan {
		const path = this.pendingPaths[idx]!;
		const states = this.polymorphicStates.get(entityId);
		let plan = this.getPlans(serializer)[path[0]!];
		if (!plan) throw 'Noo field';
		for (let depth = 1; depth < path.length; depth++) {
			let children: (FieldPlan | null)[] | null = plan.children;
			if (plan.variants) {
				children = plan.variants[states?.get(plan) ?? -1] ?? null;
				if (!children)
					throw new Error(
						`Field path ${path.join('/')} is below a polymorphic pointer without an active type: corrupt or desynced entity data`
					);
			}
			const child: FieldPlan | null | undefined = plan.element ?? children?.[path[depth]!];
			if (!child) throw plan.pathError;
			plan = child;
		}
		this.arrayIndices[idx] = plan.indexDepth === -1 ? -1 : path[plan.indexDepth]!;
		return plan;
	}

	private setPolymorphic(entityId: number, plan: FieldPlan, variant: number) {
		let states = this.polymorphicStates.get(entityId);
		if (!states) this.polymorphicStates.set(entityId, (states = new Map()));
		states.set(plan, variant);
	}

	/** The JS decode path switched a polymorphic pointer: keep the WASM copy in step. */
	private decodePolymorphic(reader: BitBuffer, entityId: number, plan: FieldPlan) {
		const variant = constructorFieldHelper.decode(reader, plan.decoder) as number;
		this.setPolymorphic(entityId, plan, variant);
		this.wasm?.setVariant(entityId, plan, variant);
	}

	/** Record mode: like the direct-write loop, but values become records. */
	private recordEntityUpdate(reader: BitBuffer, entityId: number, nUpdates: number, serializer: SerializerN) {
		const records = this.records!;
		const stored = this.storedEntities[entityId] === true;
		const updates = this.updates;
		let i = 0;
		while (i < nUpdates) {
			let info = updates[i]!;
			if (info === POLYMORPHIC_PENDING) info = this.resolvePolymorphic(entityId, serializer, i);
			if (info.variants) {
				this.decodePolymorphic(reader, entityId, info);
			} else if (stored && info.meta !== undefined) {
				const index = this.arrayIndices[i]!;
				const value = constructorFieldHelper.decode(reader, info.decoder);
				if (info.lazy !== -1 && this.wasm?.writeLazy(null, entityId, info, index, value as number)) {
					this.recordLog();
					this.recordDefine(this.wasm, entityId, info);
				} else records.value(entityId, info, index, value);
			} else {
				constructorFieldHelper.skip(reader, info.decoder);
			}
			i++;
		}
		return i;
	}

	/** Record mode: copy the WASM results of stored properties instead of applying them. */
	private recordWasmUpdates(wasm: EntityWasm, count: number, out: RecordWriter) {
		const records = wasm.records;
		const values = wasm.values;
		const plans = wasm.plans;
		for (let i = 0, r = 0, d = 0; i < count; i++, r += 14, d += 7) {
			const plan = records[r]!;
			if (plan === 0) {
				this.applyLifecycle(wasm, r);
				continue;
			}
			const entityId = records[r + 1]!;
			const info = plans[plan]!;
			if (info.variants) {
				this.setPolymorphic(entityId, info, values[d + 4]!);
				continue;
			}
			// Classes that are not stored have no stores in their plans.
			if (info.store === 0) continue;
			const index = values[d + 1]!;
			const kind = records[r + 4]!;
			if (kind === 0) out.number(entityId, info, index, values[d + 4]!);
			else if (kind === 1) out.boolean(entityId, info, index, values[d + 4] !== 0);
			else if (kind === 2) out.vector(entityId, info, index, values[d + 4]!, values[d + 5]!, values[d + 6]!);
			else if (kind === 3) out.bigint(entityId, info, index, records[r + 5]!, records[r + 6]!);
			else if (kind === 6) this.recordDefine(wasm, entityId, info);
			else {
				const start = values[d + 4]!;
				out.raw(entityId, info, index, kind, wasm.bytes.subarray(start, start + values[d + 5]!));
			}
		}
	}

	/** Record mode: slot changes must be replayed before the records that depend on them. */
	private recordLog() {
		const entries = this.wasm?.takeLog();
		if (entries?.length) this.records!.replay(entries);
	}

	private recordDefine(wasm: EntityWasm, entityId: number, info: FieldPlan) {
		const slot = wasm.claimLazy(entityId, info);
		if (slot) this.records!.define(entityId, info.propId, slot);
	}

	/** The demo's gameplay classes, which every filter stores (see gameplayClasses.ts). */
	private gameplayClasses: ReadonlySet<string> | null = null;

	/** Whether a class keeps its properties under the class filter. */
	storesClass(name: string) {
		const filter = this.classFilter;
		if (filter === 'all') return true;
		this.gameplayClasses ??= gameplayClassesFromPropNames(
			this.classInfo.classes.flatMap(cls => (cls ? [cls.name] : [])),
			this.classInfo.propNameById
		);
		if (this.gameplayClasses.has(name)) return true;
		if (filter === 'gameplay') return false;
		if (typeof filter === 'function') return filter(name);
		return (this.classNames ??= new Set(filter)).has(name);
	}

	private getPlans(serializer: SerializerN) {
		let roots = this.plans.get(serializer);
		if (!roots) {
			roots = serializer.fields.map(field =>
				field ? planField(field, 0, -1, this.classInfo.propInfoById) : null
			);
			const stored = this.onlyGameRules
				? getEntityType(serializer.name) === EntityTypeEnum.Rules
				: this.storesClass(serializer.name);
			const stores = stored ? this.propertyFilter : NO_PROPERTIES;
			if (stores) roots.forEach(root => filterPlan(root, stores));
			if (stored) planLazyBytes(roots);
			this.plans.set(serializer, roots);
		}
		return roots;
	}

	createEntity = (reader: BitBuffer, entityId: number, baselines: Uint8Array[]) => {
		const classId = reader.ReadUBits(this.classIdBits);

		const serial = reader.ReadUBits(NSERIALBITS);

		reader.ReadUVarInt32();
		this.checkEntityType(classId);
		if (entityId > 100000) {
			throw 'Possible OOM';
		}
		this.enterEntity(entityId, classId, serial);
		this.wasm?.setEntity(entityId, classId, true);

		if (baselines !== null) {
			const baseline = baselines[classId];
			if (baseline) {
				const baselineReader = this.cachedBitBuffer.setTo(baseline);
				this.updateEntity(baselineReader, entityId);
			}
		}
	};

	/** Create or refresh an entity with empty properties. */
	private enterEntity(entityId: number, classId: number, serial: number) {
		const cls = this.classInfo.classes[classId]!;
		const entityType = getEntityType(cls.name);
		// FullPacket snapshots (about once a minute) and PVS re-entry re-send a live entity as a
		// create with its current serial. Its state is still rebuilt from baseline + sent values,
		// exactly as a seek restores it, but it is the same entity: no second entitycreated.
		const refresh = this.entities[entityId] === classId && this.serials[entityId] === serial;
		if (this.records) {
			const stored = !this.onlyGameRules || entityType === EntityTypeEnum.Rules;
			this.storedEntities[entityId] = stored;
			this.records.create(
				entityId,
				classId,
				serial,
				(refresh ? CreateFlag.Refresh : 0) | (stored ? CreateFlag.Stored : 0)
			);
		} else if (!refresh) this.enqueueEvent('entitycreated', [entityId, classId, entityType, cls.name, serial]);
		this.serials[entityId] = serial;

		this.entities[entityId] = classId;
		// A (re)created entity starts without active polymorphic types; its baseline sets them.
		this.polymorphicStates.delete(entityId);

		// For direct-write mode, also populate the DemoReader's entity immediately
		if (this.directEntities && !this.records && (!this.onlyGameRules || entityType === EntityTypeEnum.Rules)) {
			const existing = refresh ? this.directEntities[entityId] : undefined;
			// A refresh keeps the entity object callers may hold; only its properties are rebuilt.
			if (existing) existing.properties = {};
			else
				this.directEntities[entityId] = {
					classId,
					entityType,
					className: cls.name,
					properties: {}
				};
		}
	}

	private leaveEntity(entityId: number) {
		this.entities[entityId] = undefined as any;
		this.serials[entityId] = undefined;
		this.polymorphicStates.delete(entityId);
		if (this.records) {
			this.storedEntities[entityId] = false;
			this.records.remove(entityId);
			return;
		}
		if (this.directEntities) this.directEntities[entityId] = undefined as any;
		this.enqueueEvent('entitydeleted', entityId);
	}

	/** A record without a field plan: the entity's slots and properties change hands here. */
	private applyLifecycle(wasm: EntityWasm, r: number) {
		const records = wasm.records;
		const entityId = records[r + 1]!;
		wasm.releaseBlock(records[r + 7]! | 0);
		// Literal kinds: 8 = create, 9 = delete.
		if (records[r + 4] === 8) this.enterEntity(entityId, records[r + 6]!, records[r + 5]!);
		else this.leaveEntity(entityId);
	}

	updateEntity = (reader: BitBuffer, entityId: number) => {
		const classId = this.entities[entityId];
		if (classId === undefined) throw new Error(`No entiy with id ${entityId}`);
		const cls = this.classInfo.classes[classId];
		if (!cls) throw 'No class';
		const nUpdates = parsePaths(reader, this, cls.serializer);
		this.decodeEntityUpdate(reader, entityId, nUpdates);
	};

	/** Create the WASM decoder on first use; false when this parser has to decode in JS. */
	private prepareWasm(): boolean {
		if (!this.directEntities || this.directPropInfoById !== this.classInfo.propInfoById) return false;
		if (this.wasm === undefined) {
			try {
				this.wasm = new EntityWasm(
					classId => this.getPlans(this.classInfo.classes[classId]!.serializer),
					this.classIdBits,
					true,
					this.records !== null
				);
				for (const [id, classId] of Object.entries(this.entities))
					if (classId !== undefined) this.wasm.setEntity(Number(id), classId);
				for (const [id, states] of this.polymorphicStates)
					for (const [plan, variant] of states) this.wasm.setVariant(id, plan, variant);
			} catch {
				this.wasm = null;
			}
		}
		if (this.wasm && !this.wasm.enabled) this.wasm = null;
		return this.wasm != null;
	}

	private applyRecords(wasm: EntityWasm, count: number) {
		if (this.records) this.recordWasmUpdates(wasm, count, this.records);
		else if (wasm.changedEntities) this.applyLifecyclePacket(wasm, count);
		else this.applyWasmUpdates(wasm, count);
	}

	/**
	 * Decode and apply an entity message where it lies in its network packet, `bit` bits in. False
	 * (with nothing applied) means it has to go through CSVCMsg_PacketEntities and parseEntityPacket.
	 */
	parseEntityMessage(data: Uint8Array, bit: number, length: number, baselines: Uint8Array[]): boolean {
		if (!this.prepareWasm()) return false;
		const count = this.wasm!.decodeAt(data, bit, length, baselines);
		if (this.records) this.recordLog();
		if (count < 0) return false;
		this.applyRecords(this.wasm!, count);
		return true;
	}

	parseEntityPacket = (msg: CSVCMsg_PacketEntities, baseline: Uint8Array[], validateSnapshot = false) => {
		if (!validateSnapshot && this.prepareWasm()) {
			const count = this.wasm!.decode(msg, baseline);
			if (this.records) this.recordLog();
			if (count >= 0) {
				this.applyRecords(this.wasm!, count);
				return msg.legacy_is_delta !== true && (msg.updated_entries ?? 0) > 0;
			}
		}
		let independent = msg.legacy_is_delta !== true && (msg.updated_entries ?? 0) > 0;
		const reader = this.cachedBitBuffer2.setTo(msg.entity_data!);
		const hasPvsVisBits = msg.has_pvs_vis_bits_deprecated ?? 0;

		let entityId = -1;
		const max = msg.updated_entries!;

		for (let i = 0; i < max; i++) {
			entityId += 1 + reader.readUbitVar();

			const updateType = reader.ReadUBits(2);
			if (validateSnapshot && updateType !== 0b10) independent = false;

			if ((updateType & 0b01) !== 0) {
				if (updateType === 0b11) {
					this.wasm?.deleteEntity(entityId);
					this.leaveEntity(entityId);
				}
			} else if (updateType === 0b10) {
				this.createEntity(reader, entityId, baseline);
				this.updateEntity(reader, entityId);
			} else {
				if (hasPvsVisBits > 0) {
					const deltaCmd = reader.ReadUBits(2);
					if ((deltaCmd & 0x1) === 1) {
						continue;
					}
				}
				this.updateEntity(reader, entityId);
			}
		}
		return independent;
	};

	/** Parsing is over: entities outlive this decoder. */
	release() {
		this.wasm?.releaseAllLazy();
	}

	/**
	 * Apply a packet that creates or deletes entities, or switches a polymorphic pointer. Kept apart
	 * from the update loop on purpose: these packets are 1% of the total but come first and carry
	 * tens of thousands of property additions, and JSC then specializes a shared loop for them.
	 */
	private applyLifecyclePacket(wasm: EntityWasm, count: number) {
		const records = wasm.records;
		const values = wasm.values;
		let entityId = -1;
		let props: Record<string, unknown> | undefined;
		for (let i = 0, r = 0, d = 0; i < count; i++, r += 14, d += 7) {
			const plan = records[r]!;
			const id = records[r + 1]!;
			if (plan === 0) {
				this.applyLifecycle(wasm, r);
				entityId = -1;
				continue;
			}
			if (id !== entityId) {
				entityId = id;
				props = this.directEntities![id]?.properties;
			}
			const info = wasm.plans[plan]!;
			if (info.variants) {
				this.setPolymorphic(id, info, values[d + 4]!);
				continue;
			}
			if (!props || info.store === 0) continue;
			if (info.lifecycle) this.onLifecycleUpdate?.(id);
			const kind = records[r + 4];
			if (kind === 6) {
				wasm.defineLazy(props, id, info);
				continue;
			}
			const value = kind === 0 ? values[d + 4]! : wasm.value(i);
			// Literal Store values, as in applyWasmUpdates.
			if (info.store === 1) props[info.key] = value;
			else if (info.store === 2) resizeContainer(props, info.meta!, value as number);
			else writeToContainer(props, info.meta!, values[d + 1]!, value);
		}
	}

	private applyWasmUpdates(wasm: EntityWasm, count: number) {
		// Hot loop (~24M records on a full match): keep the record views and callbacks in locals.
		const records = wasm.records;
		const values = wasm.values;
		const plans = wasm.plans;
		const directEntities = this.directEntities!;
		const onLifecycleUpdate = this.onLifecycleUpdate;
		let entityId = -1;
		let props: Record<string, unknown> | undefined;
		// The last container written for this entity, by key.
		let containerKey = '';
		let container: unknown[] | TypedArray | undefined;
		for (let i = 0, r = 0, d = 0; i < count; i++, r += 14, d += 7) {
			const id = records[r + 1]!;
			if (id !== entityId) {
				entityId = id;
				props = directEntities[id]?.properties;
				container = undefined;
			}
			if (!props) continue;
			const info = plans[records[r]!]!;
			const store = info.store;
			if (store === 0) continue;
			if (info.lifecycle) onLifecycleUpdate?.(entityId);
			// Numbers, booleans and 3-vectors inline; bigints, strings and bytes use value().
			const kind = records[r + 4];
			if (kind === 6) {
				wasm.defineLazy(props, id, info);
				continue;
			}
			const result =
				kind === 0
					? values[d + 4]!
					: kind === 1
						? values[d + 4] !== 0
						: kind === 2
							? [values[d + 4]!, values[d + 5]!, values[d + 6]!]
							: wasm.value(i);
			// Literal Store values: the loop runs ~20M times per match.
			if (store === 1) {
				container = undefined;
				props[info.key] = result;
				continue;
			}
			if (store === 2) {
				container = undefined;
				resizeContainer(props, info.meta!, result as number);
				continue;
			}
			const index = values[d + 1]!;
			if (
				container === undefined ||
				containerKey !== info.key ||
				(info.growable && index >= (container as TypedArray).length)
			) {
				container = writeToContainer(props, info.meta!, index, result);
				containerKey = info.key;
			} else if (store === 3) (container as Uint8Array)[index] = result as number;
			else if (store === 4) (container as Uint32Array)[index] = result as number;
			else if (store === 5) (container as unknown[])[index] = result;
			else {
				const elements = container as Record<string, unknown>[];
				let element = elements[index];
				if (!element) elements[index] = element = {};
				element[info.subKey] = result;
			}
		}
	}
}
