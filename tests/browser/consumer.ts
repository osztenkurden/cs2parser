import { DemoReader, EntityMode, SnappyDecoder, type ReaderOptions } from 'cs2parser/browser';
import { captureParity, chunkedDemo, type ParityResult } from '../helpers/parity.js';

async function checkBrowserAPI(file: File, bytes: Uint8Array, stream: ReadableStream<Uint8Array>) {
	const opts = { entities: EntityMode.GAMEPLAY } satisfies ReaderOptions;
	const reader = new DemoReader(opts);
	const parity = captureParity(reader, 'ALL');
	reader.gameEvents.on('player_death', event => {
		event.player?.name;
	});
	reader.on('svc_VoiceData', message => {
		message.audio?.voice_data;
	});
	reader.playerControllers.map(player => player.name);
	await reader.parseDemo(stream);
	const snapshot: ParityResult = await parity.finish();
	snapshot.final.entities.sha256;
	await new DemoReader(opts).parseDemo(chunkedDemo(bytes, 4093));
	await new DemoReader().parseDemo(bytes);
	await new DemoReader().parseDemo(file.stream());
	(await DemoReader.parseHeaderAsync(file))?.map_name;
	(await DemoReader.parseServerInfoAsync(bytes))?.max_clients;
	(await DemoReader.parseFileInfoAsync(file))?.playback_ticks;
	new SnappyDecoder().uncompress(bytes, new Uint8Array(1024));
	// @ts-expect-error A reader without entities has no players in its type.
	new DemoReader().playerControllers;
	// @ts-expect-error Browser parsing cannot open server filesystem paths.
	await new DemoReader().parseDemo('demo.dem');
	// @ts-expect-error Parse options moved to the DemoReader constructor.
	await new DemoReader().parseDemo(bytes, opts);
	// @ts-expect-error The removed stream option is not a reader option.
	new DemoReader({ stream: false });
	// @ts-expect-error Metadata accepts bytes and Blob/File, not filesystem paths.
	await DemoReader.parseHeaderAsync('demo.dem');
	// @ts-expect-error Synchronous metadata is available only from the server export.
	DemoReader.parseHeader(bytes);
	// @ts-expect-error Synchronous metadata is available only from the server export.
	DemoReader.parseServerInfo(bytes);
	// @ts-expect-error Synchronous metadata is available only from the server export.
	DemoReader.parseFileInfo(bytes);
}

void checkBrowserAPI;
