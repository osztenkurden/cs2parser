import type { BitBuffer } from '../ubitreader.js';

export type QuantalizedFloat = {
	low: number;
	high: number;
	high_low_mul: number;
	dec_mul: number;
	offset: number;
	bit_count: number;
	flags: number;
	no_scale: boolean;
};

const QFF_ROUNDDOWN = 1 << 0;
const QFF_ROUNDUP = 1 << 1;
const QFF_ENCODE_ZERO = 1 << 2;
const QFF_ENCODE_INTEGERS = 1 << 3;

export const getQuantalizedFloat = (
	bitcount: number,
	flags?: number,
	low_value?: number,
	high_value?: number
): QuantalizedFloat => {
	const qf: QuantalizedFloat = {
		no_scale: false,
		bit_count: bitcount,
		dec_mul: 0.0,
		low: 0.0,
		high: 0.0,
		high_low_mul: 0.0,
		offset: 0.0,
		flags: 0
	};

	if (bitcount == 0 || bitcount >= 32) {
		qf.no_scale = true;
		qf.bit_count = 32;
		return qf;
	}

	qf.bit_count = bitcount;
	if (low_value !== undefined) {
		qf.low = low_value;
	}

	if (high_value !== undefined) {
		qf.high = high_value;
	}

	if (flags !== undefined) {
		qf.flags = flags;
		validateFlags(qf);
	}

	// 2 ** n, not 1 << n: a shift wraps negative at 31 bits.
	let steps = 2 ** qf.bit_count;

	if ((qf.flags & QFF_ROUNDDOWN) != 0) {
		const range = qf.high - qf.low;
		qf.offset = range / steps;
		qf.high -= qf.offset;
	} else if ((qf.flags & QFF_ROUNDUP) != 0) {
		const range = qf.high - qf.low;
		qf.offset = range / steps;
		qf.low += qf.offset;
	}

	if ((qf.flags & QFF_ENCODE_INTEGERS) != 0) {
		let delta = qf.high - qf.low;
		if (delta < 1.0) {
			delta = 1.0;
		}
		const delta_log2 = Math.ceil(Math.log2(delta));
		// At most 32 bits are read; a larger range (corrupt schema) would never terminate below.
		if (!(delta_log2 <= 31))
			throw new RangeError(`Quantized float integer range too large: [${qf.low}, ${qf.high}]`);
		const range_2 = 2 ** delta_log2;
		let bit_count = qf.bit_count;

		while (2 ** bit_count <= range_2) {
			bit_count += 1;
		}

		if (bit_count > qf.bit_count) {
			qf.bit_count = bit_count;
			steps = 2 ** qf.bit_count;
		}

		qf.offset = range_2 / steps;
		qf.high = qf.low + (range_2 - qf.offset);
	}

	assignMultipliers(qf, steps);
	qf.flags = pruneFlags(bitcount, qf.flags, low_value ?? 0, high_value ?? 0);

	return qf;
};

const f32 = Math.fround;

/**
 * Drop ROUNDDOWN / ROUNDUP / ENCODE_ZERO when the encoder would never need them, exactly as the
 * engine decides it: float32 arithmetic with every intermediate rounded, and quantize() rounding to
 * nearest. Each kept flag costs one bit before every value, so a wrong decision desyncs the entity
 * stream — e.g. CBeam.m_fWidth (10 bits, [0, 102.3], ROUNDUP) quantizes 102.3 to 1022.99994, which
 * rounds to 1023, so the engine drops ROUNDUP; truncating kept it and read a phantom bit.
 * `flags` are the already validated flags. Decoding keeps its own (float64) arithmetic.
 */
