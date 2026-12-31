import { yieldToEventLoop } from './yield.js';
import { TypedEventEmitter, type EmitterMetaEvents } from './descriptors/typedEmitter.js';
import type { SnappyDecoder } from '../compression/types.js';
import type { CDemoFileHeader } from '../ts-proto/demo.js';
import { GameEvents } from './descriptors/gameEventEmitter.js';
import { CMsgPlayerInfo } from '../ts-proto/networkbasetypes.js';
import { type EmitQueue, type OutputEvents, type ParseOutcome, type BroadcastOutcome } from './entities/types.js';
import { EntityMode, resolveEntityMode, Storage, type EntityModeValue } from './entities/entityMode.js';
import type { PipelineOption } from './entities/entityPipeline.js';
import { asError } from './errors.js';
import type { Decoder, PropInfo } from './entities/constructorFields.js';
import { ParseSession, type ParseSessionOptions, type ParseSettings } from './entities/parseSession.js';
import { applyPropUpdate } from './entities/entityParser.js';
import { Player } from '../helpers/player.js';
import { EquipmentTracker } from '../helpers/equipment.js';
import { Team } from '../helpers/team.js';
import { GameRules } from '../helpers/gameRules.js';
import type { AnyEntity, EntityProperties, KnownClassName, ICCSPlayerController } from '../generated/entityTypes.js';
import { isEntityClass } from '../generated/entityTypes.js';
import { PlayerPawn } from '../helpers/playerPawn.js';
import { SmokeHelper } from '../helpers/smoke.js';
import {
	messageRegistry,
	onDemandMessageNames,
	CORE_HANDLED_IDS,
	type OnDemandMessageName
} from './descriptors/index.js';
import { HttpBroadcastReader, type HttpBroadcastOptions } from '../broadcast/httpReader.js';
import { SeekSession, validateSeekLimits, type SeekOptions, type SeekLimits, type SeekOutcome } from './seek.js';
import { blobDemoSource, type DemoByteSource } from '../replay/source.js';

/** Lower 32 bits of a SteamID64 — i.e. the trailing number in SteamID3 form. */
const steamIdToAccountId = (steamId: bigint | number): number => {
	const big = typeof steamId === 'bigint' ? steamId : BigInt(steamId);
	return Number(big & 0xffffffffn);
};

/**
 * The highest entity id of a player controller: Source 2 reserves ids 1-64 for them, one per
 * player slot (see `getPlayerBySlot`).
 */
const MAX_CONTROLLER_ID = 64;

export type DemoInput = Uint8Array | Blob | DemoByteSource | ReadableStream<Uint8Array>;

/**
 * Options of a `DemoReader`, fixed for its lifetime. Besides the named options, any network
 * message name can be set to `true` (decode it with no listener) or `false` (skip it even with
 * listeners); see {@link ParseSettings}.
 */
export type ReaderOptions<M extends EntityModeValue = EntityModeValue, P extends string = string> = ParseSettings &
	SeekLimits & {
		/** What entities to store; the reader's types follow it. Defaults to `EntityMode.NONE`. */
		entities?: M;
		/**
		 * The entity properties you read yourself; others are skipped, which makes parsing faster.
		 * Helpers, inventories and round events work without listing anything. A name is a key of
		 * `entity.properties` (`CCSPlayerPawn.m_szLastPlaceName`), or its end after a dot to select
		 * it in every stored class that has it (`m_szLastPlaceName`). Parsing fails if no class in
		 * the demo has a listed property. Defaults to every property of the stored classes.
		 */
		properties?: readonly P[];
		/** Public GOTV key: 16 bytes from extractPublicEncryptionKey(.dem.info bytes). Decrypts key_type 2 only. */
		decryptionKey?: Uint8Array;
		/**
		 * Opt in to decoding entity data on a Web Worker while the main thread reads ahead. Needs the
		 * global `Worker` (Node: `--experimental-web-worker`). Not available with pause or seeking, and
		 * listeners added during the parse take effect up to one worker batch later. `workerUrl`
		 * overrides where the worker module is loaded from (e.g. when a bundler relocates it).
		 */
		pipeline?: PipelineOption;
		/** Include smoke cells whose raw density exceeds this value. Defaults to 5; the setter stays. */
		smokeDensityThreshold?: number;
	};

/** @internal Reader options resolved for parse sessions. */
export type SessionOptions = ParseSessionOptions & SeekLimits & { readonly storage: Storage };

const REMOVED_OPTIONS = {
	entityClasses: 'entityClasses was removed in v3: use entities: EntityMode.gameplayWith([...]) or EntityMode.ALL',
	stream: 'The stream option was removed in v3; it had no effect'
} as const;
const MOVED_OPTIONS = 'Parse options moved to the DemoReader constructor in v3: new DemoReader({ entities, ... })';

