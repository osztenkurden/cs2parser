/**
 * Compact entity operations the pipeline worker sends to the main thread: entity creation and
 * deletion, then decoded property values, in the order a sequential parse would apply them.
 * Each record is INT_STRIDE ints ([kind, entityId, a, index, flags]) and FLOAT_STRIDE doubles.
 */
export const RecordKind = {
	Number: 0,
	Boolean: 1,
	/** Three numbers in the three doubles. */
	Vector3: 2,
	/** Unsigned 64-bit: low 32 bits in x, high in y. */
	BigInt: 3,
	/** UTF-8 in `bytes` at x, length y. */
	String: 4,
	/** Raw bytes in `bytes` at x, length y. */
	Bytes: 5,
	/** Numbers in `numbers` at x, count y (vectors other than three components). */
	Numbers: 6,
	/** a = class id, index = serial, flags = CreateFlag. */
	Create: 8,
	Delete: 9
} as const;
/** Flags on property records. */
export const UpdateFlag = { Resize: 1, Lifecycle: 2 } as const;
/** Flags on create records. */
export const CreateFlag = { Refresh: 1, Stored: 2 } as const;
export const INT_STRIDE = 5;
export const FLOAT_STRIDE = 3;

/** One worker batch: records for consecutive packet jobs. `jobEnds[j]` is the end record of job j. */
export type EntityRecords = {
	count: number;
	ints: Int32Array;
	floats: Float64Array;
	bytes: Uint8Array;
	numbers: Float64Array;
	jobEnds: number[];
	/** A decode failure in job `job`; records of the jobs before it are complete. */
	error?: { job: number; value: unknown };
};

const utf8 = new TextEncoder();

export class RecordWriter {
	count = 0;
	private ints: Int32Array = new Int32Array(INT_STRIDE * 8192);
	private floats: Float64Array = new Float64Array(FLOAT_STRIDE * 8192);
	private bytes: Uint8Array = new Uint8Array(64 * 1024);
	private byteLength = 0;
	private numbers: Float64Array = new Float64Array(1024);
	private numberLength = 0;
	private jobEnds: number[] = [];

	private reserve(): number {
		if (this.count * INT_STRIDE === this.ints.length) {
			const ints = new Int32Array(this.ints.length * 2);
			ints.set(this.ints);
			this.ints = ints;
			const floats = new Float64Array(this.floats.length * 2);
			floats.set(this.floats);
			this.floats = floats;
		}
		return this.count++;
	}

	private record(kind: number, entityId: number, a: number, index: number, flags: number): number {
		const record = this.reserve();
		const i = record * INT_STRIDE;
		this.ints[i] = kind;
		this.ints[i + 1] = entityId;
		this.ints[i + 2] = a;
		this.ints[i + 3] = index;
		this.ints[i + 4] = flags;
		return record * FLOAT_STRIDE;
	}

	private reserveBytes(length: number): number {
		if (this.byteLength + length > this.bytes.length) {
			const bytes = new Uint8Array(Math.max(this.bytes.length * 2, this.byteLength + length));
			bytes.set(this.bytes.subarray(0, this.byteLength));
			this.bytes = bytes;
		}
		const offset = this.byteLength;
		this.byteLength += length;
		return offset;
	}

	create(entityId: number, classId: number, serial: number, flags: number) {
		this.record(RecordKind.Create, entityId, classId, serial, flags);
	}

	remove(entityId: number) {
		this.record(RecordKind.Delete, entityId, 0, 0, 0);
	}

	/** A WASM-decoded number, boolean or vector: the same three doubles the WASM result holds. */
	scalar(
		entityId: number,
		propId: number,
		index: number,
		flags: number,
		kind: number,
		x: number,
		y: number,
		z: number
	) {
		const f = this.record(kind, entityId, propId, index, flags);
		this.floats[f] = x;
		this.floats[f + 1] = y;
		this.floats[f + 2] = z;
	}

