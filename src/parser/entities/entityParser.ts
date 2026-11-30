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
import { EntityWasm } from './entityWasm.js';
import {
	CreateFlag,
	FLOAT_STRIDE,
	INT_STRIDE,
	RecordKind,
	UpdateFlag,
	type EntityRecords,
	type RecordWriter
} from './entityRecords.js';
import { type EntityClassFilter, type emit } from './types.js';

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

export type FieldPlan = {
	lifecycle: boolean;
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
	variants?: (FieldPlan | null)[][] | null;
	pathError: string;
};

/** Stand-in for a field path below a polymorphic pointer, resolved when its value is decoded. */
const POLYMORPHIC_PENDING: FieldPlan = {
	lifecycle: false,
	meta: undefined,
	decoder: Decoders.UnsignedDecoder,
	propId: -1,
	isResize: false,
	indexDepth: -1,
	children: null,
	element: null,
	variants: null,
	pathError: 'ILLEGAL PATH #6'
};

// Resolve metadata from this demo's class-local fields, never from serializer names
// or generated snapshots. Plans belong to one EntityParser and hold no entity storage.
const planField = (field: Field, depth: number, indexDepth: number, propInfo: (PropInfo | undefined)[]): FieldPlan => {
	const plan: FieldPlan = {
		lifecycle: false,
		meta: undefined,
		decoder: Decoders.UnsignedDecoder,
		propId: -1,
		isResize: false,
		indexDepth: -1,
		children: null,
		element: null,
		variants: null,
		pathError: 'ILLEGAL PATH #3'
	};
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
	return plan;
};

// Classes that store properties under the default `'gameplay'` filter: the players, teams, game
// rules, C4, weapons, grenades and projectiles that helpers and synthetic events read. This is
// the v2 name rule kept as-is so the default does not change within v2.
const GAMEPLAY_NAME =
	/Player|Controller|Team|Weapon|AK|cell|vec|Projectile|Knife|CDEagle|Rules|C4|Grenade|Flash|Molo|Inc|Infer/;

export const isGameplayClass = (name: string) => GAMEPLAY_NAME.test(name);

// Decode-only plan: values are still read to keep the bitstream in sync, but never stored.
const stripPlan = (plan: FieldPlan | null) => {
	if (plan === null) return;
	plan.meta = undefined;
	plan.propId = -1;
	plan.isResize = false;
	plan.lifecycle = false;
	stripPlan(plan.element);
	plan.children?.forEach(stripPlan);
	plan.variants?.forEach(children => children.forEach(stripPlan));
};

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

/** Where the main thread applies pipeline records: the reader's entities and the schema metadata. */
export type RecordTarget = {
	entities: (
		{ className: string; classId: number; entityType: number; properties: Record<string, unknown> } | undefined
	)[];
	propInfoById: (PropInfo | undefined)[];
	classes: { name: string }[];
	onLifecycleUpdate?: (entityId: number) => void;
};

const recordStrings = new TextDecoder();

/**
 * Apply records [start, end) of a pipeline batch exactly as the direct-write parser applies its
 * updates, and collect the entitycreated / entitydeleted events in order.
 */
