import { yieldToEventLoop } from './yield.js';
import type { BaseDemoReader, SessionOptions } from './base.js';
import { ParseSession } from './entities/parseSession.js';
import { Storage } from './entities/entityMode.js';
import type { ParseOutcome } from './entities/types.js';
import { UnusableCheckpointError, type DecoderCheckpoint } from './replayState.js';
import type { DemoByteSource, ReusableByteSource } from '../replay/source.js';
import { estimateCheckpointBytes } from '../replay/memory.js';

export interface SeekOptions {
	signal?: AbortSignal;
}
export interface SeekLimits {
	/** Maximum retained hydration metadata estimate. Default 32 MiB. */
	maxSeekBytes?: number;
	/** Maximum retained FullPacket locations. Default 4096. */
	maxFullPackets?: number;
	/** Maximum encoded command size. Default 64 MiB. */
	maxFrameBytes?: number;
}
export type SeekOutcome = { status: 'complete'; tick: number } | { status: 'incomplete' | 'cancelled' };

/** Throw for an invalid seek limit. */
export const validateSeekLimits = (limits: SeekLimits) => {
	for (const [name, value] of [
		['maxSeekBytes', limits.maxSeekBytes ?? 32 * 1024 * 1024],
		['maxFullPackets', limits.maxFullPackets ?? 4096],
		['maxFrameBytes', limits.maxFrameBytes ?? 64 * 1024 * 1024]
	] as const)
		if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`Invalid ${name}`);
};
interface Frame {
	offset: number;
	end: number;
	tick: number;
	command: number;
	commandBase: number;
	headerSize: number;
}
interface Location {
	readonly tick: number;
	readonly offset: number;
}
class TruncatedDemo extends Error {}
const READ_AHEAD_BYTES = 256 * 1024;
/** Free space in front of a reused read-ahead buffer, for the unread rest of the one before it. */
const HEADROOM_BYTES = 64 * 1024;

