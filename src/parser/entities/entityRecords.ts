/**
 * Compact entity operations the pipeline worker sends to the main thread: entity creation and
 * deletion, then decoded property values, in the order a sequential parse would apply them.
 *
 * Records have variable length. Each starts with a head word in `ints`,
 * `kind | store << 4 | lifecycle << 7 | entityId << 8`; property records follow with the prop id,
 * then the element index (element stores only), then the value as listed below.
 */
export const RecordKind = {
	/** One double. Kinds 0-5 use the numbering of the WASM results. */
	Number: 0,
	/** One int. */
	Boolean: 1,
	/** Three doubles. */
	Vector3: 2,
	/** Unsigned 64-bit: two ints, low then high. */
	BigInt: 3,
	/** UTF-8 in `bytes`: two ints, offset then length. */
	String: 4,
	/** Raw bytes in `bytes`: two ints, offset then length. */
	Bytes: 5,
	/** Vectors other than three components: one int, the count, and as many doubles. */
	Numbers: 6,
	/** Replay the slot log up to an end position: one int (no prop id). See lazyBytes.ts. */
	Log: 7,
	/** Three ints: class id, serial, CreateFlag. */
	Create: 8,
	/** Only the head word. */
	Delete: 9,
	/** Install a deferred byte vector: prop id, slot. */
	Define: 10
} as const;
/** Flags on create records. */
export const CreateFlag = { Refresh: 1, Stored: 2 } as const;
/** First `Store` kind (entityParser.ts) whose records carry an element index. */
export const FIRST_ELEMENT_STORE = 3;

/** One worker batch: records for consecutive packet jobs. `jobEnds[j]` ends job j in `ints`. */
export type EntityRecords = {
	ints: Int32Array;
	floats: Float64Array;
	bytes: Uint8Array;
	log: Uint32Array;
	jobEnds: number[];
	/** A decode failure in job `job`; records of the jobs before it are complete. */
	error?: { job: number; value: unknown };
};

/** What a property record needs to know about its field. */
type RecordField = { propId: number; store: number; lifecycle: boolean };

const utf8 = new TextEncoder();

const grown = <T extends Int32Array | Float64Array | Uint8Array | Uint32Array>(
	array: T,
	used: number,
	size: number
) => {
	const next = new (array.constructor as new (length: number) => T)(Math.max(array.length * 2, size));
	next.set(array.subarray(0, used) as never);
	return next;
};

export class RecordWriter {
	private ints: Int32Array = new Int32Array(64 * 1024);
	private floats: Float64Array = new Float64Array(32 * 1024);
	private bytes: Uint8Array = new Uint8Array(64 * 1024);
	private log: Uint32Array = new Uint32Array(64 * 1024);
	private int = 0;
	private float = 0;
	private byte = 0;
	private logged = 0;
	private jobEnds: number[] = [];

	/** Start a property record; at most five ints and three doubles fit without another check. */
	private field(kind: number, entityId: number, field: RecordField, index: number) {
		if (this.int + 8 > this.ints.length) this.ints = grown(this.ints, this.int, 0);
		if (this.float + 3 > this.floats.length) this.floats = grown(this.floats, this.float, 0);
		const store = field.store;
		this.ints[this.int++] = kind | (store << 4) | (field.lifecycle ? 128 : 0) | (entityId << 8);
		this.ints[this.int++] = field.propId;
		if (store >= FIRST_ELEMENT_STORE) this.ints[this.int++] = index;
	}

	private control(kind: number, entityId: number, a: number, b: number, c: number, count: number) {
		if (this.int + 8 > this.ints.length) this.ints = grown(this.ints, this.int, 0);
		this.ints[this.int] = kind | (entityId << 8);
		this.ints[this.int + 1] = a;
		this.ints[this.int + 2] = b;
		this.ints[this.int + 3] = c;
		this.int += 1 + count;
	}

	create(entityId: number, classId: number, serial: number, flags: number) {
		this.control(RecordKind.Create, entityId, classId, serial, flags, 3);
	}

	remove(entityId: number) {
		this.control(RecordKind.Delete, entityId, 0, 0, 0, 0);
	}

	define(entityId: number, propId: number, slot: number) {
		this.control(RecordKind.Define, entityId, propId, slot, 0, 2);
	}

	/** Slot changes since the last call, to be replayed before the records that follow. */
	replay(entries: Uint32Array) {
		if (this.logged + entries.length > this.log.length)
			this.log = grown(this.log, this.logged, this.logged + entries.length);
		this.log.set(entries, this.logged);
		this.logged += entries.length;
		this.control(RecordKind.Log, 0, this.logged, 0, 0, 1);
	}

