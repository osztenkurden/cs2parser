import type {
	CMsgSource1LegacyGameEvent_key_t,
	CMsgSource1LegacyGameEventList,
	CMsgSource1LegacyGameEventList_descriptor_t
} from '../../ts-proto/gameevents.js';
import { loadBundledEventDescriptors } from '../../broadcast/defaultEventDescriptors.js';
import type { _GameEventsArguments, EventWithName, GameEventsArguments } from './eventTypes.js';
import type { BaseDemoReader as DemoReader } from '../base.js';
import { annotateGameEvent } from '../../helpers/eventAnnotation.js';
import { EntityMode } from '../entities/types.js';
import type { WinRoundReason } from '../../helpers/gameRules.js';
import { TypedEventEmitter } from './typedEmitter.js';

const SYNTHETIC_EVENTS = new Set(['round_start', 'round_end']);

/**
 * Oldest demo patch the bundled event list fits. Event ids and keys last shifted at 14113 (14089
 * moved bot_takeover and shifted 93-236, 14113 removed bullet_flight_resolution); later builds
 * through 14197 send a byte-identical list.
 */
const BUNDLED_EVENT_LIST_MIN_PATCH = 14113;

const indexDescriptors = (list: CMsgSource1LegacyGameEventList) =>
	list.descriptors.reduce(
		(acc, descriptor) => {
			if (descriptor.eventid) acc[descriptor.eventid] = descriptor;
			return acc;
		},
		{} as Record<number, CMsgSource1LegacyGameEventList_descriptor_t>
	);

/**
 * Events the equipment reconciler reads out of the queue. Under `EntityMode.ALL` they
 * are decoded even with no listeners, because reconstruction of one event name
 * depends on native events of another. Other modes never run the reconciler, so
 * they fall back to the normal "no listener, no work" rule.
 */
const EQUIPMENT_INPUT_EVENTS = new Set([
	'item_pickup',
	'item_remove',
	'item_equip',
	'grenade_thrown',
	'hegrenade_detonate',
	'flashbang_detonate',
	'smokegrenade_detonate',
	'decoy_started',
	'molotov_detonate'
]);

export class GameEvents extends TypedEventEmitter<GameEventsArguments> {
	override emit<K extends keyof GameEventsArguments>(event: K, ...args: GameEventsArguments[K]): boolean {
		return this._demoReader?._silent ? false : super.emit(event, ...args);
	}
	_eventDescriptors: Record<number, CMsgSource1LegacyGameEventList_descriptor_t> = {};
	private _demoReader!: DemoReader;

	private eventQueue: EventWithName[keyof _GameEventsArguments][] = [];

	private _entityMode: EntityMode = EntityMode.NONE;
	private _lastRoundStartCount: number | undefined = undefined;
	private _lastRoundEndCount: number | undefined = undefined;
	/** A real event list arrived, or a missing one was already handled. */
	private _descriptorsSettled = false;

	/** @internal Owned event metadata, including events waiting for tickend. */
	_captureReplayState() {
		return {
			descriptors: this._eventDescriptors,
			queue: structuredClone(this.eventQueue),
			startCount: this._lastRoundStartCount,
			endCount: this._lastRoundEndCount
		};
	}

	/** @internal Replace event state during silent reconstruction. */
	_restoreReplayState(state: ReturnType<GameEvents['_captureReplayState']>) {
		const owned = structuredClone(state);
		this._eventDescriptors = owned.descriptors;
		this._descriptorsSettled = Object.keys(owned.descriptors).length > 0;
		this.eventQueue = owned.queue;
		this._lastRoundStartCount = owned.startCount;
		this._lastRoundEndCount = owned.endCount;
	}

	/**
	 * Some servers record game events before the event list (the sv_hibernate_when_empty bug), and
	 * broadcasts may start after it was sent. Fall back to the bundled list when it fits this demo's
	 * patch; a real list that arrives later still replaces it.
	 */
	private settleMissingDescriptors() {
		this._descriptorsSettled = true;
		// Restored (seek) or preloaded descriptors are real; only an empty table needs the fallback.
		for (const _ in this._eventDescriptors) return;
		const patch = this._demoReader?.header?.patch_version;
		if (patch !== undefined && patch < BUNDLED_EVENT_LIST_MIN_PATCH) {
			this._demoReader.emit(
				'debug',
				`Game events arrived before the event list; patch ${patch} predates the bundled list, so they are dropped until it arrives`
			);
			return;
		}
		this._eventDescriptors = indexDescriptors(loadBundledEventDescriptors());
		this._demoReader?.emit('debug', 'Game events arrived before the event list; using the bundled event list');
	}

	set entityMode(value: EntityMode) {
		this._entityMode = value;
	}

