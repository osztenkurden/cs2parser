/**
 * Opt-in two-stage pipeline: a Web Worker decodes entity data while the main thread keeps reading,
 * decompressing and decoding everything else, then applies the worker's records and delivers events.
 *
 * Ordering matches a sequential parse. Each flush of the session's event queue becomes a segment;
 * a segment is delivered only after the entity records of every packet before its end are applied,
 * and its entity events replace the placeholders queued where those packets were parsed.
 */
import type { CDemoClassInfo } from '../../ts-proto/demo.js';
import { applyEntityRecords, type RecordCursor, type RecordTarget } from './entityParser.js';
import { recordBuffers, type EntityRecords } from './entityRecords.js';
import type { WorkerBatch, WorkerOp, WorkerResult } from './entityWorker.js';

type QueueItem = [name: string, data: unknown];

/** Queue placeholder for the entity events of one packet job; its data is the job id. */
export const ENTITY_JOB = '\u0000entityJob';

/** Packets per worker message: messages cost far more than one ~13 µs tick of entity data. */
const BATCH_JOBS = 256;
const BATCH_BYTES = 2 * 1024 * 1024;
/** Batches the worker may hold before the main thread waits for results. */
const MAX_IN_FLIGHT = 8;

export type PipelineOption = boolean | { workerUrl?: string | URL };

const defaultWorkerUrl = () =>
	// Source runs from .ts files (Bun, tests); the published build ships dist/entityWorker.mjs next
	// to the chunk that contains this module.
	new URL(import.meta.url.endsWith('.ts') ? './entityWorker.ts' : './entityWorker.mjs', import.meta.url);

export class EntityPipeline {
	private readonly worker: Worker;
	private ops: WorkerOp[] = [];
	/** First bit and byte length of each packet message in `bytes`. */
	private packets = new Uint32Array(BATCH_JOBS * 2);
	private bytes = new Uint8Array(BATCH_BYTES);
	private byteLength = 0;
	private batchJobs = 0;
	private nextJob = 0;
	private batchFirstJob = 0;
	private completedJobs = 0;
	private appliedJobs = 0;
	private readonly sentFirstJobs: number[] = [];
	private readonly batches: { firstJob: number; records: EntityRecords; cursor: RecordCursor }[] = [];
	/** Undelivered events, and per segment the end of its events and jobs; the heads mark what is next. */
	private readonly events: QueueItem[] = [];
	private eventHead = 0;
	private readonly segmentEnds: number[] = [];
	private readonly segmentJobs: number[] = [];
	private segmentHead = 0;
	/** Reused per segment and per job. */
	private readonly delivery: QueueItem[] = [];
	private produced: QueueItem[] = [];
	private readonly jobEvents = new Map<number, QueueItem[]>();
	/** Applied record buffers and returned packet buffers, reused instead of reallocated. */
	private readonly spareRecords: EntityRecords[] = [];
	private readonly sparePackets: ArrayBuffer[] = [];
	private wake: (() => void) | undefined;
	private workerError: unknown;
	private closed = false;

	constructor(
		option: PipelineOption,
		private readonly emit: (queue: QueueItem[]) => void,
		private readonly target: RecordTarget
	) {
		const url = (typeof option === 'object' && option.workerUrl) || defaultWorkerUrl();
		this.worker = new Worker(url, { type: 'module' });
		this.worker.onmessage = (event: MessageEvent<WorkerResult>) => {
			const { records, packets } = event.data;
			if (packets.byteLength >= BATCH_BYTES) this.sparePackets.push(packets);
			const firstJob = this.sentFirstJobs.shift()!;
			// A batch of only class info / baselines has no jobs to apply.
			if (records.jobEnds.length > 0 || records.error)
				this.batches.push({ firstJob, records, cursor: { int: 0, float: 0, log: 0 } });
			this.completedJobs = firstJob + (records.error ? records.error.job + 1 : records.jobEnds.length);
			this.wake?.();
		};
		this.worker.onerror = (event: ErrorEvent) => {
			event.preventDefault?.();
			this.workerError ??= new Error(`Entity pipeline worker failed: ${event.message}`);
			this.wake?.();
		};
	}

	/** New class info (and so a new decoding state) for the packets that follow. */
	setClassInfo(sendTables: Uint8Array, classInfo: CDemoClassInfo, onlyGameRules: boolean, storedClasses: string[]) {
		this.ops.push({ type: 'classInfo', job: this.batchJobs, sendTables, classInfo, onlyGameRules, storedClasses });
	}

	/** The instance baselines as they stand now apply to the packets that follow. */
	setBaselines(baselines: Uint8Array[]) {
		this.ops.push({ type: 'baselines', job: this.batchJobs, baselines: baselines.slice() });
	}

	/** Copy the PacketEntities message of `size` bytes at a bit of `data` into the batch; returns its job id. */
	addPacket(data: Uint8Array, bit: number, size: number): number {
		const first = bit >>> 3;
		// An unaligned message ends in one more byte.
		const message = data.subarray(first, first + size + 1);
		if (this.byteLength + message.length > this.bytes.length) {
			const bytes = new Uint8Array(Math.max(this.bytes.length * 2, this.byteLength + message.length));
			bytes.set(this.bytes.subarray(0, this.byteLength));
			this.bytes = bytes;
		}
		this.bytes.set(message, this.byteLength);
		this.packets[this.batchJobs * 2] = this.byteLength * 8 + (bit & 7);
		this.packets[this.batchJobs * 2 + 1] = size;
		this.byteLength += message.length;
		this.batchJobs++;
		const job = this.nextJob++;
		if (this.batchJobs >= BATCH_JOBS || this.byteLength >= BATCH_BYTES) this.send();
		return job;
	}