/** Validate reader options and resolve them for sessions. Throws synchronously. */
const resolveReaderOptions = (options: unknown): SessionOptions => {
	if (options === undefined) return Object.freeze({ storage: Storage.NONE, entityClasses: 'gameplay' });
	if (options === null || typeof options !== 'object' || Array.isArray(options))
		throw new TypeError('DemoReader options must be an object');
	for (const key of Object.keys(REMOVED_OPTIONS) as (keyof typeof REMOVED_OPTIONS)[])
		if (key in options) throw new TypeError(REMOVED_OPTIONS[key]);
	const { entities, smokeDensityThreshold: _, ...rest } = options as ReaderOptions;
	const { storage, classes } = resolveEntityMode(entities);
	const session: SessionOptions = { ...rest, entityClasses: classes, storage };
	ParseSession.validateOptions(storage, session);
	validateSeekLimits(session);
	if (session.properties) session.properties = Object.freeze([...session.properties]);
	if (session.decryptionKey) session.decryptionKey = Uint8Array.from(session.decryptionKey);
	return Object.freeze(session);
};

/** @internal Reject the v2 per-call options. */
export const assertNoCallOptions = (args: ArrayLike<unknown>) => {
	if (args.length > 1 && args[1] !== undefined) throw new TypeError(MOVED_OPTIONS);
};
interface DemoStreamReader {
	read(): Promise<{ done?: boolean; value?: Uint8Array }>;
	cancel(reason?: unknown): Promise<unknown>;
	releaseLock?(): void;
}

type ReaderEvents = {
	[K in keyof OutputEvents]: OutputEvents[K] extends never ? [] : [OutputEvents[K]];
} & EmitterMetaEvents;

/** Runtime-independent parsing, entities, events, and broadcast support. */
export abstract class BaseDemoReader extends TypedEventEmitter<ReaderEvents> {
	_parseStartTime = 0;
	header: CDemoFileHeader | null = null;
	private _hasEnded = false;
	private _endResult!: OutputEvents['end'];
	private _reader: DemoStreamReader | null = null;
	private _parsing = false;
	private _cancelBroadcast: (() => void) | undefined;
	private _failure: { cause: unknown } | undefined;
	private _cleanupBroadcast: (() => void) | undefined;
	private _seekSession: SeekSession | undefined;
	private _seekIndex: Record<number, number> = {};
	private _seekIndexCount = 0;
	private _seekIndexLimits: SeekLimits = {};
	private _seekFinal: Pick<SeekSession, 'fullPackets' | 'bytesRead' | 'memoryBytes'> | undefined;
	private readonly _internalEvents = new TypedEventEmitter<any>();
	/** @internal Tick-coalesced equipment state, exposed to consumers through Player.inventory. */
	readonly _equipment: EquipmentTracker;
	/** @internal Suppress application notifications while preserving decoder effects. */
	_silent = false;

	/** @internal Register state effects separately from application observers. */
	_onInternal<K extends keyof OutputEvents>(event: K, listener: (data: OutputEvents[K]) => void) {
		this._internalEvents.on(event, listener);
	}

	/** @internal Detach a driver's state effect when its parse ends. */
	_offInternal<K extends keyof OutputEvents>(event: K, listener: (data: OutputEvents[K]) => void) {
		this._internalEvents.off(event, listener);
	}

	override emit<K extends keyof ReaderEvents>(event: K, ...args: ReaderEvents[K]): boolean {
		if (this._internalEvents?.listenerCount(event)) this._internalEvents.emit(event, ...args);
		return this._silent && event !== 'newListener' && event !== 'removeListener'
			? false
			: super.emit(event, ...args);
	}

	override listenerCount(event: string | symbol): number {
		return super.listenerCount(event) + (this._internalEvents?.listenerCount(event) ?? 0);
	}

	private _canPause = false;
	/** The running parse uses the entity pipeline, whose delivered state trails the read position. */
	private _pipelined = false;
	private _paused = false;
	private _pauseRequest?: { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void };
	private _wake?: () => void;

	/** Stop at the next complete tick boundary. Resolves after the paused notification. */
	pause(): Promise<void> {
		if (this._pipelined && !this._hasEnded)
			return Promise.reject(new Error('Pause and seeking are not available with the pipeline option'));
		if (!this._canPause || this._hasEnded)
			return Promise.reject(new Error('Pause requires an active seekable demo parse'));
		if (this._paused) return Promise.resolve();
		if (!this._pauseRequest) {
			let resolve!: () => void, reject!: (error: unknown) => void;
			const promise = new Promise<void>((yes, no) => {
				resolve = yes;
				reject = no;
			});
			this._pauseRequest = { promise, resolve, reject };
		}
		return this._pauseRequest.promise;
	}

	/** Continue the original parseDemo() operation from its current position. */
	resume(): void {
		if (!this._paused) throw new Error('Parser is not paused');
		if (this.isSeeking) throw new Error('Await seekTo() before resuming');
		if (!this._seekSession?.canRead) throw new Error('Seek did not complete; seek successfully before resuming');
		this._paused = false;
		this._wake?.();
	}

	get isPaused(): boolean {
		return this._paused;
	}

