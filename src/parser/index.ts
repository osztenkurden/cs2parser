import { openAsBlob } from 'node:fs';
import fs, { stat, type FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { assertNoCallOptions, BaseDemoReader, type DemoInput, type ReaderOptions } from './base.js';
import type { EntityModeValue, NoneMode } from './entities/entityMode.js';
import type { ParseOutcome } from './entities/types.js';
import type { ModeReader } from './readerTypes.js';
import { SnappyDecoder } from '../compression/wasm.js';
import { parseHeaderAsync, parseServerInfoAsync, parseFileInfoAsync, type MetadataInput } from './metadata.js';
import { parseMetadataSync } from './metadataSync.js';
import { fileHandleDemoSource } from '../replay/node.js';

const metadataSource = async (source: string | MetadataInput) => {
	if (typeof source !== 'string') return source;
	// Bun's lazy file Blob reports size 0 for a missing path. Preserve I/O errors.
	await stat(source);
	return openAsBlob(source);
};

/** Server entry: shared parsing with WASM Snappy and Node file/stream inputs. */
class NodeDemoReader extends BaseDemoReader {
	constructor(options?: ReaderOptions) {
		super(new SnappyDecoder(), options);
	}

	static async parseHeaderAsync(source: string | MetadataInput) {
		return parseHeaderAsync(await metadataSource(source), new SnappyDecoder());
	}

	static async parseServerInfoAsync(source: string | MetadataInput) {
		return parseServerInfoAsync(await metadataSource(source), new SnappyDecoder());
	}

	static async parseFileInfoAsync(source: string | MetadataInput) {
		return parseFileInfoAsync(await metadataSource(source), new SnappyDecoder());
	}

	/** Synchronously read the header from a file path or bytes. Blocks the calling thread. */
	static parseHeader(source: string | Uint8Array) {
		return parseMetadataSync(source, 'header');
	}

	/** Synchronously scan signon metadata from a file path or bytes. Blocks the calling thread. */
	static parseServerInfo(source: string | Uint8Array) {
		return parseMetadataSync(source, 'serverInfo');
	}

	/** Synchronously read the file-info trailer from a file path or bytes. Blocks the calling thread. */
	static parseFileInfo(source: string | Uint8Array) {
		return parseMetadataSync(source, 'fileInfo');
	}

	/** Parse a demo file path, bytes, Blob, byte source or stream. Options belong to the constructor. */
	override async parseDemo(source: string | DemoInput | Readable): Promise<ParseOutcome> {
		assertNoCallOptions(arguments);
		this.assertCanParse();
		if (typeof source === 'string') {
			let file: FileHandle | undefined;
			try {
				return await this.parseSeekable(async () => {
					// Reject special files before open, which could otherwise block on a FIFO.
					if (!(await stat(source)).isFile()) throw new Error('Expected a regular demo file');
					file = await fs.open(source, 'r');
					return fileHandleDemoSource(file);
				});
			} finally {
				try {
					// FileHandle.close waits for outstanding reads, including unused read-ahead.
					await file?.close();
				} catch (error) {
					this._throwFailure();
					throw error;
				}
			}
		}
		if (source instanceof Readable) {
			const stream = source;
			return this.parseSource(() => {
				const iterator = stream[Symbol.asyncIterator]();
				return {
					read: () => iterator.next(),
					async cancel(reason?: unknown) {
						// Destroy first: iterator.return() alone can wait forever on a pending read.
						// An error also wakes iterators whose stream disables the close event.
						stream.destroy(reason instanceof Error ? reason : undefined);
						await iterator.return?.();
					}
				};
			});
		}
		return super.parseDemo(source);
	}
}
// Errors and logs name the public export.
Object.defineProperty(NodeDemoReader, 'name', { value: 'DemoReader' });

/** The server `DemoReader` constructor: its instance type follows the `entities` option. */
export interface DemoReaderConstructor extends Omit<typeof NodeDemoReader, 'prototype'> {
	new <const M extends EntityModeValue = NoneMode, const P extends string = string>(
		options?: ReaderOptions<M, P>
	): DemoReader<M, P>;
	readonly prototype: DemoReader<any>;
}
/**
 * A demo reader under entity mode M. Members the mode does not fill (players, entities, game
 * rules) are hidden from the type. `DemoReader` without a mode, or `DemoReader<any>`, accepts any
 * reader and exposes only the mode-independent members.
 */
export type DemoReader<M extends EntityModeValue = EntityModeValue, P extends string = string> = ModeReader<
	InstanceType<typeof NodeDemoReader>,
	M,
	P
>;
export const DemoReader = NodeDemoReader as unknown as DemoReaderConstructor;
