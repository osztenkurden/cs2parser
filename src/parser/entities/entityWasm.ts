import { entityWasmBase64 } from './entityWasmBytes.js';
import { Decoders, DecoderTypes } from './constructorFields.js';
import type { FieldPlan } from './entityParser.js';
import { fillHuffmanTables } from './fieldPaths.js';
import { defineLazyBytes, LAZY_HEADER, LAZY_SLOTS, LAZY_STRIDE, LazyBytes } from './lazyBytes.js';
import type { CSVCMsg_PacketEntities } from '../../ts-proto/netmessages.js';

interface Exports {
	memory: WebAssembly.Memory;
	ptr(which: number): number;
	packet(length: number, count: number, pvs: number): number;
	message(bit: number, length: number): number;
	run(): number;
	restart(): number;
	rollback(): void;
	set_class_bits(bits: number): void;
	set_logging(on: number): void;
	poly_set(entity: number, node: number, variant: number): void;
	poly_clear(entity: number): void;
	lazy_alloc(count: number): number;
	lazy_release(slot: number, count: number): void;
	lazy_write(slot: number, resize: number, index: number, value: number): number;
}

const LAZY_JS = 2;
/** Vectors per class; more than this many stay ordinary properties. */
const LAZY_PER_CLASS = 8;
/** `packet` / `run` result: a create needs `prepareClass` before the packet can continue. */
const NEED_CLASS = -1;
const CLASSES = 1024;
const BASELINE_BYTES = 2097152;
const RECORDS = 131072;

/** Number of deferred vectors planned for a class (see `planLazyBytes`). */
const countLazy = (plans: (FieldPlan | null)[]): number =>
	plans.reduce(
		(count, plan) => (plan ? Math.max(count, plan.lazy + 1, plan.children ? countLazy(plan.children) : 0) : count),
		0
	);
let compiled: WebAssembly.Module | undefined;
const strings = new TextDecoder();
// Translate semantic decoders rather than coupling the C ABI to TS enum values.
const kinds = new Map<number, number>([
	[Decoders.VectorNormalDecoder, 1],
	[Decoders.VectorNoscaleDecoder, 2],
	[Decoders.VectorFloatCoordDecoder, 3],
	[Decoders.Unsigned64Decoder, 4],
	[Decoders.CentityHandleDecoder, 5],
	[Decoders.NoscaleDecoder, 6],
	[Decoders.BooleanDecoder, 7],
	[Decoders.StringDecoder, 8],
	[Decoders.SignedDecoder, 9],
	[Decoders.UnsignedDecoder, 10],
	[Decoders.ComponentDecoder, 11],
	[Decoders.FloatCoordDecoder, 12],
	[Decoders.FloatSimulationTimeDecoder, 13],
	[Decoders.Fixed64Decoder, 14],
	[Decoders.QanglePitchYawDecoder, 15],
	[Decoders.Qangle3Decoder, 16],
	[Decoders.QangleVarDecoder, 17],
	[Decoders.BaseDecoder, 18],
	[Decoders.AmmoDecoder, 19],
	[Decoders.QanglePresDecoder, 20],
	// 21 selects the layout of later field paths per entity; its values update `poly` state.
	[Decoders.PolymorphicPointerDecoder, 21],
	[Decoders.BinaryBlockDecoder, 22],
	[Decoders.Fixed8SignedDecoder, 23],
	[Decoders.Fixed8UnsignedDecoder, 24],
	[Decoders.Fixed8Unsigned64Decoder, 25],
	[Decoders.Fixed16SignedDecoder, 26],
	[Decoders.Fixed16UnsignedDecoder, 27],
	[Decoders.Fixed16Unsigned64Decoder, 28],
	[Decoders.Fixed32SignedDecoder, 29],
	[Decoders.Fixed32UnsignedDecoder, 30],
	[Decoders.Fixed32Unsigned64Decoder, 31]
]);
/** C kind of a QAngle with 1-31 bits per component; the bit count travels in the node's `bits`. */
const QANGLE_BITS_KIND = 32;

/** C decoder kinds a deferred vector element may use. */
const LAZY_DECODERS = new Set<unknown>([Decoders.Fixed8UnsignedDecoder, Decoders.UnsignedDecoder]);

/**
 * Pick a class's growable byte vectors for deferred storage and number them. Only vectors with
 * their own property qualify: nested ones share an outer container.
 */