	/** Reconstruct silently, remaining paused immediately before the target tickstart. */
	seekTo(tick: number, options: SeekOptions = {}): Promise<SeekOutcome> {
		if (!this._paused || !this._seekSession || this._hasEnded)
			return Promise.reject(new Error('Await pause() before seeking'));
		return this._seekSession.seekTo(tick, options);
	}

	/** Copy the FullPacket tick -> raw .dem byte offset index, including after parsing ends. */
	getSeekIndex(): Record<number, number> {
		return this._seekSession || this._seekFinal
			? Object.fromEntries(this.fullPackets.map(({ tick, offset }) => [tick, offset]))
			: { ...this._seekIndex };
	}

	/** Trust an index for the same raw demo and skip discovery. Call before parsing or while paused. */
	setSeekIndex(index: Record<number, number>): void {
		if (this._hasEnded || (this._parsing && !this._paused) || this.isSeeking)
			throw new Error('Set the seek index before parsing or await pause()');
		if (!index || typeof index !== 'object' || Array.isArray(index))
			throw new TypeError('Expected a seek index record');
		const copy: Record<number, number> = {};
		let previousOffset = 15;
		const entries = Object.entries(index).sort(([a], [b]) => Number(a) - Number(b));
		for (const [key, offset] of entries) {
			const tick = Number(key);
			if (!Number.isSafeInteger(tick) || tick < -1 || String(tick) !== key)
				throw new RangeError('Invalid seek index tick');
			if (!Number.isSafeInteger(offset) || offset <= previousOffset)
				throw new RangeError('Seek index offsets must be increasing integers starting at 16');
			copy[tick] = offset;
			previousOffset = offset;
		}
		if (this._seekSession) this._seekSession.setSeekIndex(copy);
		else {
			this._seekIndex = copy;
			this._seekIndexCount = entries.length;
		}
	}

	/** @internal Record raw file offsets during sequential stream parsing. */
	_recordFullPacket(tick: number, offset: number): void {
		if (!(tick in this._seekIndex)) {
			if (this._seekIndexCount >= (this._seekIndexLimits.maxFullPackets ?? 4096))
				throw new Error('FullPacket location capacity exceeded');
			if ((this._seekIndexCount + 1) * 80 + 32 > (this._seekIndexLimits.maxSeekBytes ?? 32 * 1024 * 1024))
				throw new Error('Seek metadata exceeds maxSeekBytes');
			this._seekIndexCount++;
		}
		this._seekIndex[tick] = offset;
	}

	private async _pauseBoundary(): Promise<void> {
		if (!this._pauseRequest || this._hasEnded) return;
		const request = this._pauseRequest;
		this._pauseRequest = undefined;
		this._paused = true;
		const resumed = new Promise<void>(resolve => {
			this._wake = resolve;
		});
		try {
			this.emit('paused');
			request.resolve();
			await resumed;
		} catch (error) {
			request.reject(error);
			throw error;
		} finally {
			this._wake = undefined;
		}
	}

	/** Internal source setup and continuous tick driver, shared with the Node path adapter. */
	protected parseSeekable(source: DemoByteSource | (() => Promise<DemoByteSource>)): Promise<ParseOutcome> {
		this.assertCanParse();
		this._parsing = this._canPause = true;
		this._pipelined = !!this._sessionOptions.pipeline && this._sessionOptions.storage !== Storage.NONE;
		this._parseStartTime = performance.now();
		return this._runSeekable(source);
	}

	private async _runSeekable(source: DemoByteSource | (() => Promise<DemoByteSource>)): Promise<ParseOutcome> {
		const options = this._sessionOptions;
		try {
			const bytes = typeof source === 'function' ? await source() : source;
			if (this._hasEnded) return this._endResult as ParseOutcome;
			if (bytes.size < 16) {
				this._end({ status: 'incomplete' });
				return { status: 'incomplete' };
			}
			const session = new SeekSession(
				this,
				bytes,
				options,
				() => new (this.constructor as new () => BaseDemoReader)()
			);
			this._seekSession = session;
			if (this._seekIndexCount) session.setSeekIndex(this._seekIndex);
			this._seekIndex = {};
			this._seekIndexCount = 0;
			this._directWriteMode = true;
			this.gameEvents.entityMode = options.storage;
			// Let an immediate pause() request register before the first tick.
			await Promise.resolve();
			let lastYield = performance.now();
			while (!this._hasEnded) {
				if (this._pauseRequest) await this._pauseBoundary();
				if (this._hasEnded) break;
				await session.advance(() => this._pauseRequest !== undefined);
				if (performance.now() - lastYield >= 16) {
					this.emit('progress', session.position);
					await yieldToEventLoop();
					lastYield = performance.now();
				}
			}
		} catch (error) {
			if (!this._hasEnded || this._endResult?.status !== 'cancelled') this._fail(error);
		} finally {
			this._canPause = this._parsing = this._directWriteMode = this._pipelined = false;
			this._paused = false;
			this._wake?.();
			this._pauseRequest?.reject(new Error('Parsing ended before it could pause'));
			this._pauseRequest = undefined;
		}
		this._throwFailure();
		return this._endResult as ParseOutcome;
	}

