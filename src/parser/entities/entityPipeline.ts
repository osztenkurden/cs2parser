/**
 * Opt-in two-stage pipeline: a Web Worker decodes entity data while the main thread keeps reading,
 * decompressing and decoding everything else, then applies the worker's records and delivers events.
 *
 * Ordering matches a sequential parse. Each flush of the session's event queue becomes a segment;
 * a segment is delivered only after the entity records of every packet before its end are applied,
 * and its entity events replace the placeholders queued where those packets were parsed.
 */
import type { CDemoClassInfo } from '../../ts-proto/demo.js';
import { applyEntityRecords, type RecordTarget } from './entityParser.js';
import type { EntityRecords } from './entityRecords.js';
import type { WorkerBatch, WorkerOp, WorkerResult } from './entityWorker.js';

type QueueItem = [name: string, data: unknown];

/** Queue placeholder for the entity events of one packet job; its data is the job id. */
export const ENTITY_JOB = '\u0000entityJob';

/** Packets per worker message: messages cost far more than one ~13 µs tick of entity data. */
const BATCH_JOBS = 256;
const BATCH_BYTES = 2 * 1024 * 1024;
/** Batches the worker may hold before the main thread waits for results. */
const MAX_IN_FLIGHT = 4;

export type PipelineOption = boolean | { workerUrl?: string | URL };

const defaultWorkerUrl = () =>
	// Source runs from .ts files (Bun, tests); the published build ships dist/entityWorker.mjs next
	// to the chunk that contains this module.
	new URL(import.meta.url.endsWith('.ts') ? './entityWorker.ts' : './entityWorker.mjs', import.meta.url);

export class EntityPipeline {
	private readonly worker: Worker;
	private ops: WorkerOp[] = [];
	private bytes = new Uint8Array(BATCH_BYTES);
	private byteLength = 0;
	private batchJobs = 0;
	private nextJob = 0;
	private batchFirstJob = 0;
	private completedJobs = 0;
	private appliedJobs = 0;
	private readonly sentFirstJobs: number[] = [];
	private readonly batches: { firstJob: number; records: EntityRecords }[] = [];
	private readonly segments: { events: QueueItem[]; endJob: number }[] = [];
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
			if (records.jobEnds.length > 0 || records.error) this.batches.push({ firstJob, records });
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
		this.ops.push({ type: 'classInfo', sendTables, classInfo, onlyGameRules, storedClasses });
	}

	/** The instance baselines as they stand now apply to the packets that follow. */
	setBaselines(baselines: Uint8Array[]) {
		this.ops.push({ type: 'baselines', baselines: baselines.slice() });
	}

	/** Copy one PacketEntities message into the current batch; returns its job id. */
	addPacket(message: Uint8Array): number {
		const size = message.length;
		if (this.byteLength + size > this.bytes.length) {
			const bytes = new Uint8Array(Math.max(this.bytes.length * 2, this.byteLength + size));
			bytes.set(this.bytes.subarray(0, this.byteLength));
			this.bytes = bytes;
		}
		const start = this.byteLength;
		this.bytes.set(message, start);
		this.byteLength += size;
		this.ops.push({ type: 'packet', start, end: this.byteLength });
		this.batchJobs++;
		const job = this.nextJob++;
		if (this.batchJobs >= BATCH_JOBS || this.byteLength >= BATCH_BYTES) this.send();
		return job;
	}

	/** Take over a flushed event queue; delivered once the packets before it are applied. */
	segment(queue: QueueItem[]) {
		if (queue.length === 0) return;
		this.segments.push({ events: queue.slice(), endJob: this.nextJob });
		queue.length = 0;
		// With nothing pending this delivers at once, exactly like a sequential flush.
		this.pump();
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
		while (this.segments.length > 0) {
			if (this.sentFirstJobs.length === 0) this.send();
			await this.next();
			this.pump();
		}
	}

	close() {
		if (this.closed) return;
		this.closed = true;
		this.worker.terminate();
		this.wake?.();
	}

	private send() {
		if (this.ops.length === 0) return;
		const spare = this.spareRecords.pop();
		const batch: WorkerBatch = { ops: this.ops, bytes: this.bytes.subarray(0, this.byteLength), spare };
		const transfer: Transferable[] = [this.bytes.buffer];
		if (spare) transfer.push(spare.ints.buffer, spare.floats.buffer, spare.bytes.buffer, spare.numbers.buffer);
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
		while (this.segments.length > 0) {
			const segment = this.segments[0]!;
			while (this.appliedJobs < segment.endJob) {
				if (this.appliedJobs >= this.completedJobs) return;
				this.applyJob(this.appliedJobs++);
			}
			this.segments.shift();
			const events: QueueItem[] = [];
			for (const item of segment.events) {
				if (item[0] !== ENTITY_JOB) events.push(item);
				else {
					const job = item[1] as number;
					const produced = this.jobEvents.get(job);
					if (produced) {
						for (const event of produced) events.push(event);
						this.jobEvents.delete(job);
					}
				}
			}
			this.emit(events);
		}
	}

	private applyJob(job: number) {
		const batch = this.batches[0]!;
		const index = job - batch.firstJob;
		const { records } = batch;
		if (records.error && index === records.error.job) throw records.error.value;
		const start = index === 0 ? 0 : records.jobEnds[index - 1]!;
		const events: QueueItem[] = [];
		applyEntityRecords(records, start, records.jobEnds[index]!, this.target, events);
		if (events.length > 0) this.jobEvents.set(job, events);
		if (index === records.jobEnds.length - 1) {
			this.batches.shift();
			if (!records.error) this.spareRecords.push(records);
		}
	}
}