	number(entityId: number, field: RecordField, index: number, value: number) {
		this.field(RecordKind.Number, entityId, field, index);
		this.floats[this.float++] = value;
	}

	boolean(entityId: number, field: RecordField, index: number, value: boolean) {
		this.field(RecordKind.Boolean, entityId, field, index);
		this.ints[this.int++] = value ? 1 : 0;
	}

	vector(entityId: number, field: RecordField, index: number, x: number, y: number, z: number) {
		this.field(RecordKind.Vector3, entityId, field, index);
		this.floats[this.float] = x;
		this.floats[this.float + 1] = y;
		this.floats[this.float + 2] = z;
		this.float += 3;
	}

	/** Low and high halves of a BigInt, or offset and length in `bytes`. */
	private pair(kind: number, entityId: number, field: RecordField, index: number, a: number, b: number) {
		this.field(kind, entityId, field, index);
		this.ints[this.int++] = a;
		this.ints[this.int++] = b;
	}

	bigint(entityId: number, field: RecordField, index: number, low: number, high: number) {
		this.pair(RecordKind.BigInt, entityId, field, index, low, high);
	}

	/** Bytes for a String or Bytes record, copied from `source`. */
	raw(entityId: number, field: RecordField, index: number, kind: number, source: Uint8Array) {
		if (this.byte + source.length > this.bytes.length)
			this.bytes = grown(this.bytes, this.byte, this.byte + source.length);
		this.bytes.set(source, this.byte);
		this.pair(kind, entityId, field, index, this.byte, source.length);
		this.byte += source.length;
	}

	/** Any value the JS decoders produce. */
	value(entityId: number, field: RecordField, index: number, value: unknown) {
		switch (typeof value) {
			case 'number':
				return this.number(entityId, field, index, value);
			case 'boolean':
				return this.boolean(entityId, field, index, value);
			case 'bigint':
				return this.bigint(
					entityId,
					field,
					index,
					Number(value & 0xffffffffn),
					Number((value >> 32n) & 0xffffffffn)
				);
			case 'string':
				return this.raw(entityId, field, index, RecordKind.String, utf8.encode(value));
		}
		if (value instanceof Uint8Array) return this.raw(entityId, field, index, RecordKind.Bytes, value);
		if (Array.isArray(value)) {
			if (value.length === 3) return this.vector(entityId, field, index, value[0], value[1], value[2]);
			this.field(RecordKind.Numbers, entityId, field, index);
			this.ints[this.int++] = value.length;
			if (this.float + value.length > this.floats.length)
				this.floats = grown(this.floats, this.float, this.float + value.length);
			for (const element of value) this.floats[this.float++] = element as number;
			return;
		}
		throw new TypeError(`Unsupported entity value for the pipeline: ${Object.prototype.toString.call(value)}`);
	}

	endJob() {
		this.jobEnds.push(this.int);
	}

	private spares: EntityRecords[] = [];

	/** Buffers of an applied batch, returned by the main thread for reuse. */
	recycle(records: EntityRecords) {
		this.spares.push(records);
	}

	/** Hand the batch over (its buffers are transferred) and start a new one. */
	take(error?: EntityRecords['error']): EntityRecords {
		const { ints, floats, bytes, log } = this;
		const records: EntityRecords = { ints, floats, bytes, log, jobEnds: this.jobEnds, ...(error ? { error } : {}) };
		this.int = this.float = this.byte = this.logged = 0;
		this.jobEnds = [];
		// Reuse returned buffers: fresh multi-megabyte buffers per batch cost page faults on both threads.
		const spare = this.spares.pop();
		this.ints = spare && spare.ints.length >= ints.length ? spare.ints : new Int32Array(ints.length);
		this.floats = spare && spare.floats.length >= floats.length ? spare.floats : new Float64Array(floats.length);
		this.bytes = spare && spare.bytes.length >= bytes.length ? spare.bytes : new Uint8Array(bytes.length);
		this.log = spare && spare.log.length >= log.length ? spare.log : new Uint32Array(log.length);
		return records;
	}
}

/** The typed array buffers of a batch, for a transfer list. */
export const recordBuffers = ({ ints, floats, bytes, log }: EntityRecords): Transferable[] => [
	ints.buffer,
	floats.buffer,
	bytes.buffer,
	log.buffer
];
