import type { CSGOUserCmdPB } from '../../ts-proto/cs_usercmd.js';
import {
	decodeCSGOUserCmdPB,
	decodeCSGOInputHistoryEntryPB,
	decodeCSubtickMoveStep,
	noListUpdates
} from '../descriptors/generated/userCmdDeltaDecoders.js';
import { DeltaReader, DeltaFormatError, decodeReplacementList } from './userCmdDeltaReader.js';

/**
 * Apply Valve's wire-7 resets and replacement lists without normalizing to a
 * second protobuf message. Generated readers copy only changed message branches.
 * Singular message occurrences replace earlier delta occurrences, whereas list
 * operations accumulate independently. The caller's baseline is never mutated.
 */
export const applyUserCmdDelta = (baseline: CSGOUserCmdPB, deltaData: Uint8Array): CSGOUserCmdPB | null => {
	try {
		const lists = noListUpdates();
		const reader = new DeltaReader(deltaData);
		const result = decodeCSGOUserCmdPB(
			reader,
			deltaData.length,
			baseline,
			lists,
			false
		) as unknown as CSGOUserCmdPB;
		if (lists.list_2)
			result.input_history = decodeReplacementList(
				reader,
				lists.list_2,
				decodeCSGOInputHistoryEntryPB,
				baseline.input_history ?? []
			);
		if (lists.list_1_18) {
			result.base!.subtick_moves = decodeReplacementList(
				reader,
				lists.list_1_18,
				decodeCSubtickMoveStep,
				baseline.base?.subtick_moves ?? []
			);
		}
		return result;
	} catch (error) {
		if (error instanceof DeltaFormatError || error instanceof RangeError) return null;
		throw error;
	}
};
