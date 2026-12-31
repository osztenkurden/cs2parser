export { EntityMode } from './parser/entities/entityMode.js';
export type {
	EntityModeValue,
	NoneMode,
	GameRulesMode,
	GameplayMode,
	AllMode,
	ClassPredicate,
	StoredClass
} from './parser/entities/entityMode.js';
export type { DemoInput, ReaderOptions } from './parser/base.js';
export type { ParseSettings } from './parser/entities/parseSession.js';
export type { PipelineOption } from './parser/entities/entityPipeline.js';
export type {
	CoreReader,
	ModeReader,
	EntityCapability,
	EntitySlot,
	UnstoredEntity,
	GameEventsFor,
	GameEventsWithoutPlayers,
	HasPlayers,
	HasRules,
	HelperEntities,
	ReaderStoring,
	SelectedEntities,
	SelectedEntity,
	SelectedProperties
} from './parser/readerTypes.js';
export type { MetadataInput } from './parser/metadata.js';
export { decodeEncryptionKey, extractPublicEncryptionKey } from './encryption/replayKeys.js';
export { decodeMatchInfo, type MatchInfo } from './parser/matchInfo.js';
export type { ParseOutcome, BroadcastOutcome, ParseEnd } from './parser/entities/types.js';
export { Player } from './helpers/player.js';
export type {
	InventoryItem,
	InventorySnapshot,
	EquipmentEventData,
	GrenadeEventData,
	InventorySnapshotEvent,
	GrenadeLifecycleEvent
} from './helpers/equipment.js';
export { PlayerPawn, type Vector } from './helpers/playerPawn.js';
export { Team, TeamNumber } from './helpers/team.js';
export { GameRules, WinRoundReason } from './helpers/gameRules.js';
export { EntityHelper } from './helpers/entityHelper.js';
export { entityIdFromHandle } from './helpers/entityHandle.js';
export { SmokeHelper, type SmokeDensityVoxel } from './helpers/smoke.js';
// Low-level voxel decode utilities — most consumers want SmokeHelper instead.
export {
	decodeSmokeVoxelJournal,
	decodeVoxelFrameOccupancy,
	decodeSmokeVoxelFrame,
	getSmokeOccupancyAt,
	getSmokeVoxelStateAt,
	countSmokeDisturbanceFrames,
	voxelToWorld,
	mortonEncode3,
	mortonDecode3,
	VOXEL_GRID_DIM,
	VOXEL_WORLD_SIZE,
	VOXEL_GRID_CENTER,
	VOXEL_AXIS_SIGN,
	type SmokeVoxelFrame,
	type SmokeVoxelInputs,
	type SmokeVoxelState,
	type SmokeVoxel
} from './helpers/smokeVoxel.js';
export { isEntityClass } from './generated/entityTypes.js';
export type {
	BaseEntity,
	TypedEntity,
	AnyEntity,
	EntityTypeMap,
	EntityProperties,
	KnownClassName,
	GameplayClassName
} from './generated/entityTypes.js';
export {
	HttpBroadcastReader,
	createDefaultFetcher,
	BroadcastProtocolError,
	BroadcastFetchError
} from './broadcast/index.js';
export type {
	HttpBroadcastOptions,
	BroadcastStartOutcome,
	FragmentErrorContext,
	BroadcastSyncDto,
	BroadcastFetcher,
	FetchResult
} from './broadcast/index.js';

export { SmokeDensitySimulation, type SmokeDensitySnapshot } from './helpers/smokeDensity.js';

export type { SeekOptions, SeekLimits, SeekOutcome } from './parser/seek.js';
export { blobDemoSource, httpDemoSource } from './replay/source.js';
export type { DemoByteSource } from './replay/source.js';
