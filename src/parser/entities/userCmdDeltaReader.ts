/** Runtime primitives shared by the generated delta message readers. */
export class DeltaFormatError extends Error {}
export type DeltaObject = Record<string, unknown>;
/** First byte of a list operation that empties the list. */
export const RESET_LIST = -1;

/**
 * Whether there is a baseline to copy. The generated readers spread it themselves: V8 copies an
 * object quickly only where one expression sees few shapes, and a shared helper would see them all.
 */
export const isMessage = (value: unknown): value is DeltaObject =>
	value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value);

const floatBits = new Uint32Array(1);
const floatValue = new Float32Array(floatBits.buffer);
const strings = new TextDecoder('utf-8');

export class DeltaReader {
	pos = 0;
	private high = 0;
	constructor(readonly data: Uint8Array) {}

	key(end: number): number {
		let value = 0;
		for (let shift = 0; shift < 35; shift += 7) {
			if (this.pos >= end) throw new DeltaFormatError('truncated varint');
			const byte = this.data[this.pos++]!;
			if (shift === 28 && byte > 15) throw new DeltaFormatError('uint32 varint overflow');
			value |= (byte & 127) << shift;
			if (byte < 128) return value >>> 0;
		}
		throw new DeltaFormatError('varint too long');
	}

	/** Scalar varints permit ten bytes even for int32/uint32, but must fit uint64. */
	uint32(end: number): number {
		if (this.pos >= end) throw new DeltaFormatError('truncated varint');
		let byte = this.data[this.pos++]!;
		this.high = 0;
		if (byte < 128) return byte;
		let low = byte & 127;
		for (let count = 1; count < 10; count++) {
			if (this.pos >= end) throw new DeltaFormatError('truncated varint');
			byte = this.data[this.pos++]!;
			if (count < 4) low |= (byte & 127) << (count * 7);
			else if (count === 4) {
				low |= (byte & 15) << 28;
				this.high = (byte & 112) >>> 4;
			} else {
				if (count === 9 && byte > 1) throw new DeltaFormatError('uint64 varint overflow');
				this.high |= (byte & 127) << (count * 7 - 32);
			}
			if (byte < 128) return low >>> 0;
		}
		throw new DeltaFormatError('varint too long');
	}

	int32(end: number): number {
		return this.uint32(end) | 0;
	}
	bool(end: number): boolean {
		return this.uint32(end) !== 0 || this.high !== 0;
	}
	uint64(end: number): string {
		const low = this.uint32(end);
		return this.high === 0 ? String(low) : String((BigInt(this.high >>> 0) << 32n) | BigInt(low));
	}
	int64(end: number): string {
		const low = this.uint32(end);
		return this.high === 0 ? String(low) : String((BigInt(this.high) << 32n) | BigInt(low));
	}
	float(end: number): number {
		if (end - this.pos < 4) throw new DeltaFormatError('truncated float');
		const { data, pos } = this;
		floatBits[0] = data[pos]! | (data[pos + 1]! << 8) | (data[pos + 2]! << 16) | (data[pos + 3]! << 24);
		this.pos = pos + 4;
		return floatValue[0]!;
	}
	messageEnd(end: number): number {
		const length = this.key(end);
		if (length > end - this.pos) throw new DeltaFormatError('truncated field');
		return this.pos + length;
	}
	bytes(end: number): Uint8Array {
		const next = this.messageEnd(end);
		const bytes = this.data.subarray(this.pos, next);
		this.pos = next;
		return bytes;
	}
	string(end: number): string {
		return strings.decode(this.bytes(end));
	}
	wire(tag: number, expected: number): void {
		if ((tag & 7) !== expected) throw new DeltaFormatError('wrong wire type');
	}
	skip(tag: number, end: number): void {
		if (tag >>> 3 === 0) throw new DeltaFormatError('field number 0');
		switch (tag & 7) {
			case 0:
				this.uint32(end);
				return;
			case 1:
				if (end - this.pos < 8) throw new DeltaFormatError('truncated field');
				this.pos += 8;
				return;
			case 2:
				this.pos = this.messageEnd(end);
				return;
			case 5:
				if (end - this.pos < 4) throw new DeltaFormatError('truncated field');
				this.pos += 4;
				return;
			default:
				throw new DeltaFormatError('unsupported wire type');
		}
	}
}

const EMPTY_ELEMENT = new Uint8Array(0);

/**
 * Apply a repeated-field delta. Each payload, given as its first byte and end in the reader's data
 * (or RESET_LIST for an emptied list), is a sequence of index operations:
 * `(n << 3) | 7` sets the length to `n` (dropping the tail, or appending empty
 * elements), and `(i << 3) | 2` carries a delta for element `i`, merged into the
 * element currently at that index. The baseline is the previous command's list,
 * so an element that starts out empty is encoded against an empty message, even
 * if a longer list existed before it was truncated. FullPacket copies of the same
 * commands confirm this; it is also how demoinfocs-golang and demofile-net decode it.
 */
export function decodeReplacementList<T>(
	reader: DeltaReader,
	payloads: readonly number[],
	decode: (reader: DeltaReader, end: number, baseline: unknown, lists: undefined, fresh: boolean) => DeltaObject,
	baseline: readonly T[]
): T[] {
	// null marks an element appended empty by a length operation; undefined is a gap.
	const items: (T | null | undefined)[] = [...baseline];
	for (let i = 0; i < payloads.length; i += 2) {
		if (payloads[i] === RESET_LIST) {
			items.length = 0;
			continue;
		}
		reader.pos = payloads[i]!;
		const payloadEnd = payloads[i + 1]!;
		while (reader.pos < payloadEnd) {
			const tag = reader.key(payloadEnd);
			const index = tag >>> 3;
			if ((tag & 7) === 7) {
				if (index > 4096) throw new DeltaFormatError('repeated field length out of range');
				if (index <= items.length) items.length = index;
				else while (items.length < index) items.push(null);
			} else {
				reader.wire(tag, 2);
				if (index >= 4096) throw new DeltaFormatError('repeated element index out of range');
				const end = reader.messageEnd(payloadEnd);
				const previous = items[index] ?? undefined;
				// The generated readers copy the baseline element, so the previous command keeps its own.
				items[index] = decode(reader, end, previous, undefined, previous === undefined) as T;
			}
		}
	}
	for (let i = 0; i < items.length; i++) {
		const item = items[i];
		// An element past the end without a length operation leaves a gap that no rule fills.
		if (item === undefined) throw new DeltaFormatError('repeated element was never provided');
		if (item === null) items[i] = decode(new DeltaReader(EMPTY_ELEMENT), 0, undefined, undefined, true) as T;
	}
	return items as T[];
}
