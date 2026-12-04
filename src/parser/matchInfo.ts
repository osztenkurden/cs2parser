import { CDataGCCStrike15_v2_MatchInfo } from '../ts-proto/cstrike15_gcmessages.js';

/**
 * A decoded `.dem.info` file: the Game Coordinator's `CDataGCCStrike15_v2_MatchInfo` with its protobuf
 * field names. 64-bit integers (match, reservation and server IDs, decryption keys) are decimal
 * strings; absent fields are `undefined`.
 */
export type MatchInfo = CDataGCCStrike15_v2_MatchInfo;

/** Decodes the bytes of a `.dem.info` file. Throws on malformed protobuf data. */
export function decodeMatchInfo(info: Uint8Array): MatchInfo {
	if (!(info instanceof Uint8Array)) throw new TypeError('Match info must be the bytes of a .dem.info file');
	return CDataGCCStrike15_v2_MatchInfo.decode(info);
}
