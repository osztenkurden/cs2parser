import {
	DemoReader,
	EntityMode,
	type DemoInput,
	type EntityModeValue,
	type GameplayMode,
	type ReaderOptions
} from '../../src/index.js';

/** Test helper: start a continuous parse and pause before its first tick. Stores gameplay entities by default. */
export async function pausedParser<const M extends EntityModeValue = GameplayMode>(
	source: string | DemoInput,
	options: ReaderOptions<M> = {}
) {
	const reader = new DemoReader<M>({ ...options, entities: (options.entities ?? EntityMode.GAMEPLAY) as M });
	const parsing = reader.parseDemo(source);
	// Tests sometimes deliberately reject parsing; attach immediately, assert via parsing later.
	void parsing.catch(() => {});
	await reader.pause();
	return { reader, parsing };
}

/** Tests can delimit one tick using only the public pause/resume events. */
export async function oneTick(reader: DemoReader) {
	const paused = new Promise<void>(resolve => reader.once('paused', resolve));
	reader.once('tickend', () => {
		void reader.pause();
	});
	reader.resume();
	await paused;
	return reader.currentTick;
}