export const planLazyBytes = (plans: (FieldPlan | null)[], next = 0): number => {
	for (const plan of plans) {
		if (!plan) continue;
		if (plan.children) next = planLazyBytes(plan.children, next);
		const element = plan.element;
		if (
			next < LAZY_PER_CLASS &&
			element &&
			plan.isResize &&
			plan.growable &&
			plan.decoder === Decoders.UnsignedDecoder &&
			plan.meta !== undefined &&
			plan.meta === element.meta &&
			plan.meta.elementCtor === Uint8Array &&
			plan.meta.subKey === undefined &&
			plan.key === element.key &&
			LAZY_DECODERS.has(element.decoder)
		)
			plan.lazy = element.lazy = next++;
	}
	return next;
};

/** Internal acceleration only; the JS parser remains the fallback/error oracle. */
export class EntityWasm {
	readonly plans: (FieldPlan | null)[] = [null];
	readonly records: Uint32Array;
	readonly values: Float64Array;
	enabled = true;
	private readonly wasm: Exports;
	private readonly nodeInts: Int32Array;
	private readonly nodeFloats: Float64Array;
	private readonly edges: Uint32Array;
	private readonly roots: Uint32Array;
	private readonly entities: Int32Array;
	private readonly input: Uint8Array;
	readonly bytes: Uint8Array;
	private readonly resultView: DataView;
	private readonly position: Uint32Array;
	private readonly known = new WeakMap<FieldPlan, number>();
	private readonly classes = new Set<number>();
	private edgeCount = 0;
	private readonly lazyInts: Int32Array;
	private readonly lazyBytes: Uint8Array;
	/** Unread properties by slot. */
	private readonly lazyCells: (LazyBytes | undefined)[] = [];
	private readonly lazyCounts: number[] = [];
	/** Mirrors `Class` in wasm/entities.c: ready, deferred vectors, baseline offset, baseline size. */
	private readonly classTable: Uint32Array;
	private readonly baselineBytes: Uint8Array;
	private baselineEnd = 0;
	/** The baseline each class was prepared with. */
	private readonly baselines: (Uint8Array | undefined)[] = [];
	private readonly wanted: Uint32Array;
	/** Mirrors `Undo`: entity, packed value before, packed value after. */
	private readonly undo: Int32Array;
	private readonly undoCount: Uint32Array;
	private readonly polyChanged: Uint32Array;

	private readonly slotLog: Uint32Array;
	private readonly slotLogCount: Uint32Array;

	/** `lazy`: defer byte vectors. `logging`: also log their changes, for a copy in another thread. */
	constructor(
		private getPlans: (classId: number) => (FieldPlan | null)[],
		classIdBits = 0,
		private readonly lazy = false,
		logging = false
	) {
		if (new Uint8Array(new Uint32Array([1]).buffer)[0] !== 1) throw new Error('Unsupported host byte order');
		compiled ??= new WebAssembly.Module(Uint8Array.from(atob(entityWasmBase64), c => c.charCodeAt(0)));
		this.wasm = new WebAssembly.Instance(compiled).exports as unknown as Exports;
		const memory = this.wasm.memory.buffer;
		const ptr = (which: number) => this.wasm.ptr(which);
		this.nodeInts = new Int32Array(memory, ptr(0), 65536 * 14);
		this.nodeFloats = new Float64Array(memory, ptr(0), 65536 * 7);
		this.edges = new Uint32Array(memory, ptr(1), 262144);
		this.roots = new Uint32Array(memory, ptr(2), 2048);
		this.entities = new Int32Array(memory, ptr(3), 100001);
		this.entities.fill(-1);
		fillHuffmanTables(new Uint16Array(memory, ptr(4), 256), new Uint16Array(memory, ptr(5), 131072));
		this.records = new Uint32Array(memory, ptr(6), RECORDS * 14);
		this.values = new Float64Array(memory, ptr(6), RECORDS * 7);
		this.resultView = new DataView(memory, ptr(6));
		this.input = new Uint8Array(memory, ptr(7), 1048576);
		this.bytes = new Uint8Array(memory, ptr(8), 1048576);
		this.position = new Uint32Array(memory, ptr(10), 1);
		this.lazyInts = new Int32Array(memory, ptr(11), (LAZY_SLOTS * LAZY_STRIDE) / 4);
		this.lazyBytes = new Uint8Array(memory, ptr(11), LAZY_SLOTS * LAZY_STRIDE);
		this.classTable = new Uint32Array(memory, ptr(12), CLASSES * 4);
		this.baselineBytes = new Uint8Array(memory, ptr(13), BASELINE_BYTES);
		this.wanted = new Uint32Array(memory, ptr(14), 1);
		this.undo = new Int32Array(memory, ptr(15), 32768 * 3);
		this.undoCount = new Uint32Array(memory, ptr(16), 1);
		this.polyChanged = new Uint32Array(memory, ptr(17), 1);
		this.slotLog = new Uint32Array(memory, ptr(18), 1048576);
		this.slotLogCount = new Uint32Array(memory, ptr(19), 1);
		this.wasm.set_class_bits(classIdBits);
		this.wasm.set_logging(logging ? 1 : 0);
	}