	/** @internal Progress remains observable during silent reconstruction. */
	_reportSeekProgress(bytes: number) {
		super.emit('progress', bytes);
	}

	get isSeeking(): boolean {
		return this._seekSession?.isSeeking ?? false;
	}
	/** Only discovered FullPacket locations; no round index or per-tick snapshots. */
	get fullPackets(): readonly { readonly tick: number; readonly offset: number }[] {
		return this._seekSession?.fullPackets ?? this._seekFinal?.fullPackets ?? [];
	}
	get seekBytesRead(): number {
		return this._seekSession?.bytesRead ?? this._seekFinal?.bytesRead ?? 0;
	}
	get seekMemoryBytes(): number {
		return (
			this._seekSession?.memoryBytes ??
			this._seekFinal?.memoryBytes ??
			(this._seekIndexCount ? this._seekIndexCount * 80 + 32 : 0)
		);
	}

	/** @internal Reuse the reader and its subscriptions, discard the old world. */
	_resetForSeek() {
		this.entities = [];
		this._playerCache.clear();
		this._teamCache.clear();
		this._pawnCache.clear();
		this._smokeCache.clear();
		this._gameRulesCache = null;
		this._gameRulesEntityId = null;
		this._accountIdToEntityId.clear();
		this.header = null;
		this.tickInterval = NaN;
		this.currentTick = -1;
		this._playerInfoMap = [];
		this.propIdToName = {};
		this.propIdToDecoder = {};
		this.propIdToInfo = {};
		this.gameEvents._restoreReplayState({ descriptors: {}, queue: [], startCount: undefined, endCount: undefined });
		this._equipment.state = EquipmentTracker.emptyState();
	}

	entities: AnyEntity[];
	private _directWriteMode = false;
	private tickInterval = NaN;
	currentTick = -1;
	private _smokeDensityThreshold = 5;

	/** Include smoke cells whose raw density exceeds this value. Defaults to 5. */
	get smokeDensityThreshold(): number {
		return this._smokeDensityThreshold;
	}
	set smokeDensityThreshold(value: number) {
		if (!Number.isFinite(value) || value < 0)
			throw new RangeError('smoke density threshold must be finite and nonnegative');
		this._smokeDensityThreshold = value;
	}

	private _playerInfoMap: (CMsgPlayerInfo | undefined)[] = [];

	private _playerCache: Map<number, Player> = new Map();
	private _teamCache: Map<number, Team> = new Map();
	private _pawnCache: Map<number, PlayerPawn> = new Map();
	private _smokeCache: Map<number, SmokeHelper> = new Map();
	private _gameRulesCache: GameRules | null = null;
	private _accountIdToEntityId: Map<number, number> = new Map();

	gameEvents = new GameEvents();

	/**
	 * Bumped whenever a listener is added or removed. The parse session watches it
	 * to know when to recompute which network messages anyone is subscribed to, so
	 * a listener attached mid-parse takes effect from the next packet.
	 * @internal
	 */
	_listenerEpoch = 0;

	/** Every network message that can be listened to by name. */
	static readonly messageNames: readonly OnDemandMessageName[] = onDemandMessageNames;

	/** Wire id for a network message name, or undefined if the name isn't a message. */
	static messageId(name: string): number | undefined {
		return (messageRegistry as Record<string, { id: number } | undefined>)[name]?.id;
	}

	/** True if `name` is a network message that can be subscribed to by name. */
	static isMessageName(name: string): name is OnDemandMessageName {
		return (
			Object.hasOwn(messageRegistry, name) &&
			!CORE_HANDLED_IDS.has(messageRegistry[name as keyof typeof messageRegistry].id)
		);
	}

	get currentTime(): number {
		return this.currentTick * this.tickInterval;
	}
	/** All players from the userinfo string table. Available even with EntityMode.NONE. */
	get players() {
		return this._playerInfoMap;
	}

	/** True once a terminal `'end'` event has been observed (parse finished, errored, or cancelled). */
	get hasEnded(): boolean {
		return this._hasEnded;
	}

	private _getOrCreate<T>(cache: Map<number, T>, id: number, factory: (id: number) => T): T {
		let cached = cache.get(id);
		if (!cached) {
			cached = factory(id);
			cache.set(id, cached);
		}
		return cached;
	}

	/** Get a Player helper by controller entity ID. Requires an entity mode with players. */
	getPlayer(entityId: number): Player | null {
		const e = this.entities[entityId];
		if (e && e.className === 'CCSPlayerController') {
			return this._getOrCreate(this._playerCache, entityId, id => new Player(this, id));
		}
		return null;
	}

	/** Get a human, bot, or TV controller by zero-based player slot. Requires an entity mode with players. */
	getPlayerBySlot(slot: number): Player | null {
		if (!Number.isInteger(slot) || slot < 0 || slot >= 0xff) return null;
		return this.getPlayer(slot + 1);
	}

