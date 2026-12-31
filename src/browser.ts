import { BaseDemoReader, type ReaderOptions } from './parser/base.js';
import type { EntityModeValue, NoneMode } from './parser/entities/entityMode.js';
import type { ModeReader } from './parser/readerTypes.js';
import { SnappyDecoder } from './compression/wasm.js';
import { parseHeaderAsync, parseServerInfoAsync, parseFileInfoAsync, type MetadataInput } from './parser/metadata.js';

/** Browser entry: shared parsing with standalone WASM Snappy and Web Streams. */
class BrowserDemoReader extends BaseDemoReader {
	constructor(options?: ReaderOptions) {
		super(new SnappyDecoder(), options);
	}

	static async parseHeaderAsync(source: MetadataInput) {
		return parseHeaderAsync(source, new SnappyDecoder());
	}
	static async parseServerInfoAsync(source: MetadataInput) {
		return parseServerInfoAsync(source, new SnappyDecoder());
	}
	static async parseFileInfoAsync(source: MetadataInput) {
		return parseFileInfoAsync(source, new SnappyDecoder());
	}
}
// Errors and logs name the public export.
Object.defineProperty(BrowserDemoReader, 'name', { value: 'DemoReader' });

/** The browser `DemoReader` constructor: its instance type follows the `entities` option. */
export interface DemoReaderConstructor extends Omit<typeof BrowserDemoReader, 'prototype'> {
	new <const M extends EntityModeValue = NoneMode, const P extends string = string>(
		options?: ReaderOptions<M, P>
	): DemoReader<M, P>;
	readonly prototype: DemoReader<any>;
}
/** A demo reader under entity mode M; see the server export's `DemoReader` type. */
export type DemoReader<M extends EntityModeValue = EntityModeValue, P extends string = string> = ModeReader<
	InstanceType<typeof BrowserDemoReader>,
	M,
	P
>;
export const DemoReader = BrowserDemoReader as unknown as DemoReaderConstructor;

export { SnappyDecoder, snappyUncompressedLength } from './compression/wasm.js';
export * from './shared.js';