const pruneFlags = (bitcount: number, flags: number, lowValue: number, highValue: number): number => {
	if ((flags & (QFF_ROUNDDOWN | QFF_ROUNDUP | QFF_ENCODE_ZERO)) === 0) return flags;
	const steps = 2 ** bitcount;
	let low = f32(lowValue);
	let high = f32(highValue);
	if ((flags & QFF_ROUNDDOWN) !== 0) high = f32(high - f32(f32(high - low) / steps));
	else if ((flags & QFF_ROUNDUP) !== 0) low = f32(low + f32(f32(high - low) / steps));

	const range = f32(high - low);
	const max = steps - 1;
	let highLowMul = Math.abs(range) <= 0 ? max : f32(max / range);
	if (f32(highLowMul * range) > max) {
		for (const multiplier of Q_FLOAT_MULTIPLIERS) {
			highLowMul = f32(f32(max / range) * f32(multiplier));
			if (f32(highLowMul * range) <= max) break;
		}
	}
	const decMul = f32(1 / (steps - 1));
	const quantize = (value: number) => {
		if (value < low) return low;
		if (value > high) return high;
		const i = Math.trunc(f32(f32(f32(value - low) * highLowMul) + 0.5));
		return f32(low + f32(f32(high - low) * f32(f32(i) * decMul)));
	};

	if ((flags & QFF_ROUNDDOWN) !== 0 && quantize(low) === low) flags &= ~QFF_ROUNDDOWN;
	if ((flags & QFF_ROUNDUP) !== 0 && quantize(high) === high) flags &= ~QFF_ROUNDUP;
	if ((flags & QFF_ENCODE_ZERO) !== 0 && quantize(0) === 0) flags &= ~QFF_ENCODE_ZERO;
	return flags;
};

const Q_FLOAT_MULTIPLIERS = [0.9999, 0.99, 0.9, 0.8, 0.7];

const assignMultipliers = (qf: QuantalizedFloat, steps: number) => {
	qf.high_low_mul = 0.0;
	const range = qf.high - qf.low;

	const high: number = qf.bit_count === 32 ? 0xfffffffe : 2 ** qf.bit_count - 1;

	let high_mul: number = Math.abs(range) <= 0.0 ? high : high / range;

	if (high_mul * range > high) {
		for (const multiplier of Q_FLOAT_MULTIPLIERS) {
			high_mul = (high / range) * multiplier;
			if (high_mul * range > high) {
				continue;
			}
			break;
		}
	}

	qf.high_low_mul = high_mul;
	qf.dec_mul = 1.0 / (steps - 1);
};
const validateFlags = (qf: QuantalizedFloat) => {
	if (qf.flags === 0) {
		return;
	}

	if ((qf.low === 0.0 && (qf.flags & QFF_ROUNDDOWN) !== 0) || (qf.high === 0.0 && (qf.flags & QFF_ROUNDUP) !== 0)) {
		qf.flags &= ~QFF_ENCODE_ZERO;
	}

	if (qf.low === 0.0 && (qf.flags & QFF_ENCODE_ZERO) !== 0) {
		qf.flags |= QFF_ROUNDDOWN;
		qf.flags &= ~QFF_ENCODE_ZERO;
	}

	if (qf.high === 0.0 && (qf.flags & QFF_ENCODE_ZERO) !== 0) {
		qf.flags |= QFF_ROUNDUP;
		qf.flags &= ~QFF_ENCODE_ZERO;
	}

	if (qf.low > 0.0 || qf.high < 0.0) {
		qf.flags &= ~QFF_ENCODE_ZERO;
	}

	if ((qf.flags & QFF_ENCODE_INTEGERS) !== 0) {
		qf.flags &= ~(QFF_ROUNDUP | QFF_ROUNDDOWN | QFF_ENCODE_ZERO);
	}
};

export const decodeQfloat = (reader: BitBuffer, qf: Readonly<QuantalizedFloat>) => {
	if (qf.flags !== 0) {
		if ((qf.flags & QFF_ROUNDDOWN) !== 0 && reader.readBoolean()) {
			return qf.low;
		}

		if ((qf.flags & QFF_ROUNDUP) !== 0 && reader.readBoolean()) {
			return qf.high;
		}

		if ((qf.flags & QFF_ENCODE_ZERO) !== 0 && reader.readBoolean()) {
			return 0;
		}
	}
	const bits = reader.ReadUBits(qf.bit_count);

	return qf.low + (qf.high - qf.low) * bits * qf.dec_mul;
};