	getPawn(entityId: number): PlayerPawn | null {
		const e = this.entities[entityId];
		if (e && e.className === 'CCSPlayerPawn') {
			return this._getOrCreate(this._pawnCache, entityId, id => new PlayerPawn(this, id));
		}
		return null;
	}

	/** Get a SmokeHelper by smoke-grenade-projectile entity ID. Requires an entity mode with players. */
	getSmoke(entityId: number): SmokeHelper | null {
		const e = this.entities[entityId];
		if (e && e.className === 'CSmokeGrenadeProjectile') {
			return this._getOrCreate(this._smokeCache, entityId, id => new SmokeHelper(this, id));
		}
		return null;
	}

	/** All currently-active smoke clouds as SmokeHelper objects. Requires an entity mode with players. */
	get smokes(): SmokeHelper[] {
		const result: SmokeHelper[] = [];
		for (let i = 0; i < this.entities.length; i++) {
			const e = this.entities[i];
			if (e && e.className === 'CSmokeGrenadeProjectile') {
				result.push(this._getOrCreate(this._smokeCache, i, id => new SmokeHelper(this, id)));
			}
		}
		return result;
	}

	/** All player controller entities as Player helpers. Requires an entity mode with players. */
	get playerControllers(): Player[] {
		const result: Player[] = [];
		for (let i = 1; i <= MAX_CONTROLLER_ID; i++) {
			const player = this.getPlayer(i);
			if (player) result.push(player);
		}
		return result;
	}

	/**
	 * Get a Player helper for a given CMsgPlayerInfo (e.g. an element from `parser.players`).
	 * Uses the player slot and verifies the full userid against the current roster, so
	 * an old entry cannot resolve to a replacement connection. Supports bots and TV.
	 * SteamID-only inputs retain the SteamID scan fallback. Requires an entity mode with players.
	 */
	getPlayerByInfo(info: CMsgPlayerInfo | null | undefined): Player | null {
		if (!info) return null;
		if (info.userid !== undefined) {
			if (!Number.isInteger(info.userid) || info.userid < 0) return null;
			const slot = info.userid & 0xff;
			if (this._playerInfoMap[slot]?.userid !== info.userid) return null;
			return this.getPlayerBySlot(slot);
		}
		if (info.steamid === undefined) return null;
		const target = String(info.steamid);
		if (target === '0') return null;
		for (let i = 1; i <= MAX_CONTROLLER_ID; i++) {
			const e = this.entities[i];
			if (!e || e.className !== 'CCSPlayerController') continue;
			const raw = (e.properties as Partial<ICCSPlayerController>)['CCSPlayerController.m_steamID'];
			if (raw !== undefined && String(raw) === target) {
				return this._getOrCreate(this._playerCache, i, id => new Player(this, id));
			}
		}
		return null;
	}

	/**
	 * Get a Player helper by Steam account ID — the lower 32 bits of the SteamID64,
	 * i.e. the trailing number in SteamID3 form (e.g. `918429678` from `[U:1:918429678]`).
	 * Requires an entity mode with players. O(1) on cached entries, with a linear-scan fallback for
	 * controllers whose `m_steamID` was set after entity creation.
	 */
	getByAccountId(accountId: number): Player | null {
		// Zero is shared by bots and TV; it cannot identify a player.
		if (!Number.isInteger(accountId) || accountId <= 0 || accountId > 0xffffffff) return null;
		// Fast path: cached entityId. Validate against the live entity in case the slot
		// was deleted, reused, or the controller's steamID changed.
		const cached = this._accountIdToEntityId.get(accountId);
		if (cached !== undefined) {
			const e = this.entities[cached];
			if (e && e.className === 'CCSPlayerController') {
				const raw = (e.properties as Partial<ICCSPlayerController>)['CCSPlayerController.m_steamID'];
				if (raw !== undefined && steamIdToAccountId(raw) === accountId) {
					return this._getOrCreate(this._playerCache, cached, id => new Player(this, id));
				}
			}
			this._accountIdToEntityId.delete(accountId);
		}

		// Fallback: linear scan. Re-populates the map for any controller that was
		// missing m_steamID at entitycreated time.
		for (let i = 1; i <= MAX_CONTROLLER_ID; i++) {
			const e = this.entities[i];
			if (!e || e.className !== 'CCSPlayerController') continue;
			const raw = (e.properties as Partial<ICCSPlayerController>)['CCSPlayerController.m_steamID'];
			if (raw === undefined) continue;
			const id = steamIdToAccountId(raw);
			if (id === 0) continue;
			this._accountIdToEntityId.set(id, i);
			if (id === accountId) {
				return this._getOrCreate(this._playerCache, i, id => new Player(this, id));
			}
		}
		return null;
	}

	/** All team entities as Team helper objects */
	get teams(): Team[] {
		const result: Team[] = [];
		for (let i = 0; i < this.entities.length; i++) {
			const e = this.entities[i];
			if (e && e.className === 'CCSTeam') {
				const t = this._getOrCreate(this._teamCache, i, id => new Team(this, id));
				result[t.teamNumber] = t;
			}
		}
		return result;
	}