	listen = (demoReader: DemoReader) => {
		this._demoReader = demoReader;

		demoReader._onInternal('gameeventlist', data => {
			this._eventDescriptors = indexDescriptors(data);
			this._descriptorsSettled = true;
		});

		demoReader._onInternal('gameevent', gameEvent => {
			if (!this._descriptorsSettled) this.settleMissingDescriptors();
			const descriptor = this._eventDescriptors[gameEvent.eventid ?? -1];
			if (!descriptor?.name) return;

			// Suppress raw round_start/round_end when entity parsing is active (synthetic versions will be emitted)
			if (this._entityMode !== EntityMode.NONE && SYNTHETIC_EVENTS.has(descriptor.name)) return;

			if (
				this.listenerCount(descriptor.name as keyof _GameEventsArguments) === 0 &&
				this.listenerCount('gameEvent') === 0 &&
				!(this._entityMode === EntityMode.ALL && EQUIPMENT_INPUT_EVENTS.has(descriptor.name))
			) {
				return;
			}
			const gameEventData = {} as any;

			for (let i = 0; i < gameEvent.keys.length; i++) {
				const ge = gameEvent.keys[i]!;
				const desc = descriptor.keys[i]!;

				const value = parseRawEventData(ge);
				gameEventData[desc.name!] = value;
			}
			gameEventData.event_name = descriptor.name;

			this.eventQueue.push(gameEventData);
		});

		demoReader._onInternal('tickend', () => {
			for (const event of this.eventQueue) annotateGameEvent(this._demoReader, event.event_name, event);
			const reconstructed =
				this._entityMode === EntityMode.ALL ? demoReader._equipment.process(this.eventQueue) : [];
			for (const event of this.eventQueue) {
				this.emit(event.event_name as keyof GameEventsArguments, event);
				this.emit('gameEvent', event.event_name as keyof _GameEventsArguments, event);
			}
			this.eventQueue.length = 0;
			for (const event of reconstructed) {
				this.emit(event.event_name as keyof GameEventsArguments, event as any);
				this.emit('gameEvent', event.event_name as keyof _GameEventsArguments, event as any);
			}

			if (this._entityMode !== EntityMode.NONE) {
				this._checkSyntheticRoundEvents();
			}
		});
	};

	private _checkSyntheticRoundEvents() {
		const gameRules = this._demoReader.gameRules;
		if (!gameRules) return;

		const entity = gameRules.entity;
		if (!entity?.properties) return;

		const props = entity.properties as any;
		const roundEndCount = props['CCSGameRulesProxy.CCSGameRules.m_nRoundEndCount'] as number | undefined;
		const roundStartCount = props['CCSGameRulesProxy.CCSGameRules.m_nRoundStartCount'] as number | undefined;

		// Check round_end first (end of previous round fires before start of new round)
		if (roundEndCount !== undefined) {
			if (this._lastRoundEndCount === undefined) {
				this._lastRoundEndCount = roundEndCount;
			} else if (roundEndCount !== this._lastRoundEndCount) {
				this._lastRoundEndCount = roundEndCount;
				const event = {
					event_name: 'round_end',
					winner: (props['CCSGameRulesProxy.CCSGameRules.m_iRoundEndWinnerTeam'] ?? 0) as number,
					reason: (props['CCSGameRulesProxy.CCSGameRules.m_eRoundEndReason'] ?? 0) as WinRoundReason,
					message: (props['CCSGameRulesProxy.CCSGameRules.m_sRoundEndMessage'] ?? '') as string,
					legacy: (props['CCSGameRulesProxy.CCSGameRules.m_iRoundEndLegacy'] ?? 0) as number,
					player_count: (props['CCSGameRulesProxy.CCSGameRules.m_iRoundEndPlayerCount'] ?? 0) as number,
					nomusic: (props['CCSGameRulesProxy.CCSGameRules.m_bRoundEndNoMusic'] ? 1 : 0) as number
				} as const;
				this.emit('round_end', event);
				this.emit('gameEvent', 'round_end', event);
			}
		}

		// Check round_start
		if (roundStartCount !== undefined) {
			if (this._lastRoundStartCount === undefined) {
				this._lastRoundStartCount = roundStartCount;
			} else if (roundStartCount !== this._lastRoundStartCount) {
				this._lastRoundStartCount = roundStartCount;
				const event = {
					event_name: 'round_start',
					timelimit: (props['CCSGameRulesProxy.CCSGameRules.m_iRoundTime'] ?? 0) as number,
					fraglimit: 0,
					objective: ''
				} as const;
				this.emit('round_start', event);
				this.emit('gameEvent', 'round_start', event);
			}
		}
	}
}

export const parseRawEventData = (data: CMsgSource1LegacyGameEvent_key_t) => {
	switch (data.type) {
		case 1:
			return data.val_string!;
		case 2:
			return data.val_float!;
		case 3:
			return data.val_long!;
		case 4:
			return data.val_short!;
		case 5:
			return data.val_byte!;
		case 6:
			return data.val_bool!;
		case 7:
			return data.val_uint64!;
		case 8:
			return data.val_long! | 0;
		case 9:
			return data.val_short! | 0;
	}
};