/** Internal random-access command reader with bounded read-ahead. */
class Commands {
	private cache: Uint8Array = new Uint8Array(0);
	private carry: Uint8Array = new Uint8Array(0);
	private cacheOffset = 0;
	private pending?: { offset: number; promise: Promise<Uint8Array>; abort: AbortController; buffer?: Uint8Array };
	/** The reusable buffer `cache` lies in, and those nothing refers to any more. */
	private cacheBuffer: Uint8Array | undefined;
	private readonly spareBuffers: Uint8Array[] = [];
	readonly size: number;
	private source?: DemoByteSource;
	bytesRead = 0;
	readAhead = READ_AHEAD_BYTES;
	constructor(
		source: DemoByteSource,
		private maxFrameBytes: number
	) {
		this.source = source;
		this.size = source.size;
	}
	bytes(offset: number, length: number, signal?: AbortSignal): Uint8Array | Promise<Uint8Array> {
		signal?.throwIfAborted();
		if (offset + length > this.size) throw new TruncatedDemo('Truncated demo command');
		if (offset >= this.cacheOffset && offset + length <= this.cacheOffset + this.cache.length)
			return this.cache.subarray(offset - this.cacheOffset, offset - this.cacheOffset + length);
		return this.refill(offset, length, signal);
	}
	stopReadAhead() {
		this.pending?.abort.abort();
		this.pending = undefined;
	}
	dispose() {
		this.stopReadAhead();
		this.cache = new Uint8Array(0);
		this.carry = new Uint8Array(0);
		this.cacheBuffer = undefined;
		this.spareBuffers.length = 0;
		this.source = undefined;
	}
	private async read(offset: number, length: number, signal?: AbortSignal) {
		const source = this.source;
		if (!source) throw new Error('Seek session is disposed');
		const bytes = await source.read(offset, length, signal);
		signal?.throwIfAborted();
		if (bytes.length !== length) throw new Error('Truncated byte source read');
		this.bytesRead += bytes.length;
		return bytes;
	}
	private async readInto(
		source: ReusableByteSource,
		buffer: Uint8Array,
		offset: number,
		length: number,
		signal: AbortSignal
	) {
		const bytes = buffer.subarray(HEADROOM_BYTES, HEADROOM_BYTES + length);
		await source.readInto(bytes, offset, signal);
		this.bytesRead += length;
		return bytes;
	}
	private async refill(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
		do {
			const available =
				offset >= this.cacheOffset ? Math.max(0, this.cacheOffset + this.cache.length - offset) : 0;
			const pending = this.pending;
			this.pending = undefined;
			let bytes: Uint8Array;
			let buffer: Uint8Array | undefined;
			if (pending?.offset === offset + available) {
				bytes = await pending.promise;
				buffer = pending.buffer;
			} else {
				// Its buffer may still be written to, so it is not reused.
				pending?.abort.abort();
				const fetched = Math.min(Math.max(length, this.readAhead), this.size - offset) - available;
				bytes = await this.read(offset + available, fetched, signal);
			}
			signal?.throwIfAborted();
			// Command decoding borrows its window only until it returns, just as stream parsing does,
			// so the storage behind the previous window can be used again.
			const previous = this.cacheBuffer;
			if (buffer && available <= HEADROOM_BYTES) {
				const start = HEADROOM_BYTES - available;
				if (available) buffer.set(this.cache.subarray(offset - this.cacheOffset), start);
				this.cache = buffer.subarray(start, HEADROOM_BYTES + bytes.length);
				this.cacheBuffer = buffer;
			} else {
				if (available) {
					const size = available + bytes.length;
					if (this.carry.length < size) this.carry = new Uint8Array(Math.max(size, this.carry.length * 2));
					const joined = this.carry;
					joined.set(this.cache.subarray(offset - this.cacheOffset));
					joined.set(bytes, available);
					this.cache = joined.subarray(0, size);
					if (buffer) this.spareBuffers.push(buffer);
				} else {
					this.cache = bytes;
				}
				this.cacheBuffer = undefined;
			}
			if (previous) this.spareBuffers.push(previous);
			this.cacheOffset = offset;
		} while (this.cache.length < length);
		const end = this.cacheOffset + this.cache.length;
		if (this.readAhead === READ_AHEAD_BYTES && end < this.size) {
			const abort = new AbortController();
			const size = Math.min(this.readAhead, this.size - end);
			const either = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
			const source = this.source;
			let buffer: Uint8Array | undefined;
			let promise: Promise<Uint8Array>;
			if (source && 'readInto' in source) {
				buffer = this.spareBuffers.pop() ?? new Uint8Array(HEADROOM_BYTES + READ_AHEAD_BYTES);
				promise = this.readInto(source as ReusableByteSource, buffer, end, size, either);
			} else promise = this.read(end, size, either);
			// Report speculative read errors only if parsing reaches those bytes.
			void promise.catch(() => {});
			this.pending = { offset: end, promise, abort, buffer };
		}
		return this.cache.subarray(0, length);
	}
	decode(session: ParseSession, frame: Frame, signal?: AbortSignal): void | Promise<void> {
		signal?.throwIfAborted();
		if (frame.offset >= this.cacheOffset && frame.end <= this.cacheOffset + this.cache.length) {
			session.readCommand(
				this.cache,
				frame.offset,
				frame.commandBase,
				frame.headerSize,
				frame.offset - this.cacheOffset,
				frame.end - frame.offset
			);
			return;
		}
		return this.refill(frame.offset, frame.end - frame.offset, signal).then(bytes => {
			signal?.throwIfAborted();
			session.readCommand(bytes, frame.offset, frame.commandBase, frame.headerSize);
		});
	}
	frame(offset: number, signal?: AbortSignal): Frame | Promise<Frame> {
		signal?.throwIfAborted();
		const headerLength = Math.min(15, this.size - offset);
		if (offset >= this.cacheOffset && offset + headerLength <= this.cacheOffset + this.cache.length)
			return this.readFrame(this.cache, offset, offset - this.cacheOffset);
		const bytes = this.bytes(offset, headerLength, signal);
		return bytes instanceof Promise
			? bytes.then(bytes => this.readFrame(bytes, offset))
			: this.readFrame(bytes, offset);
	}
	private readFrame(bytes: Uint8Array, offset: number, start = 0): Frame {
		let position = start;
		const varint = () => {
			let value = 0;
			for (let shift = 0; shift < 35; shift += 7) {
				const byte = bytes[position++];
				if (byte === undefined) throw new TruncatedDemo('Truncated command header');
				if (shift === 28 && byte > 15) throw new Error('Invalid frame varint');
				value |= (byte & 127) << shift;
				if (!(byte & 128)) return value >>> 0;
			}
			throw new Error('Invalid frame varint');
		};
		const commandBase = varint();
		const command = commandBase & ~64;
		const rawTick = varint();
		const length = varint();
		if (length > this.maxFrameBytes) throw new Error('Demo command exceeds maxFrameBytes');
		const end = offset + position - start + length;
		if (end > this.size) throw new TruncatedDemo('Truncated command payload');
		return {
			offset,
			end,
			tick: rawTick === 0xffffffff ? -1 : rawTick,
			command,
			commandBase,
			headerSize: position - start
		};
	}
}