	private _gameRulesEntityId: number | null = null;

	/** Game rules helper (or null if not yet created) */
	get gameRules(): GameRules | null {
		if (this._gameRulesEntityId === null) return null;
		const e = this.entities[this._gameRulesEntityId];
		if (!e) {
			this._gameRulesEntityId = null;
			this._gameRulesCache = null;
			return null;
		}
		if (!this._gameRulesCache) {
			this._gameRulesCache = new GameRules(this, this._gameRulesEntityId);
		}
		return this._gameRulesCache;
	}

	/** Get a typed entity by index and class name. Returns typed properties or undefined. */
	getEntity<T extends KnownClassName>(entityId: number, className: T): EntityProperties<T> | undefined {
		const e = this.entities[entityId];
		if (e?.className === className) {
			return e.properties as EntityProperties<T>;
		}
		return undefined;
	}

	/** Find all entities of a specific class, with typed properties */
	findEntities<T extends KnownClassName>(className: T): { entityId: number; properties: EntityProperties<T> }[] {
		const result: { entityId: number; properties: EntityProperties<T> }[] = [];
		for (let i = 0; i < this.entities.length; i++) {
			const e = this.entities[i];
			if (e?.className === className) {
				result.push({ entityId: i, properties: e.properties as EntityProperties<T> });
			}
		}
		return result;
	}

	/** Re-exported type guard for narrowing entities */
	static isEntityClass = isEntityClass;

	/** @internal The options, resolved for parse sessions. */
	readonly _sessionOptions: SessionOptions;
	/** The entity mode given to the constructor (`EntityMode.NONE` when omitted). */
	readonly entityMode: EntityModeValue;

	protected constructor(
		readonly _snappy: SnappyDecoder,
		options?: ReaderOptions
	) {
		super();
		this._sessionOptions = resolveReaderOptions(options);
		this.entityMode = options?.entities ?? EntityMode.NONE;
		if (options?.smokeDensityThreshold !== undefined) this.smokeDensityThreshold = options.smokeDensityThreshold;
		this.on('newListener', () => {
			this._listenerEpoch++;
		});
		this.on('removeListener', () => {
			this._listenerEpoch++;
		});
		this.entities = [];
		this._equipment = new EquipmentTracker(this);
		this.gameEvents.listen(this);

		this._onInternal('tickstart', tick => {
			this.currentTick = tick;
		});
		this._onInternal('createstringtable', table => {
			if (!table) return;

			for (const player of table.players) {
				if (player.userid === undefined || player.userid < 0 || (player.userid & 255) === 255) continue;
				this._playerInfoMap[player.userid & 255] = player;
			}
		});
		this._onInternal('updatestringtable', update => {
			if (!update) return;
			for (const player of update.players) {
				if (player.userid === undefined || player.userid < 0 || (player.userid & 255) === 255) continue;
				this._playerInfoMap[player.userid & 255] = player;
			}
		});
		this._onInternal('clearallstringtables', () => {
			this._playerInfoMap.length = 0;
		});

		this._onInternal('entitycreated', ([entityId, classId, entityType, className]) => {
			this._playerCache.delete(entityId);
			this._teamCache.delete(entityId);
			this._pawnCache.delete(entityId);
			if (className === 'CCSGameRulesProxy') {
				this._gameRulesEntityId = entityId;
				this._gameRulesCache = null;
			}
			if (className === 'CCSPlayerController') {
				// In direct-write mode, baseline + initial-update properties are written
				// before this listener fires (queue is flushed after the packet), so
				// m_steamID is already populated for most controllers.
				const e = this.entities[entityId];
				const raw = (e?.properties as Partial<ICCSPlayerController> | undefined)?.[
					'CCSPlayerController.m_steamID'
				];
				if (raw !== undefined) {
					const accountId = steamIdToAccountId(raw);
					if (accountId !== 0) this._accountIdToEntityId.set(accountId, entityId);
				}
			}
			if (this._directWriteMode) return;
			this.entities[entityId] = {
				classId,
				entityType,
				className,
				properties: {}
			};
		});

		this._onInternal('entityupdated', info => {
			if (this._directWriteMode) return;
			const ent = this.entities[info.entityId];
			if (!ent) return;
			const meta = this.propIdToInfo[info.propId];
			if (meta === undefined) return;
			applyPropUpdate(
				ent.properties as Record<string, unknown>,
				meta,
				info.value,
				info.arrayIndex ?? -1,
				info.isResize ?? false
			);
		});

		this._onInternal('entitydeleted', entityId => {
			if (entityId === this._gameRulesEntityId) {
				this._gameRulesEntityId = null;
				this._gameRulesCache = null;
			}
			this._playerCache.delete(entityId);
			this._teamCache.delete(entityId);
			this._pawnCache.delete(entityId);
			this._smokeCache.delete(entityId);
			if (this._directWriteMode) return;
			this.entities[entityId] = undefined as any;
		});
		this._onInternal('header', header => {
			this.header ??= header;
		});
		this._onInternal('serverinfo', serverInfo => {
			if (Number.isNaN(this.tickInterval) && serverInfo.tick_interval !== undefined) {
				this.tickInterval = serverInfo.tick_interval;
			}
		});
	}

