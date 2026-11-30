/**
 * Pipeline worker (Web Worker API): decodes PacketEntities messages into entity records while the
 * main thread parses ahead. Started by EntityPipeline; not part of the public API.
 */
import type { CDemoClassInfo } from '../../ts-proto/demo.js';
import { CSVCMsg_PacketEntities } from '../../ts-proto/netmessages.js';
import { parseClassInfo } from './classInfo.js';
import { EntityParser } from './entityParser.js';
import { RecordWriter, type EntityRecords } from './entityRecords.js';

export type WorkerOp =
	| {
			type: 'classInfo';
			sendTables: Uint8Array;
			classInfo: CDemoClassInfo;
			onlyGameRules: boolean;
			/** Classes that store properties, resolved on the main thread (filters may be functions). */
			storedClasses: string[];
	  }
	| { type: 'baselines'; baselines: Uint8Array[] }
	| { type: 'packet'; start: number; end: number };

export type WorkerBatch = {
	ops: WorkerOp[];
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

scope.onmessage = ({ data: { ops, bytes, spare } }) => {
	if (spare) writer.recycle(spare);
	let error: EntityRecords['error'];
	let job = 0;
	if (!failed) {
		for (const op of ops) {
			try {
				if (op.type === 'packet') {
					if (!parser) throw new Error('Entity data before class info');
					parser.parseEntityPacket(
						CSVCMsg_PacketEntities.decode(bytes.subarray(op.start, op.end)),
						baselines
					);
					writer.endJob();
					job++;
				} else if (op.type === 'baselines') {
					baselines = op.baselines;
				} else {
					const classInfo = parseClassInfo({ data: op.sendTables }, op.classInfo);
					parser = new EntityParser(classInfo, () => {});
					parser.onlyGameRules = op.onlyGameRules;
					parser.classFilter = op.storedClasses;
					// An empty target keeps the WASM fast path on; records replace the direct writes.
					parser.directEntities = [];
					parser.directPropInfoById = classInfo.propInfoById;
					parser.records = writer;
				}
			} catch (value) {
				// Later packets depend on this one's state: stop, and let the main thread throw it.
				failed = true;
				error = { job, value };
				break;
			}
		}
	}
	const records = writer.take(error);
	const packets = bytes.buffer as ArrayBuffer;
	scope.postMessage({ records, packets }, [
		records.ints.buffer,
		records.floats.buffer,
		records.bytes.buffer,
		records.numbers.buffer,
		packets
	]);
};