/** Private driver; applications use DemoReader.parseDemo/pause/seekTo/resume and existing events. */
export class SeekSession {
	private readonly commands: Commands;
	private session: ParseSession;
	private offset = 16;
	private ready = true;
	private headerValidated = false;
	private readingTrailer = false;
	private readonly abort = new AbortController();
	private readonly onCancel = () => this.abort.abort();
	private locations: Location[] = [];
	private readonly bad = new Set<number>();
	private seed: DecoderCheckpoint | undefined;
	private seedBytes = 0;
	private scanOffset = 16;
	private scannedToEnd = false;
	private importedIndex = false;
	private lastTick = -1;
	private lastYield = 0;
	private cooperate(signal?: AbortSignal): void | Promise<void> {
		if (performance.now() - this.lastYield > 16) {
			return yieldToEventLoop().then(() => {
				this.lastYield = performance.now();
				this.parser._reportSeekProgress(this.bytesRead);
				signal?.throwIfAborted();
			});
		}
		signal?.throwIfAborted();
	}
	isSeeking = false;
	get fullPackets(): readonly Location[] {
		return Object.freeze(this.locations.slice());
	}
	setSeekIndex(index: Record<number, number>): void {
		const locations = Object.entries(index)
			.map(([tick, offset]) => Object.freeze({ tick: Number(tick), offset }))
			.sort((a, b) => a.offset - b.offset);
		if (locations.some(location => location.offset > this.commands.size - 3))
			throw new RangeError('Seek index offset is outside the demo');
		if (locations.length > (this.options.maxFullPackets ?? 4096))
			throw new Error('FullPacket location capacity exceeded');
		if (locations.length * 80 + 32 > (this.options.maxSeekBytes ?? 32 * 1024 * 1024))
			throw new Error('Seek metadata exceeds maxSeekBytes');
		this.locations = locations;
		this.bad.clear();
		this.seed = undefined;
		this.seedBytes = 0;
		this.importedIndex = locations.length > 0;
		this.scanOffset = 16;
		this.scannedToEnd = false;
	}
	get memoryBytes() {
		return this.seedBytes + this.locations.length * 80 + 32;
	}
	get canRead() {
		return this.ready;
	}
	get position() {
		return this.offset;
	}
	get bytesRead() {
		return this.commands.bytesRead;
	}
	constructor(
		private parser: BaseDemoReader,
		source: DemoByteSource,
		private options: SessionOptions,
		private createReader: () => BaseDemoReader
	) {
		if (!source || !Number.isSafeInteger(source.size) || source.size < 16 || typeof source.read !== 'function')
			throw new TypeError('Expected a seekable raw demo source');
		validateSeekLimits(options);
		this.commands = new Commands(source, options.maxFrameBytes ?? 64 * 1024 * 1024);
		this.session = this.makeSession(this.parser, this.options.storage);
		this.parser._onInternal('cancel', this.onCancel);
	}
	private makeSession(reader: BaseDemoReader, entities: Storage, restore?: DecoderCheckpoint) {
		return new ParseSession(
			new Uint8Array(16),
			entities,
			queue => {
				try {
					for (const element of queue) {
						if (reader.hasEnded) break;
						reader.emit(element[0], element[1] as never);
					}
				} finally {
					queue.length = 0;
				}
			},
			reader,
			this.options,
			restore
		);
	}
	private note(frame: Frame) {
		if (frame.command !== 13 || this.locations.some(location => location.offset === frame.offset)) return;
		if (this.locations.length >= (this.options.maxFullPackets ?? 4096))
			throw new Error('FullPacket location capacity exceeded');
		if (this.memoryBytes + 80 > (this.options.maxSeekBytes ?? 32 * 1024 * 1024))
			throw new Error('Seek metadata exceeds maxSeekBytes');
		this.locations.push(Object.freeze({ tick: frame.tick, offset: frame.offset }));
		this.locations.sort((a, b) => a.offset - b.offset);
	}
	async advance(shouldPause: () => boolean): Promise<void> {
		const signal = this.abort.signal;
		const started = performance.now();
		try {
			if (this.readingTrailer) {
				if (this.parser.listenerCount('DEM_FileInfo') || this.parser.listenerCount('DEM_SpawnGroups')) {
					while (true) {
						let trailer: Frame | Promise<Frame>;
						try {
							trailer = this.commands.frame(this.offset, signal);
							if (trailer instanceof Promise) trailer = await trailer;
						} catch (error) {
							if (error instanceof TruncatedDemo) break;
							throw error;
						}
						const decoded = this.commands.decode(this.session, trailer, signal);
						if (decoded) await decoded;
						this.offset = trailer.end;
					}
				}
				if (this.session.pipelined) await this.session.pipelineDrain();
				this.parser.emit('progress', this.offset);
				return this.finish({ status: 'complete' });
			}
			let frame = this.commands.frame(this.offset, signal);
			if (frame instanceof Promise) frame = await frame;
			do {
				while (frame.tick < 0 && frame.command !== 0) {
					const decoded = this.commands.decode(this.session, frame, signal);
					if (decoded) await decoded;
					this.offset = frame.end;
					frame = this.commands.frame(this.offset, signal);
					if (frame instanceof Promise) frame = await frame;
				}
				if (frame.command === 0) {
					// Deliver everything before the stop, so the reader's tick and state are current.
					if (this.session.pipelined) await this.session.pipelineDrain();
					if (this.parser.hasEnded) return this.finish({ status: 'cancelled' });
					if (frame.tick !== this.parser.currentTick) {
						this.session.startTick(frame.tick);
						this.session.endTick();
					}
					if (this.parser.hasEnded) return this.finish({ status: 'cancelled' });
					this.offset = frame.end;
					this.readingTrailer = true;
					return;
				}
				const tick = frame.tick;
				this.session.startTick(tick);
				do {
					this.note(frame);
					const decoded = this.commands.decode(this.session, frame, signal);
					if (decoded) await decoded;
					this.offset = frame.end;
					if (this.parser.hasEnded) return this.finish({ status: 'cancelled' });
					frame = this.commands.frame(this.offset, signal);
					if (frame instanceof Promise) frame = await frame;
				} while (frame.tick === tick && frame.command !== 0);
				this.session.endTick();
				if (this.session.pipelined && this.session.pipelineStep()) await this.session.pipelineWait();
				if (this.parser.hasEnded || signal.aborted) return this.finish({ status: 'cancelled' });
				this.lastTick = Math.max(this.lastTick, tick);
			} while (!shouldPause() && performance.now() - started < 16);
		} catch (error) {
			if (signal.aborted) return this.finish({ status: 'cancelled' });
			if (error instanceof TruncatedDemo) {
				if (this.session.pipelined && !this.parser.hasEnded) await this.session.pipelineDrain();
				return this.finish({ status: 'incomplete' });
			}
			this.session.closePipeline();
			this.parser._fail(error);
			throw error;
		}
	}
	private finish(result: ParseOutcome) {
		this.session.closePipeline();
		this.parser._end(result);
	}
	dispose() {
		this.abort.abort();
		this.parser._offInternal('cancel', this.onCancel);
		this.commands.dispose();
		this.seed = undefined;
		this.bad.clear();
	}
	seekTo(tick: number, options: SeekOptions = {}): Promise<SeekOutcome> {
		if (!Number.isSafeInteger(tick) || tick < 0)
			return Promise.reject(new RangeError('Expected a nonnegative integer tick'));
		if (this.isSeeking) return Promise.reject(new Error('A seek is already active'));
		return this.performSeek(tick, options);
	}
	private async performSeek(target: number, options: SeekOptions): Promise<SeekOutcome> {
		if (options.signal?.aborted) return { status: 'cancelled' };
		options = {
			signal: options.signal ? AbortSignal.any([options.signal, this.abort.signal]) : this.abort.signal
		};
		this.isSeeking = true;
		this.commands.stopReadAhead();
		this.commands.readAhead = 16 * 1024;
		this.parser._silent = true;
		this.ready = false;
		try {
			if (!this.headerValidated) {
				const magic = await this.commands.bytes(0, 16, options.signal);
				if (new TextDecoder().decode(magic.subarray(0, 8)) !== 'PBDEMS2\0')
					throw new Error('Seeking requires a raw PBDEMS2 .dem');
				this.headerValidated = true;
			}
			if (!this.importedIndex) await this.discover(target, options.signal);
			options.signal?.throwIfAborted();
			if (this.scannedToEnd && target > this.lastTick) return { status: 'incomplete' };
			const candidates = this.locations.filter(c => c.tick < target && !this.bad.has(c.offset)).reverse();
			for (const candidate of [...candidates, undefined]) {
				const checkpoint = candidate ? await this.metadataAt(candidate, options.signal) : undefined;
				options.signal?.throwIfAborted();
				if (candidate && !checkpoint) continue;
				this.parser._resetForSeek();
				this.session = this.makeSession(this.parser, this.options.storage, checkpoint);
				this.offset = checkpoint?.offset ?? 16;
				try {
					let activeTick = checkpoint?.previousTick ?? -1;
					let frame = this.commands.frame(this.offset, options.signal);
					if (frame instanceof Promise) frame = await frame;
					while (frame.tick < target && frame.command !== 0) {
						const yielding = this.cooperate(options.signal);
						if (yielding) await yielding;
						this.note(frame);
						if (frame.tick !== activeTick) {
							this.session.endTick();
							this.session.startTick(frame.tick);
							activeTick = frame.tick;
						}
						const decoded = this.commands.decode(this.session, frame, options.signal);
						if (decoded) await decoded;
						this.offset = frame.end;
						frame = this.commands.frame(this.offset, options.signal);
						if (frame instanceof Promise) frame = await frame;
					}
					this.session.endTick();
					if (frame.command === 0) return { status: 'incomplete' };
					this.parser._reportSeekProgress(this.bytesRead);
					options.signal?.throwIfAborted();
					this.ready = true;
					this.readingTrailer = false;
					return { status: 'complete', tick: frame.tick };
				} catch (error) {
					if (candidate && error instanceof UnusableCheckpointError) {
						this.bad.add(candidate.offset);
						continue;
					}
					throw error;
				}
			}
			throw new Error('No usable reconstruction path');
		} catch (error) {
			if (options.signal?.aborted) return { status: 'cancelled' };
			if (error instanceof TruncatedDemo) return { status: 'incomplete' };
			throw error;
		} finally {
			this.commands.readAhead = READ_AHEAD_BYTES;
			this.parser._silent = false;
			this.isSeeking = false;
		}
	}
	/** Header-only scan: FullPacket bodies are decoded later for accumulated metadata. */
	private async discover(target: number, signal?: AbortSignal) {
		while (!this.scannedToEnd) {
			const yielding = this.cooperate(signal);
			if (yielding) await yielding;
			let frame = this.commands.frame(this.scanOffset, signal);
			if (frame instanceof Promise) frame = await frame;
			if (frame.command === 0) {
				this.scannedToEnd = true;
				break;
			}
			this.note(frame);
			this.lastTick = Math.max(this.lastTick, frame.tick);
			if (frame.tick >= target) break;
			this.scanOffset = frame.end;
		}
	}
	/** Hydrate once, then revisit only FullPackets (whose tables can be incremental). */
	private async metadataAt(location: Location, signal?: AbortSignal): Promise<DecoderCheckpoint | undefined> {
		const reader = this.createReader();
		reader._silent = true;
		reader.gameEvents.entityMode = Storage.NONE;
		const session = this.makeSession(reader, Storage.NONE, this.seed);
		let offset = this.seed?.offset ?? 16;
		try {
			while (offset <= location.offset) {
				const yielding = this.cooperate(signal);
				if (yielding) await yielding;
				let frame = this.commands.frame(offset, signal);
				if (frame instanceof Promise) frame = await frame;
				if (frame.command === 13 && !this.seed) {
					this.seed = session.captureCheckpoint(frame.offset);
					this.seedBytes = estimateCheckpointBytes(this.seed);
					if (this.memoryBytes > (this.options.maxSeekBytes ?? 32 * 1024 * 1024)) {
						this.seed = undefined;
						this.seedBytes = 0;
						throw new Error('Hydration metadata exceeds maxSeekBytes');
					}
				}
				if (offset === location.offset) return session.captureCheckpoint(frame.offset);
				if ((!this.seed && [1, 4, 5, 7, 8].includes(frame.command)) || frame.command === 13) {
					const decoded = this.commands.decode(session, frame, signal);
					if (decoded) await decoded;
				}
				offset = this.seed
					? (this.locations.find(c => c.offset > frame.offset)?.offset ?? location.offset + 1)
					: frame.end;
			}
			return undefined;
		} finally {
			reader._snappy.release?.();
		}
	}
}