	/** Take over a flushed event queue; delivered once the packets before it are applied. */
	segment(queue: QueueItem[]) {
		if (queue.length === 0) return;
		for (const item of queue) this.events.push(item);
		queue.length = 0;
		// Without a packet in between, the events belong to the segment that is already waiting.
		const last = this.segmentJobs.length - 1;
		if (last >= this.segmentHead && this.segmentJobs[last] === this.nextJob)
			this.segmentEnds[last] = this.events.length;
		else {
			this.segmentEnds.push(this.events.length);
			this.segmentJobs.push(this.nextJob);
		}
		// With nothing pending this delivers at once, exactly like a sequential flush.
		this.pump();
	}

	private get pending(): boolean {
		return this.segmentHead < this.segmentJobs.length;
	}

	/** Whether the parse side should wait for results before reading further. */
	get busy(): boolean {
		return this.sentFirstJobs.length >= MAX_IN_FLIGHT;
	}

	/** Deliver what is ready; wait while too many batches are in flight. */
	async wait(): Promise<void> {
		this.pump();
		while (this.busy) {
			await this.next();
			this.pump();
		}
	}

	/** Send the open batch and deliver everything. */
	async drain(): Promise<void> {
		this.send();
		this.pump();
		while (this.pending) {
			if (this.sentFirstJobs.length === 0) this.send();
			await this.next();
			this.pump();
		}
	}

	close() {
		if (this.closed) return;
		this.closed = true;
		this.worker.terminate();
		this.target.lazy.releaseAll();
		this.wake?.();
	}

	private send() {
		if (this.ops.length === 0 && this.batchJobs === 0) return;
		const spare = this.spareRecords.pop();
		const batch: WorkerBatch = {
			ops: this.ops,
			packets: this.packets.slice(0, this.batchJobs * 2),
			bytes: this.bytes.subarray(0, this.byteLength),
			spare
		};
		const transfer: Transferable[] = [this.bytes.buffer];
		if (spare) transfer.push(...recordBuffers(spare));
		this.worker.postMessage(batch, transfer);
		this.sentFirstJobs.push(this.batchFirstJob);
		this.ops = [];
		const packets = this.sparePackets.pop();
		this.bytes = packets ? new Uint8Array(packets) : new Uint8Array(BATCH_BYTES);
		this.byteLength = 0;
		this.batchJobs = 0;
		this.batchFirstJob = this.nextJob;
	}

	private next(): Promise<void> {
		if (this.workerError !== undefined) throw this.workerError;
		if (this.closed) throw new Error('Entity pipeline closed');
		if (this.sentFirstJobs.length === 0) this.send();
		return new Promise<void>(resolve => {
			this.wake = () => {
				this.wake = undefined;
				resolve();
			};
		});
	}

	/** Deliver ready segments in order. Throws a worker decode error at the packet that raised it. */
	pump() {
		if (this.workerError !== undefined) throw this.workerError;
		while (this.pending) {
			const endJob = this.segmentJobs[this.segmentHead]!;
			while (this.appliedJobs < endJob) {
				if (this.appliedJobs >= this.completedJobs) return;
				this.applyJob(this.appliedJobs++);
			}
			this.deliver(this.segmentEnds[this.segmentHead++]!);
		}
	}

	/** Emit the next segment, with the entity events of its packets in place. */
	private deliver(end: number) {
		const delivery = this.delivery;
		for (let i = this.eventHead; i < end; i++) {
			const item = this.events[i]!;
			if (item[0] !== ENTITY_JOB) delivery.push(item);
			else if (this.jobEvents.size > 0) {
				const job = item[1] as number;
				const produced = this.jobEvents.get(job);
				if (!produced) continue;
				for (const event of produced) delivery.push(event);
				this.jobEvents.delete(job);
			}
		}
		this.eventHead = end;
		// Drop what was delivered now and then: often enough to stay small, rarely enough to be free.
		if (!this.pending) {
			this.events.length = this.segmentEnds.length = this.segmentJobs.length = 0;
			this.eventHead = this.segmentHead = 0;
		} else if (this.segmentHead >= 4096) {
			this.events.splice(0, this.eventHead);
			this.segmentJobs.splice(0, this.segmentHead);
			this.segmentEnds.splice(0, this.segmentHead);
			for (let i = 0; i < this.segmentEnds.length; i++) this.segmentEnds[i]! -= this.eventHead;
			this.eventHead = this.segmentHead = 0;
		}
		// Empties the queue, also when a listener throws.
		if (delivery.length > 0) this.emit(delivery);
	}

	private applyJob(job: number) {
		const batch = this.batches[0]!;
		const index = job - batch.firstJob;
		const { records } = batch;
		if (records.error && index === records.error.job) throw records.error.value;
		applyEntityRecords(records, batch.cursor, records.jobEnds[index]!, this.target, this.produced);
		if (this.produced.length > 0) {
			this.jobEvents.set(job, this.produced);
			this.produced = [];
		}
		if (index === records.jobEnds.length - 1) {
			this.batches.shift();
			if (!records.error) this.spareRecords.push(records);
		}
	}
}
