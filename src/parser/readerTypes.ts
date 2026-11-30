/**
 * Public reader types that follow the entity mode. The runtime class stays one class; these types
 * only hide the members a mode does not fill, so `DemoReader<M>` = core members + capabilities.
 */
import type { BaseDemoReader } from './base.js';
import type { EntityModeValue, StoredClass } from './entities/entityMode.js';
import type { TypedEventEmitter } from './descriptors/typedEmitter.js';
import type { GameEventsArguments } from './descriptors/eventTypes.js';
import type { Player } from '../helpers/player.js';
import type { AnyEntity, BaseEntity, EntityProperties, KnownClassName, TypedEntity } from '../generated/entityTypes.js';

declare const storedClassesBrand: unique symbol;
/** @internal Type-only key: which classes a reader stores. */
export type StoredClassesBrand = typeof storedClassesBrand;

/** A reader that stores class `C`, as entity helpers require. */
export type ReaderStoring<C extends string> = { readonly [K in StoredClassesBrand]: (className: C) => void };

type IsAny<T> = 0 extends 1 & T ? true : false;
/** The mode kinds M may be; never for `any`, so `DemoReader<any>` is the core type. */
type Kinds<M> = IsAny<M> extends true ? never : M extends { readonly kind: infer K } ? K : never;
/** True when every kind M may be is in K. */
type Within<M, K> = [Kinds<M>] extends [never] ? false : [Kinds<M>] extends [K] ? true : false;

/** Whether a mode fills the game rules (every mode but `NONE`). */
export type HasRules<M> = Within<M, 'game_rules' | 'gameplay' | 'all'>;
/** Whether a mode fills players, teams and smokes (`GAMEPLAY`, `gameplayWith` and `ALL`). */
export type HasPlayers<M> = Within<M, 'gameplay' | 'all'>;

/** A live entity whose class the mode does not store: created and deleted, with no properties. */
export interface UnstoredEntity {
	className: string;
	classId: number;
	entityType: number;
	properties: {};
}

/** A `parser.entities` slot under mode M: typed for stored classes, unstored otherwise. */
export type EntitySlot<M> = M extends { readonly kind: 'all' }
	? AnyEntity
	: [KnownClassName] extends [StoredClass<M>]
		? AnyEntity | UnstoredEntity
		: TypedEntity<StoredClass<M> & KnownClassName> | UnstoredEntity | ExtraEntity<StoredClass<M>>;
/** Stored classes outside the generated map have untyped properties. */
type ExtraEntity<S> = [Exclude<S, KnownClassName>] extends [never] ? never : BaseEntity;

/** Members whose presence follows the entity mode. */
type ModeMember =
	| 'gameEvents'
	| 'gameRules'
	| 'playerControllers'
	| 'teams'
	| 'smokes'
	| 'getPlayer'
	| 'getPlayerBySlot'
	| 'getPlayerByInfo'
	| 'getByAccountId'
	| 'getPawn'
	| 'getSmoke'
	| 'entities'
	| 'getEntity'
	| 'findEntities';
type PlayerMember =
	| 'playerControllers'
	| 'teams'
	| 'smokes'
	| 'getPlayer'
	| 'getPlayerBySlot'
	| 'getPlayerByInfo'
	| 'getByAccountId'
	| 'getPawn'
	| 'getSmoke';

/** Game event payload without the fields that resolve players. */
type WithoutPlayers<T> = {
	[K in keyof T as unknown extends T[K] ? K : Player extends NonNullable<T[K]> ? never : K]: T[K];
};
/** Game event arguments for a mode without players: no `player`, `attackerPlayer`, … fields. */
export type GameEventsWithoutPlayers = {
	[E in keyof GameEventsArguments]: GameEventsArguments[E] extends [infer P]
		? [WithoutPlayers<P>]
		: GameEventsArguments[E] extends [infer N, infer P]
			? [N, WithoutPlayers<P>]
			: GameEventsArguments[E];
};
/** The `gameEvents` emitter under mode M. */
export type GameEventsFor<M> =
	HasPlayers<M> extends true ? TypedEventEmitter<GameEventsArguments> : TypedEventEmitter<GameEventsWithoutPlayers>;

/** Entity access for the stored classes S. */
export type EntityCapability<M> = {
	/**
	 * Sparse array indexed by entity ID. Every live entity has a slot; classes the mode does not
	 * store have empty properties. `undefined` slots mean the entity was deleted or never existed.
	 */
	entities: EntitySlot<M>[];
	/** Get a typed entity by index and class name. Returns typed properties or undefined. */
	getEntity<T extends StoredClass<M> & KnownClassName>(
		entityId: number,
		className: T
	): EntityProperties<T> | undefined;
	/** Find all entities of a stored class, with typed properties. */
	findEntities<T extends StoredClass<M> & KnownClassName>(
		className: T
	): { entityId: number; properties: EntityProperties<T> }[];
} & ReaderStoring<StoredClass<M>>;

/**
 * A reader of runtime class R under entity mode M. Members the mode does not fill are hidden
 * from the type; at runtime they exist and return empty values.
 */
export type ModeReader<R extends BaseDemoReader, M> = Omit<R, ModeMember> & {
	/** Typed emitter for in-game events; player fields exist only in modes with players. */
	readonly gameEvents: GameEventsFor<M>;
} & (HasRules<M> extends true ? Pick<R, 'gameRules'> & EntityCapability<M> : {}) &
	(HasPlayers<M> extends true ? Pick<R, PlayerMember> : {});

/** Everything mode-independent: parsing, seeking, messages, header, ticks and userinfo. */
export type CoreReader<R extends BaseDemoReader = BaseDemoReader> = ModeReader<R, EntityModeValue>;
