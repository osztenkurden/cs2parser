import { describe, expect, test } from 'bun:test';
import { BinaryWriter } from '@bufbuild/protobuf/wire';
import { decodeEncryptionKey, decodeMatchInfo, extractPublicEncryptionKey } from '../../src/index.js';
import { decodeMatchInfo as decodeBrowserMatchInfo } from '../../src/browser.js';

// A .dem.info shaped like the Watch UI's: CDataGCCStrike15_v2_MatchInfo with its watch info and round stats
const watch = new BinaryWriter()
	.uint32(8)
	.uint32(179) // server_ip: the replay server number
	.uint32(16)
	.uint32(1234) // tv_port
	.uint32(56)
	.uint64('81985529216486895') // cl_decryptdata_key_pub
	.uint32(82)
	.string('de_mirage') // game_map
	.uint32(104)
	.uint64('3790545512079540412') // reservation_id
	.finish();
const round = new BinaryWriter()
	.uint32(8)
	.uint64('3790545512079540412') // reservationid
	.uint32(26)
	.string('de_mirage') // map
	.uint32(98)
	.fork()
	.int32(13)
	.int32(11)
	.join() // team_scores, packed
	.finish();
const info = new BinaryWriter()
	.uint32(8)
	.uint64('3790541543414907067') // matchid
	.uint32(16)
	.uint32(1764800000) // matchtime
	.uint32(26)
	.bytes(watch)
	.uint32(42)
	.bytes(round)
	.finish();

describe('decodeMatchInfo', () => {
	test('decodes a .dem.info with protobuf field names and uint64 values as decimal strings', () => {
		const match = decodeMatchInfo(info);
		expect(match).toMatchObject({
			matchid: '3790541543414907067',
			matchtime: 1764800000,
			watchablematchinfo: {
				server_ip: 179,
				tv_port: 1234,
				cl_decryptdata_key_pub: '81985529216486895',
				game_map: 'de_mirage',
				reservation_id: '3790545512079540412'
			},
			roundstatsall: [{ reservationid: '3790545512079540412', map: 'de_mirage', team_scores: [13, 11] }]
		});
		expect(match.roundstats_legacy).toBeUndefined();
		expect(match.watchablematchinfo?.match_id).toBeUndefined();
		expect(extractPublicEncryptionKey(info)).toEqual(
			decodeEncryptionKey(match.watchablematchinfo!.cl_decryptdata_key_pub!)
		);
	});

	test('accepts a Buffer, decodes empty input to an empty message, and rejects bad input', () => {
		expect(decodeMatchInfo(Buffer.from(info))).toEqual(decodeMatchInfo(info));
		expect(decodeMatchInfo(new Uint8Array())).toMatchObject({ matchid: undefined, roundstatsall: [] });
		expect(() => decodeMatchInfo(Uint8Array.of(26, 99))).toThrow();
		expect(() => decodeMatchInfo('match.dem.info' as never)).toThrow(TypeError);
	});

	test('the browser export decodes the same', () => {
		expect(decodeBrowserMatchInfo(info)).toEqual(decodeMatchInfo(info));
	});
});