	/** @internal Snapshot only metadata; FullPacket recreates entities and helper caches. */
	_captureReplayState() {
		return {
			header: this.header,
			tickInterval: this.tickInterval,
			currentTick: this.currentTick,
			players: this._playerInfoMap.slice(),
			gameEvents: this.gameEvents._captureReplayState(),
			equipment: structuredClone(this._equipment.state)
		};
	}

	/** @internal Restore metadata after the previous entity world has been cleared. */
	_restoreReplayState(state: ReturnType<BaseDemoReader['_captureReplayState']>) {
		this.header = structuredClone(state.header);
		this.tickInterval = state.tickInterval;
		this.currentTick = state.currentTick;
		this._playerInfoMap = structuredClone(state.players);
		this.gameEvents._restoreReplayState(state.gameEvents);
		this._equipment.state = structuredClone(state.equipment);
	}

	propIdToName: Record<number, string> = {};
	propIdToDecoder: Record<number, Decoder> = {};
	propIdToInfo: Record<number, PropInfo> = {};

	private _emitQueue: EmitQueue = queue => {
		try {
			for (const element of queue) {
				if (this._hasEnded) break;
				if (element[0] === 'end') this._end(element[1]);
				else this.emit(element[0], element[1] as any);
			}
		} catch (cause) {
			this._fail(cause);
			throw cause;
		} finally {
			queue.length = 0;
		}
	};

	/** @internal Commit terminal state before notifying application listeners. */
	_end(result: OutputEvents['end']): void {
		if (this._endResult !== undefined) return;
		this._endResult = result;
		this._hasEnded = true;
		if (this._seekSession) {
			// Keep public diagnostics, not the decoder, hydration metadata or input source.
			this._seekFinal = {
				fullPackets: this._seekSession.fullPackets,
				bytesRead: this._seekSession.bytesRead,
				memoryBytes: this._seekSession.memoryBytes
			};
			this._seekSession.dispose();
			this._seekSession = undefined;
		}
		this._paused = false;
		this._wake?.();
		this._parsing = false;
		this._directWriteMode = false;
		this._cancelBroadcast = undefined;
		try {
			this._cleanupBroadcast?.();
		} finally {
			this._cleanupBroadcast = undefined;
			this._snappy.release?.();
		}
		if (result.status === 'error') {
			// Diagnostics cannot replace the primary failure or prevent the end notification.
			try {
				if (this.listenerCount('error')) this.emit('error', { error: result.error });
			} catch {
				/* First error wins. */
			}
			try {
				this.emit('end', result);
			} catch {
				/* First error wins. */
			}
			return;
		}
		try {
			this.emit('end', result);
			if (this._failure) return;
			this.emit(
				'debug',
				`[${this.currentTick}] Parsed demo in ${Math.round(performance.now() - this._parseStartTime)}ms`
			);
		} catch (cause) {
			this._failure ??= { cause };
			throw cause;
		}
	}

	/** @internal Also propagates exceptions from cancellation during a pending read/fetch. */
	_throwFailure(): void {
		if (this._failure) throw this._failure.cause;
	}

	/** @internal Record the first failure before observational notifications. */
	_fail(cause: unknown): void {
		this._failure ??= { cause };
		try {
			this._end({ status: 'error', error: this._failure.cause });
		} catch {
			/* Cleanup/notification failures must not replace the primary failure. */
		}
	}

	protected assertCanParse() {
		if (this._hasEnded) throw new Error('Demo has already been parsed');
		if (this._parsing) throw new Error('Demo parsing is already in progress');
	}

	/** Parse a raw demo or sequential stream to completion, unless paused or cancelled. */
	async parseDemo(source: DemoInput): Promise<ParseOutcome> {
		assertNoCallOptions(arguments);
		this.assertCanParse();
		if (source instanceof Blob) return this.parseSeekable(blobDemoSource(source));
		if (source instanceof Uint8Array)
			return this.parseSeekable({
				size: source.length,
				async read(offset, length, signal) {
					signal?.throwIfAborted();
					return source.slice(offset, offset + length);
				}
			});
		if (source && 'read' in source && typeof source.read === 'function') return this.parseSeekable(source);
		if (!source || !('getReader' in source) || typeof source.getReader !== 'function')
			throw new TypeError('Expected demo bytes, Blob, DemoByteSource or ReadableStream<Uint8Array>');
		return this.parseSource(() => source.getReader());
	}

	/** Runtime adapters supply a reader directly, without an extra Web Stream queue. */
	protected parseSource(source: Uint8Array | (() => DemoStreamReader)) {
		this.assertCanParse();
		this._seekIndexLimits = this._sessionOptions;
		this._parsing = true;
		this._parseStartTime = performance.now();
		return this._parse(source);
	}

