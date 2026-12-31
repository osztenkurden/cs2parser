/**
 * Pipeline worker (Web Worker API): decodes PacketEntities messages into entity records while the
 * main thread parses ahead. Started by EntityPipeline; not part of the public API.
 */
import type { CDemoClassInfo } from '../../ts-proto/demo.js';
import { CSVCMsg_PacketEntities } from '../../ts-proto/netmessages.js';
import { BitBuffer } from '../ubitreader.js';
import { parseClassInfo } from './classInfo.js';
import { EntityParser } from './entityParser.js';
import { createPropertyFilter } from './propertyFilter.js';
import { recordBuffers, RecordWriter, type EntityRecords } from './entityRecords.js';

/** What the worker needs to build the demo's entity parser. */
export type ClassInfoSetup = {
	sendTables: Uint8Array;
	classInfo: CDemoClassInfo;
	onlyGameRules: boolean;
	/** Classes that store properties, resolved on the main thread (filters may be functions). */
	storedClasses: string[];
	/** The reader's `properties` option. */
	properties: readonly string[] | undefined;
};

/** Changes of the decoding state, each applied before the packet message `job` of its batch. */
export type WorkerOp =
	({ type: 'classInfo'; job: number } & ClassInfoSetup) | { type: 'baselines'; job: number; baselines: Uint8Array[] };

export type WorkerBatch = {
	ops: WorkerOp[];
	/** First bit and byte length of each packet message in `bytes`. */
	packets: Uint32Array;
	bytes: Uint8Array;
	/** Buffers of a batch the main thread finished applying, for reuse. */
	spare?: EntityRecords;
};
/** A batch result, with the batch's packet buffer handed back for reuse. */
export type WorkerResult = { records: EntityRecords; packets: ArrayBuffer };

type WorkerScope = {
	onmessage: ((event: MessageEvent<WorkerBatch>) => void) | null;
	postMessage(message: WorkerResult, transfer: Transferable[]): void;
};

const scope = globalThis as unknown as WorkerScope;
const writer = new RecordWriter();
let parser: EntityParser | null = null;
let baselines: Uint8Array[] = [];
let failed = false;

const applyOp = (op: WorkerOp) => {
	if (op.type === 'baselines') {
		baselines = op.baselines;
		return;
	}
	const classInfo = parseClassInfo({ data: op.sendTables }, op.classInfo);
	parser = new EntityParser(classInfo, () => {});
	parser.onlyGameRules = op.onlyGameRules;
	parser.classFilter = op.storedClasses;
	parser.propertyFilter = createPropertyFilter(op.properties);
	// An empty target keeps the WASM fast path on; records replace the direct writes.
	parser.directEntities = [];
	parser.directPropInfoById = classInfo.propInfoById;
	parser.records = writer;
};

const decodePacket = (bytes: Uint8Array, bit: number, size: number) => {
	if (!parser) throw new Error('Entity data before class info');
	if (parser.parseEntityMessage(bytes, bit, size, baselines)) return;
	const message = new Uint8Array(size);
	new BitBuffer(bytes).seek(bit).readBytes(message);
	parser.parseEntityPacket(CSVCMsg_PacketEntities.decode(message), baselines);
};

scope.onmessage = ({ data: { ops, packets: messages, bytes, spare } }) => {
	if (spare) writer.recycle(spare);
	let error: EntityRecords['error'];
	const jobs = messages.length / 2;
	let op = 0;
	for (let job = 0; job <= jobs && !failed; job++) {
		try {
			while (op < ops.length && ops[op]!.job === job) applyOp(ops[op++]!);
			if (job === jobs) break;
			decodePacket(bytes, messages[job * 2]!, messages[job * 2 + 1]!);
			writer.endJob();
		} catch (value) {
			// Later packets depend on this one's state: stop, and let the main thread throw it.
			failed = true;
			error = { job, value };
		}
	}
	const records = writer.take(error);
	const packets = bytes.buffer as ArrayBuffer;
	scope.postMessage({ records, packets }, [...recordBuffers(records), packets]);
};