	private plan(info: FieldPlan | null): number {
		if (!info) return 0;
		const known = this.known.get(info);
		if (known) return known;
		const id = this.plans.length;
		if (id >= 65536) throw new Error('Entity plan capacity');
		this.plans.push(info);
		this.known.set(info, id);
		const i = id * 14,
			d = id * 7,
			decoder = info.decoder;
		this.nodeInts[i + 1] = info.indexDepth;
		// Node.retained: 0 dropped, 1 record, 2 deferred element, 3 deferred resize.
		this.nodeInts[i + 5] = !info.meta ? 0 : info.lazy === -1 ? 1 : info.isResize ? 3 : 2;
		if (info.lazy !== -1) this.nodeInts[i + 6] = info.lazy;
		if (typeof decoder !== 'object') this.nodeInts[i] = kinds.get(decoder) ?? -1;
		else if (decoder.type === DecoderTypes.QuantizedFloat) {
			const q = decoder.decoder;
			this.nodeInts[i] = 0;
			this.nodeInts[i + 6] = q.flags;
			this.nodeInts[i + 7] = q.bit_count;
			this.nodeFloats[d + 4] = q.low;
			this.nodeFloats[d + 5] = q.high;
			this.nodeFloats[d + 6] = q.dec_mul;
		} else if (decoder.type === DecoderTypes.QAngleBits) {
			this.nodeInts[i] = QANGLE_BITS_KIND;
			this.nodeInts[i + 7] = decoder.bits;
		} else {
			// Vectors other than the three-float/three-coord shapes have no WASM kind.
			this.nodeInts[i] = -1;
		}
		if (info.children) {
			const start = this.edgeCount;
			this.edgeCount += info.children.length;
			if (this.edgeCount > this.edges.length) throw new Error('Entity edge capacity');
			this.nodeInts[i + 2] = start;
			this.nodeInts[i + 3] = info.children.length;
			for (let j = 0; j < info.children.length; j++) this.edges[start + j] = this.plan(info.children[j]!);
		}
		if (info.element) this.nodeInts[i + 4] = this.plan(info.element);
		if (info.variants) {
			// One (first edge, count) pair per variant, then each variant's children.
			const pairs = this.edgeCount;
			this.edgeCount += info.variants.length * 2;
			if (this.edgeCount > this.edges.length) throw new Error('Entity edge capacity');
			this.nodeInts[i + 2] = pairs;
			this.nodeInts[i + 3] = info.variants.length;
			info.variants.forEach((children, variant) => {
				const start = this.edgeCount;
				this.edgeCount += children.length;
				if (this.edgeCount > this.edges.length) throw new Error('Entity edge capacity');
				this.edges[pairs + variant * 2] = start;
				this.edges[pairs + variant * 2 + 1] = children.length;
				children.forEach((child, j) => (this.edges[start + j] = this.plan(child)));
			});
		}
		return id;
	}

	/**
	 * `lazy`: the entity was just created with empty properties, so its byte vectors may be deferred.
	 */
	setEntity(id: number, classId: number, lazy = false): void {
		this.releaseLazy(id);
		if (!this.enabled) return;
		try {
			if (
				!Number.isInteger(id) ||
				!Number.isInteger(classId) ||
				id < 0 ||
				id >= this.entities.length ||
				classId < 0 ||
				classId >= CLASSES
			)
				throw new Error('Entity table capacity');
			this.planClass(classId);
			this.wasm.poly_clear(id);
			const count = lazy && this.lazy ? this.lazyCounts[classId]! : 0;
			this.entities[id] = classId | (this.wasm.lazy_alloc(count) << 10);
		} catch {
			// Partial tables must never execute. JS retains support for larger schemas.
			this.enabled = false;
		}
	}
	deleteEntity(id: number): void {
		this.releaseLazy(id);
		this.wasm.poly_clear(id);
		this.entities[id] = -1;
	}