	private async _parse(source: Uint8Array | (() => DemoStreamReader)): Promise<ParseOutcome> {
		const opts = this._sessionOptions;
		const entityMode = opts.storage;
		this._directWriteMode = true;
		this.gameEvents.entityMode = entityMode;
		let reachedEOF = false;
		try {
			let initial: Uint8Array;
			let readNextChunk: (() => Promise<Uint8Array | null>) | undefined;
			if (source instanceof Uint8Array) {
				initial = source;
			} else {
				const reader = source();
				this._reader = reader;
				readNextChunk = async () => {
					while (!this._hasEnded) {
						const { done, value } = await reader.read();
						if (done) {
							reachedEOF = true;
							return null;
						}
						if (!(value instanceof Uint8Array))
							throw new TypeError('Demo stream chunks must be Uint8Array');
						if (value.length) return value;
					}
					return null;
				};
				// Only the prefix needs collecting; the session handles split frames.
				initial = new Uint8Array(0);
				while (initial.length < 16 && !this._hasEnded) {
					const chunk = await readNextChunk();
					if (chunk === null) break;
					if (initial.length === 0) initial = chunk;
					else {
						const joined = new Uint8Array(initial.length + chunk.length);
						joined.set(initial);
						joined.set(chunk, initial.length);
						initial = joined;
					}
				}
			}
			if (!this._hasEnded) {
				if (initial.length < 16) this._end({ status: 'incomplete' });
				else await new ParseSession(initial, entityMode, this._emitQueue, this, opts).runAsync(readNextChunk);
			}
		} catch (cause) {
			if (!this._hasEnded) this._fail(asError(cause));
			else if (this._endResult?.status !== 'cancelled') this._fail(cause);
		} finally {
			const reader = this._reader;
			this._reader = null;
			if (reader) {
				try {
					if (!reachedEOF) await reader.cancel();
				} catch {
					/* Keep the original parse result. */
				}
				try {
					reader.releaseLock?.();
				} catch {
					/* Keep the original result or callback exception. */
				}
			}
			this._directWriteMode = false;
			this._parsing = false;
		}
		this._throwFailure();
		return this._endResult as ParseOutcome;
	}

	public cancel() {
		if (this._hasEnded) throw new Error('Demo has already been parsed');
		this._hasEnded = true;
		// cancel() settles a pending read immediately, unlike merely releasing its lock.
		void this._reader?.cancel(new Error('Demo parsing cancelled')).catch(() => {});
		const cancelBroadcast = this._cancelBroadcast;
		let failure: { cause: unknown } | undefined;
		try {
			this.emit('cancel');
		} catch (cause) {
			failure = { cause };
			this._failure ??= failure;
		}
		try {
			cancelBroadcast?.();
		} catch (cause) {
			failure ??= { cause };
		}
		try {
			this._end({ status: 'cancelled' });
		} catch (cause) {
			failure ??= { cause };
		}
		if (failure) {
			this._failure ??= failure;
			throw failure.cause;
		}
	}

	/**
	 * Parse a live CS2 GOTV HTTP broadcast. Convenience wrapper around
	 * {@link HttpBroadcastReader}. Resolves when the broadcast ends or is
	 * cancelled; throws if the broadcast terminates with an error.
	 *
	 * For finer-grained control (live `sync`/`fragment`/`tailTick` inspection,
	 * separate start/run, stop), construct `HttpBroadcastReader` directly.
	 *
	 * Entities, message settings and the decryption key come from the reader's constructor
	 * options; `opts` holds only transport options.
	 *
	 * @example
	 * const parser = new DemoReader({ entities: EntityMode.GAMEPLAY });
	 * await parser.parseHttpBroadcast('https://relay.example.com/match/', { deltaThrottle: 500 });
	 */
	async parseHttpBroadcast(baseUrl: string, opts: HttpBroadcastOptions = {}): Promise<BroadcastOutcome> {
		const reader = new HttpBroadcastReader(this, baseUrl, opts);
		const outcome = await reader.start();
		return outcome.status === 'ready' ? reader.run() : outcome;
	}

	/**
	 * @internal Used by HttpBroadcastReader to wire a broadcast-mode ParseSession
	 * to the parser's emit queue and direct-write entity tracking. Throws if a
	 * previous parse already ended on this DemoReader.
	 */
	_attachBroadcastSession(onCancel?: () => void, onEnd?: () => void): ParseSession {
		this.assertCanParse();
		const opts = this._sessionOptions;
		const entityMode = opts.storage;
		const session = ParseSession.forBroadcast(entityMode, this._emitQueue, this, opts);
		this._parsing = true;
		this._cancelBroadcast = onCancel;
		this._cleanupBroadcast = onEnd;
		this._parseStartTime = performance.now();
		this._directWriteMode = true;
		this.gameEvents.entityMode = entityMode;
		return session;
	}
}
