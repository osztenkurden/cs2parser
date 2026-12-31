import type { PropInfo } from './constructorFields.js';

/** Deferred byte vectors, mirroring `Lazy` in wasm/entities.c: state, length, defined, pad, bytes. */
export const LAZY_SLOTS = 1024;
export const LAZY_HEADER = 16;
export const LAZY_STRIDE = 256;

interface LazySource {
	takeLazy(slot: number): Uint8Array;
}

/** Bytes of a deferred vector whose property was not read yet. */
export class LazyBytes {
	constructor(
		private source: LazySource | undefined,
		private readonly slot: number
	) {}
	private bytes: Uint8Array | undefined;
	/** The entity no longer owns its slot: keep the bytes, not the decoder's memory. */
	detach() {
		this.bytes = this.source?.takeLazy(this.slot);
		this.source = undefined;
	}
	read(): Uint8Array {
		return this.bytes ?? this.source!.takeLazy(this.slot);
	}
}

/** An own enumerable accessor that turns into a plain data property on first use. */
export const defineLazyBytes = (props: Record<string, unknown>, key: string, cell: LazyBytes) => {
	const settle = (value: unknown) =>
		Object.defineProperty(props, key, { value, configurable: true, enumerable: true, writable: true });
	Object.defineProperty(props, key, {
		configurable: true,
		enumerable: true,
		get: () => {
			const bytes = cell.read();
			settle(bytes);
			return bytes;
		},
		set: (value: unknown) => {
			cell.read();
			settle(value);
		}
	});
};

/**
 * Entries of the slot log (`put_log` in wasm/entities.c). The top two bits select the operation;
 * a byte is `offset in the slot table << 8 | value`, the others `slot << 8 | length`.
 */
const LOG_BYTE = 0;
const LOG_GROW = 1;
const LOG_RESIZE = 2;

type ApplyUpdate = (
	props: Record<string, unknown>,
	meta: PropInfo,
	value: unknown,
	index: number,
	resize: boolean
) => void;

/**
 * The pipeline's main-thread copy of the worker's deferred vectors. The worker logs every change of
 * its slots; replaying the log costs one store per byte, without touching any property bag.
 */
export class LazyMirror implements LazySource {
	private readonly table = new Uint8Array(LAZY_SLOTS * LAZY_STRIDE);
	private readonly lengths = new Uint32Array(LAZY_SLOTS);
	private readonly cells: (LazyBytes | undefined)[] = new Array(LAZY_SLOTS).fill(undefined);
	/** Slots whose property was read: it owns its array now, and updates go there. */
	private readonly taken: ({ props: Record<string, unknown>; meta: PropInfo } | undefined)[] = new Array(
		LAZY_SLOTS
	).fill(undefined);
	private takenCount = 0;
	private readonly owners: ({ props: Record<string, unknown>; meta: PropInfo } | undefined)[] = new Array(
		LAZY_SLOTS
	).fill(undefined);
	private readonly entitySlots: (number[] | undefined)[] = [];

	constructor(private readonly applyUpdate: ApplyUpdate) {}

	apply(log: Uint32Array, start: number, end: number): void {
		const table = this.table;
		for (let i = start; i < end; i++) {
			const entry = log[i]!;
			// A byte entry has no operation bits. Its slot is only looked at once some property was read.
			if (entry < 0x40000000 && (this.takenCount === 0 || this.taken[entry >>> 16] === undefined))
				table[entry >>> 8] = entry;
			else this.applySlow(entry);
		}
	}

	private applySlow(entry: number): void {
		const operation = entry >>> 30;
		const value = entry & 255;
		if (operation === LOG_BYTE) {
			const { props, meta } = this.taken[entry >>> 16]!;
			this.applyUpdate(props, meta, value, ((entry >>> 8) & 255) - LAZY_HEADER, false);
			return;
		}
		const slot = (entry >>> 8) & (LAZY_SLOTS - 1);
		if (operation === LOG_GROW) this.lengths[slot] = value;
		else if (operation === LOG_RESIZE) {
			const taken = this.taken[slot];
			if (taken) this.applyUpdate(taken.props, taken.meta, value, -1, true);
			else {
				const data = slot * LAZY_STRIDE + LAZY_HEADER;
				if (value < this.lengths[slot]!) this.table.fill(0, data + value, data + this.lengths[slot]!);
				this.lengths[slot] = value;
			}
		} else {
			// The worker gave the slot to another entity.
			this.release(slot);
			this.table.fill(0, slot * LAZY_STRIDE, (slot + 1) * LAZY_STRIDE);
			this.lengths[slot] = 0;
		}
	}

	/** Install the property at the point where a sequential write would have created it. */
	define(entityId: number, props: Record<string, unknown>, meta: PropInfo, slot: number): void {
		const cell = new LazyBytes(this, slot);
		this.cells[slot] = cell;
		this.owners[slot] = { props, meta };
		(this.entitySlots[entityId] ??= []).push(slot);
		defineLazyBytes(props, meta.containerKey ?? meta.name, cell);
	}

	/** The entity's properties object is being replaced or dropped; callers may still hold it. */
	releaseEntity(entityId: number): void {
		const slots = this.entitySlots[entityId];
		if (!slots) return;
		for (const slot of slots) this.release(slot);
		this.entitySlots[entityId] = undefined;
	}

	releaseAll(): void {
		for (let slot = 0; slot < LAZY_SLOTS; slot++) this.release(slot);
		this.entitySlots.length = 0;
	}

	private release(slot: number): void {
		// Detaching reads the bytes, which marks the slot as taken.
		this.cells[slot]?.detach();
		this.cells[slot] = undefined;
		this.owners[slot] = undefined;
		if (this.taken[slot] === undefined) return;
		this.taken[slot] = undefined;
		this.takenCount--;
	}

	takeLazy(slot: number): Uint8Array {
		const data = slot * LAZY_STRIDE + LAZY_HEADER;
		this.cells[slot] = undefined;
		if (this.taken[slot] === undefined) this.takenCount++;
		this.taken[slot] = this.owners[slot];
		return this.table.slice(data, data + this.lengths[slot]!);
	}
}