	/** The JS parser switched a polymorphic pointer's active type. */
	setVariant(id: number, info: FieldPlan, variant: number): void {
		const node = this.known.get(info);
		if (node !== undefined) this.wasm.poly_set(id, node, variant);
	}

	private planClass(classId: number): void {
		if (this.classes.has(classId)) return;
		const roots = this.getPlans(classId);
		const start = this.edgeCount;
		this.edgeCount += roots.length;
		if (this.edgeCount > this.edges.length) throw new Error('Entity root capacity');
		this.roots[classId * 2] = start;
		this.roots[classId * 2 + 1] = roots.length;
		for (let j = 0; j < roots.length; j++) this.edges[start + j] = this.plan(roots[j]!);
		this.lazyCounts[classId] = countLazy(roots);
		this.classes.add(classId);
	}

	/** Plans and baseline for creates of a class. False: the JS parser has to take the packet. */
	private prepareClass(classId: number, baselines: readonly Uint8Array[]): boolean {
		if (classId >= CLASSES) return false;
		try {
			this.planClass(classId);
		} catch {
			// As in setEntity: partial tables must never execute.
			this.enabled = false;
			return false;
		}
		const baseline = baselines[classId];
		const size = baseline?.length ?? 0;
		// An empty baseline is malformed; the JS parser reports it.
		if ((baseline && size === 0) || size > BASELINE_BYTES) return false;
		if (this.baselineEnd + size > BASELINE_BYTES) {
			for (let i = 0; i < CLASSES; i++) this.classTable[i * 4] = 0;
			this.baselineEnd = 0;
		}
		if (baseline) this.baselineBytes.set(baseline, this.baselineEnd);
		this.classTable[classId * 4] = 1;
		this.classTable[classId * 4 + 1] = this.lazy ? this.lazyCounts[classId]! : 0;
		this.classTable[classId * 4 + 2] = this.baselineEnd;
		this.classTable[classId * 4 + 3] = size;
		this.baselineEnd += size;
		this.baselines[classId] = baseline;
		return true;
	}

	/** Mark classes whose baseline changed since they were prepared; true if this packet used one. */
	private staleBaselines(baselines: readonly Uint8Array[]): boolean {
		let stale = false;
		for (let i = 0; i < this.undoCount[0]!; i++) {
			const after = this.undo[i * 3 + 2]!;
			if (after < 0) continue;
			const classId = after & 1023;
			if (this.baselines[classId] === baselines[classId]) continue;
			this.classTable[classId * 4] = 0;
			stale = true;
		}
		return stale;
	}

	/** The entity's properties object is being replaced or dropped; callers may still hold it. */
	private releaseLazy(id: number): void {
		const packed = this.entities[id];
		if (packed === undefined || packed < 1024) return;
		this.releaseBlock(packed);
		this.entities[id] = packed & 1023;
	}

	/** Release the slots of a packed entity value that a create or delete record replaced. */
	releaseBlock(packed: number): void {
		if (packed < 1024) return;
		const slot = packed >> 10;
		const count = this.lazyCounts[packed & 1023]!;
		for (let i = slot; i < slot + count; i++) {
			this.lazyCells[i]?.detach();
			this.lazyCells[i] = undefined;
		}
		this.wasm.lazy_release(slot, count);
	}

	/** Parsing is over: unread vectors keep their bytes without keeping this decoder alive. */
	releaseAllLazy(): void {
		if (this.lazyCells.length === 0) return;
		for (let id = 0; id < this.entities.length; id++) this.releaseLazy(id);
		this.lazyCells.length = 0;
	}

	/** Copy a deferred vector out. From now on its updates arrive as ordinary records. */
	takeLazy(slot: number): Uint8Array {
		const start = slot * LAZY_STRIDE;
		this.lazyInts[start >> 2] = LAZY_JS;
		this.lazyCells[slot] = undefined;
		return this.lazyBytes.slice(start + LAZY_HEADER, start + LAZY_HEADER + this.lazyInts[(start >> 2) + 1]!);
	}