	/** Bytes for a String or Bytes record, copied from `source`. */
	raw(entityId: number, propId: number, index: number, flags: number, kind: number, source: Uint8Array) {
		const offset = this.reserveBytes(source.length);
		this.bytes.set(source, offset);
		const f = this.record(kind, entityId, propId, index, flags);
		this.floats[f] = offset;
		this.floats[f + 1] = source.length;
	}

	/** Any value the JS decoders produce. */
	value(entityId: number, propId: number, index: number, flags: number, value: unknown) {
		switch (typeof value) {
			case 'number':
				this.scalar(entityId, propId, index, flags, RecordKind.Number, value, 0, 0);
				return;
			case 'boolean':
				this.scalar(entityId, propId, index, flags, RecordKind.Boolean, value ? 1 : 0, 0, 0);
				return;
			case 'bigint':
				this.scalar(
					entityId,
					propId,
					index,
					flags,
					RecordKind.BigInt,
					Number(value & 0xffffffffn),
					Number((value >> 32n) & 0xffffffffn),
					0
				);
				return;
			case 'string': {
				const offset = this.reserveBytes(value.length * 3);
				const { written } = utf8.encodeInto(value, this.bytes.subarray(offset));
				this.byteLength = offset + written;
				const f = this.record(RecordKind.String, entityId, propId, index, flags);
				this.floats[f] = offset;
				this.floats[f + 1] = written;
				return;
			}
		}
		if (value instanceof Uint8Array) return this.raw(entityId, propId, index, flags, RecordKind.Bytes, value);
		if (Array.isArray(value)) {
			if (value.length === 3)
				return this.scalar(entityId, propId, index, flags, RecordKind.Vector3, value[0], value[1], value[2]);
			if (this.numberLength + value.length > this.numbers.length) {
				const numbers = new Float64Array(Math.max(this.numbers.length * 2, this.numberLength + value.length));
				numbers.set(this.numbers.subarray(0, this.numberLength));
				this.numbers = numbers;
			}
			const offset = this.numberLength;
			for (let i = 0; i < value.length; i++) this.numbers[offset + i] = value[i] as number;
			this.numberLength += value.length;
			const f = this.record(RecordKind.Numbers, entityId, propId, index, flags);
			this.floats[f] = offset;
			this.floats[f + 1] = value.length;
			return;
		}
		throw new TypeError(`Unsupported entity value for the pipeline: ${Object.prototype.toString.call(value)}`);
	}

	endJob() {
		this.jobEnds.push(this.count);
	}

	private spares: EntityRecords[] = [];

	/** Buffers of an applied batch, returned by the main thread for reuse. */
	recycle(records: EntityRecords) {
		this.spares.push(records);
	}

	/** Hand the batch over (its buffers are transferred) and start a new one. */
	take(error?: EntityRecords['error']): EntityRecords {
		const records: EntityRecords = {
			count: this.count,
			ints: this.ints,
			floats: this.floats,
			bytes: this.bytes,
			numbers: this.numbers,
			jobEnds: this.jobEnds,
			...(error ? { error } : {})
		};
		this.count = 0;
		this.byteLength = 0;
		this.numberLength = 0;
		this.jobEnds = [];
		// Reuse returned buffers: fresh multi-megabyte buffers per batch cost page faults on both threads.
		const spare = this.spares.pop();
		this.ints = spare && spare.ints.length >= this.ints.length ? spare.ints : new Int32Array(this.ints.length);
		this.floats =
			spare && spare.floats.length >= this.floats.length ? spare.floats : new Float64Array(this.floats.length);
		this.bytes = spare && spare.bytes.length >= this.bytes.length ? spare.bytes : new Uint8Array(this.bytes.length);
		this.numbers =
			spare && spare.numbers.length >= this.numbers.length
				? spare.numbers
				: new Float64Array(this.numbers.length);
		return records;
	}
}
