import { BinaryReader } from '@bufbuild/protobuf/wire';

// BinaryReader has no public reset API. These are ordinary runtime properties,
// but buf/view are private and len is readonly in protobuf's declarations.
// Keep the version-dependent reset isolated here; binary-reader tests compare
// reused readers with fresh upstream readers, including bounded slices/errors.
type ReaderState = {
	buf: Uint8Array;
	len: number;
	pos: number;
	view: DataView;
};

export class BinaryReaderEditable extends BinaryReader {
	/** Created by the first fixed-width field: most messages have none, and a DataView costs more than a small message. */
	private lazyView: DataView | undefined;

	setTo(buf: Uint8Array) {
		const state = this as unknown as ReaderState;
		state.buf = buf;
		state.len = buf.length;
		state.pos = 0;
		this.lazyView = undefined;
	}

	static {
		// Protobuf's constructor assigns `view`, so the accessor has to be in place before it runs.
		Object.defineProperty(this.prototype, 'view', {
			get(this: BinaryReaderEditable) {
				const { buf } = this as unknown as ReaderState;
				return (this.lazyView ??= new DataView(buf.buffer, buf.byteOffset, buf.byteLength));
			},
			set() {}
		});
	}
}
