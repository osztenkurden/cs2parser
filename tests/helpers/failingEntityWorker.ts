/**
 * Stand-in entity pipeline worker for tests: reports a decode failure at the first packet job,
 * the way the real worker reports one (records of the jobs before it, then the error).
 */
import type { WorkerBatch } from '../../src/parser/entities/entityWorker.js';

const scope = globalThis as unknown as {
	onmessage: ((event: MessageEvent<WorkerBatch>) => void) | null;
	postMessage(message: unknown, transfer: Transferable[]): void;
};

scope.onmessage = ({ data: { packets: messages, bytes } }) => {
	const failing = messages.length > 0;
	const records = {
		ints: new Int32Array(0),
		floats: new Float64Array(0),
		bytes: new Uint8Array(0),
		log: new Uint32Array(0),
		jobEnds: [],
		...(failing ? { error: { job: 0, value: new Error('simulated entity decode failure') } } : {})
	};
	const packets = bytes.buffer as ArrayBuffer;
	scope.postMessage({ records, packets }, [packets]);
};