export const applyEntityRecords = (
	batch: EntityRecords,
	start: number,
	end: number,
	target: RecordTarget,
	events: [string, unknown][]
) => {
	const { ints, floats } = batch;
	const entities = target.entities;
	const propInfoById = target.propInfoById;
	const onLifecycleUpdate = target.onLifecycleUpdate;
	let entityId = -1;
	let props: Record<string, unknown> | undefined;
	let containerKey: string | undefined;
	let container: unknown[] | TypedArray | undefined;
	// Literal kinds/flags/strides: the loop runs ~27M times per match (RecordKind etc. in entityRecords.ts).
	for (let rec = start, i = start * 5, f = start * 3; rec < end; rec++, i += 5, f += 3) {
		const kind = ints[i]!;
		const id = ints[i + 1]!;
		if (kind === 8) {
			const classId = ints[i + 2]!;
			const flags = ints[i + 4]!;
			const className = target.classes[classId]!.name;
			const entityType = getEntityType(className);
			if (flags & 2) {
				const existing = flags & 1 ? entities[id] : undefined;
				if (existing) existing.properties = {};
				else entities[id] = { classId, entityType, className, properties: {} };
			}
			if (!(flags & 1)) events.push(['entitycreated', [id, classId, entityType, className, ints[i + 3]!]]);
			entityId = -1;
			continue;
		}
		if (kind === 9) {
			entities[id] = undefined;
			events.push(['entitydeleted', id]);
			entityId = -1;
			continue;
		}
		if (id !== entityId) {
			entityId = id;
			props = entities[id]?.properties;
			containerKey = undefined;
			container = undefined;
		}
		if (!props) continue;
		const meta = propInfoById[ints[i + 2]!];
		if (!meta) continue;
		const flags = ints[i + 4]!;
		if (flags & 2) onLifecycleUpdate?.(entityId);
		const index = ints[i + 3]!;
		let result: unknown;
		switch (kind) {
			case 0:
				result = floats[f]!;
				break;
			case 1:
				result = floats[f] !== 0;
				break;
			case 2:
				result = [floats[f]!, floats[f + 1]!, floats[f + 2]!];
				break;
			case 3: {
				const hi = floats[f + 1]!;
				result = hi === 0 ? BigInt(floats[f]!) : (BigInt(hi) << 32n) | BigInt(floats[f]!);
				break;
			}
			case 4:
				result = recordStrings.decode(batch.bytes.subarray(floats[f]!, floats[f]! + floats[f + 1]!));
				break;
			case 5:
				result = batch.bytes.slice(floats[f]!, floats[f]! + floats[f + 1]!);
				break;
			default:
				result = Array.from(batch.numbers.subarray(floats[f]!, floats[f]! + floats[f + 1]!));
		}
		if (meta.containerKey !== undefined && index !== -1 && !(flags & 1)) {
			if (
				containerKey !== meta.containerKey ||
				container === undefined ||
				(meta.elementCtor && meta.fixedLength === undefined && index >= container.length)
			) {
				container = writeToContainer(props, meta, index, result);
				containerKey = meta.containerKey;
			} else if (meta.subKey !== undefined) {
				const elements = container as Record<string, unknown>[];
				let element = elements[index];
				if (!element) elements[index] = element = {};
				element[meta.subKey] = result;
			} else (container as unknown[])[index] = result;
		} else {
			containerKey = undefined;
			if (flags & 1) resizeContainer(props, meta, result as number);
			else props[meta.name] = result;
		}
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
					this.setPolymorphic(entityId, info, constructorFieldHelper.decode(reader, info.decoder) as number);
					i++;
					continue;
				}
				const arrayIndex = this.arrayIndices[i]!;
				const meta = cachedMetadata ? info.meta : info.propId !== -1 ? propInfoById![info.propId] : undefined;
				if (meta !== undefined) {
					if (info.lifecycle) this.onLifecycleUpdate?.(entityId);
					const result = constructorFieldHelper.decode(reader, info.decoder);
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
				this.setPolymorphic(entityId, info, constructorFieldHelper.decode(reader, info.decoder) as number);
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
				this.setPolymorphic(entityId, info, constructorFieldHelper.decode(reader, info.decoder) as number);
			} else if (stored && info.meta !== undefined) {
				const flags = (info.isResize ? UpdateFlag.Resize : 0) | (info.lifecycle ? UpdateFlag.Lifecycle : 0);
				records.value(
					entityId,
					info.propId,
					this.arrayIndices[i]!,
					flags,
					constructorFieldHelper.decode(reader, info.decoder)
				);
			} else {
				constructorFieldHelper.skip(reader, info.decoder);
			}
			i++;
		}
		return i;
	}

	/** Record mode: copy the WASM results of stored properties instead of applying them. */
	private recordWasmUpdates(wasm: EntityWasm, count: number) {
		const out = this.records!;
		const records = wasm.records;
		const values = wasm.values;
		const plans = wasm.plans;
		const stored = this.storedEntities;
		for (let i = 0, r = 0, d = 0; i < count; i++, r += 14, d += 7) {
			const entityId = records[r + 1]!;
			if (!stored[entityId]) continue;
			const info = plans[records[r]!]!;
			if (!info.meta) continue;
			const flags = (info.isResize ? UpdateFlag.Resize : 0) | (info.lifecycle ? UpdateFlag.Lifecycle : 0);
			const index = values[d + 1]!;
			// The WASM result kinds use the RecordKind numbering for 0-5.
			const kind = records[r + 4]!;
			if (kind <= RecordKind.Vector3)
				out.scalar(entityId, info.propId, index, flags, kind, values[d + 4]!, values[d + 5]!, values[d + 6]!);
			else if (kind === RecordKind.BigInt)
				out.scalar(entityId, info.propId, index, flags, kind, records[r + 5]!, records[r + 6]!, 0);
			else {
				const start = values[d + 4]!;
				out.raw(entityId, info.propId, index, flags, kind, wasm.bytes.subarray(start, start + values[d + 5]!));
			}
		}
	}

	/** Whether a class keeps its properties under the class filter. */
	storesClass(name: string) {
		const filter = this.classFilter;
		if (filter === 'all' || isGameplayClass(name)) return true;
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
			if (!this.storesClass(serializer.name)) roots.forEach(stripPlan);
			this.plans.set(serializer, roots);
		}
		return roots;
	}

	createEntity = (reader: BitBuffer, entityId: number, baselines: Uint8Array[]) => {
		const classId = reader.ReadUBits(this.classIdBits);

		const serial = reader.ReadUBits(NSERIALBITS);

		reader.ReadUVarInt32();
		const entityType = this.checkEntityType(classId);
		const cls = this.classInfo.classes[classId]!;
		if (entityId > 100000) {
			throw 'Possible OOM';
		}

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
		this.wasm?.setEntity(entityId, classId);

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

		if (baselines !== null) {
			const baseline = baselines[classId];
			if (baseline) {
				const baselineReader = this.cachedBitBuffer.setTo(baseline);
				this.updateEntity(baselineReader, entityId);
			}
		}
	};

	updateEntity = (reader: BitBuffer, entityId: number) => {
		const classId = this.entities[entityId];
		if (classId === undefined) throw new Error(`No entiy with id ${entityId}`);
		const cls = this.classInfo.classes[classId];
		if (!cls) throw 'No class';
		const nUpdates = parsePaths(reader, this, cls.serializer);
		this.decodeEntityUpdate(reader, entityId, nUpdates);
	};

	parseEntityPacket = (msg: CSVCMsg_PacketEntities, baseline: Uint8Array[], validateSnapshot = false) => {
		if (!validateSnapshot && this.directEntities && this.directPropInfoById === this.classInfo.propInfoById) {
			if (this.wasm === undefined) {
				try {
					this.wasm = new EntityWasm(classId => this.getPlans(this.classInfo.classes[classId]!.serializer));
					for (const [id, classId] of Object.entries(this.entities))
						if (classId !== undefined) this.wasm.setEntity(Number(id), classId);
				} catch {
					this.wasm = null;
				}
			}
			if (this.wasm && !this.wasm.enabled) this.wasm = null;
			const count = this.wasm?.decode(msg) ?? -1;
			if (count >= 0) {
				if (this.records) this.recordWasmUpdates(this.wasm!, count);
				else this.applyWasmUpdates(this.wasm!, count);
				const bits = this.wasm!.consumedBits;
				this.cachedBitBuffer2.setTo(msg.entity_data!);
				this.cachedBitBuffer2.skipBytesBetter(Math.floor(bits / 8));
				this.cachedBitBuffer2.consumePeeked(bits & 7);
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
					this.entities[entityId] = undefined as any;
					this.serials[entityId] = undefined;
					this.polymorphicStates.delete(entityId);
					this.wasm?.deleteEntity(entityId);
					if (this.records) {
						this.storedEntities[entityId] = false;
						this.records.remove(entityId);
					} else {
						if (this.directEntities) {
							this.directEntities[entityId] = undefined as any;
						}
						this.enqueueEvent('entitydeleted', entityId);
					}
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

	private applyWasmUpdates(wasm: EntityWasm, count: number) {
		// Hot loop (~24M records on a full match): keep the record views and callbacks in locals.
		const records = wasm.records;
		const values = wasm.values;
		const plans = wasm.plans;
		const directEntities = this.directEntities!;
		const onLifecycleUpdate = this.onLifecycleUpdate;
		let entityId = -1;
		let props: Record<string, unknown> | undefined;
		let containerKey: string | undefined;
		let container: unknown[] | TypedArray | undefined;
		for (let i = 0, r = 0, d = 0; i < count; i++, r += 14, d += 7) {
			const id = records[r + 1]!;
			if (id !== entityId) {
				entityId = id;
				props = directEntities[id]?.properties;
				containerKey = undefined;
				container = undefined;
			}
			if (!props) continue;
			const info = plans[records[r]!]!;
			const meta = info.meta;
			if (!meta) continue;
			if (info.lifecycle) onLifecycleUpdate?.(entityId);
			const index = values[d + 1]!;
			// Numbers, booleans and 3-vectors inline; bigints, strings and bytes use value().
			const kind = records[r + 4];
			const result =
				kind === 0
					? values[d + 4]!
					: kind === 1
						? values[d + 4] !== 0
						: kind === 2
							? [values[d + 4]!, values[d + 5]!, values[d + 6]!]
							: wasm.value(i);
			if (meta.containerKey !== undefined && index !== -1 && !info.isResize) {
				if (
					containerKey !== meta.containerKey ||
					container === undefined ||
					(meta.elementCtor && meta.fixedLength === undefined && index >= container.length)
				) {
					container = writeToContainer(props, meta, index, result);
					containerKey = meta.containerKey;
				} else if (meta.subKey !== undefined) {
					const elements = container as Record<string, unknown>[];
					let element = elements[index];
					if (!element) elements[index] = element = {};
					element[meta.subKey] = result;
				} else (container as unknown[])[index] = result;
			} else {
				containerKey = undefined;
				if (info.isResize) resizeContainer(props, meta, result as number);
				else props[meta.name] = result;
			}
		}
	}
}