	/** Store an update decoded by the JS parser. False: apply it to `props` as usual. */
	writeLazy(
		props: Record<string, unknown> | null,
		id: number,
		info: FieldPlan,
		index: number,
		value: number
	): boolean {
		const slot = this.entities[id]! >> 10;
		if (slot <= 0) return false;
		const result = this.wasm.lazy_write(slot + info.lazy, info.isResize ? 1 : 0, index, value);
		if (result === 2 && props) this.defineLazy(props, id, info);
		return result !== 0;
	}

	/** Slot of a deferred vector that has no property yet, which the caller now defines; else 0. */
	claimLazy(id: number, info: FieldPlan): number {
		const slot = (this.entities[id]! >> 10) + info.lazy;
		const defined = (slot * LAZY_STRIDE) / 4 + 2;
		if (this.lazyInts[defined]) return 0;
		this.lazyInts[defined] = 1;
		return slot;
	}

	/** Slot changes since the last call. The view is valid until the next decode. */
	takeLog(): Uint32Array {
		const entries = this.slotLog.subarray(0, this.slotLogCount[0]!);
		this.slotLogCount[0] = 0;
		return entries;
	}

	/** Install the property at the point where a sequential write would have created it. */
	defineLazy(props: Record<string, unknown>, id: number, info: FieldPlan): void {
		const slot = this.claimLazy(id, info);
		if (!slot) return;
		const cell = new LazyBytes(this, slot);
		this.lazyCells[slot] = cell;
		defineLazyBytes(props, info.key, cell);
	}
	/** Number of records, or negative when the JS parser has to take the packet. */
	decode(message: CSVCMsg_PacketEntities, baselines: readonly Uint8Array[] = []): number {
		const bytes = message.entity_data;
		const count = message.updated_entries ?? 0;
		if (
			!this.enabled ||
			!(bytes instanceof Uint8Array) ||
			bytes.length > this.input.length ||
			!Number.isInteger(count) ||
			count < 0 ||
			count > 0xffffffff
		)
			return -1;
		this.input.set(bytes);
		const pvs = (message.has_pvs_vis_bits_deprecated ?? 0) > 0 ? 1 : 0;
		return this.finish(this.wasm.packet(bytes.length, count, pvs), baselines);
	}

	/**
	 * Decode the CSVCMsg_PacketEntities of `length` bytes at a bit offset of its network packet,
	 * without copying it out or building the message object. Same result as `decode`.
	 */
	decodeAt(data: Uint8Array, bit: number, length: number, baselines: readonly Uint8Array[]): number {
		if (!this.enabled || length >= this.input.length) return -1;
		const start = bit >>> 3;
		this.input.set(data.subarray(start, start + length + 1));
		return this.finish(this.wasm.message(bit & 7, length), baselines);
	}

	private finish(result: number, baselines: readonly Uint8Array[]): number {
		for (;;) {
			while (result === NEED_CLASS) {
				if (!this.prepareClass(this.wanted[0]!, baselines)) {
					this.wasm.rollback();
					return -1;
				}
				result = this.wasm.run();
			}
			// Classes stay prepared across packets, but string tables may replace their baselines.
			if (result < 0 || this.undoCount[0] === 0 || !this.staleBaselines(baselines)) return result;
			this.wasm.rollback();
			result = this.wasm.restart();
		}
	}
	/** The last packet created, refreshed or deleted entities, or switched an active type. */
	get changedEntities(): boolean {
		return this.undoCount[0] !== 0 || this.polyChanged[0] !== 0;
	}
	get consumedBits(): number {
		return this.position[0]!;
	}
	value(index: number): unknown {
		const i = index * 14,
			d = index * 7;
		switch (this.records[i + 4]) {
			case 0:
				return this.values[d + 4]!;
			case 1:
				return this.values[d + 4] !== 0;
			case 2:
				return [this.values[d + 4]!, this.values[d + 5]!, this.values[d + 6]!];
			case 3:
				return this.records[i + 6] === 0
					? BigInt(this.records[i + 5]!)
					: this.resultView.getBigUint64(index * 56 + 20, true);
			case 4:
				return strings.decode(
					this.bytes.subarray(this.values[d + 4]!, this.values[d + 4]! + this.values[d + 5]!)
				);
			case 5:
				return this.bytes.slice(this.values[d + 4]!, this.values[d + 4]! + this.values[d + 5]!);
			default:
				throw new Error('Invalid entity result kind');
		}
	}
}
