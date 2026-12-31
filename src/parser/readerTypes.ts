/**
 * Public reader types that follow the entity mode and the `properties` option. The runtime class
 * stays one class; these types only hide the members and properties a reader does not fill, so
 * `DemoReader<M, P>` = core members + capabilities. P is the union of the listed property names,
 * and `string` (the default) stands for every property.
 */
import type { BaseDemoReader } from './base.js';
import type { EntityModeValue, StoredClass } from './entities/entityMode.js';
import type { TypedEventEmitter } from './descriptors/typedEmitter.js';
import type { GameEventsArguments } from './descriptors/eventTypes.js';
import type { Player } from '../helpers/player.js';
import type { PlayerPawn } from '../helpers/playerPawn.js';
import type { Team } from '../helpers/team.js';
import type { SmokeHelper } from '../helpers/smoke.js';
import type { GameRules } from '../helpers/gameRules.js';
import type {
	AnyEntity,
	BaseEntity,
	EntityProperties,
	EntityTypeMap,
	KnownClassName,
	TypedEntity
} from '../generated/entityTypes.js';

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

/** The properties of class C that a reader with the listed names P stores for the application. */
export type SelectedProperties<C extends KnownClassName, P extends string> = string extends P
	? EntityProperties<C>
	: { readonly [K in keyof EntityTypeMap[C] as K extends P | `${string}.${P}` ? K : never]?: EntityTypeMap[C][K] };

/** {@link TypedEntity} with the {@link SelectedProperties}; also distributes over C. */
export type SelectedEntity<C extends KnownClassName, P extends string> = string extends P
	? TypedEntity<C>
	: C extends KnownClassName
		? { className: C; classId: number; entityType: number; properties: SelectedProperties<C, P> }
		: never;

/** Classes with a helper of their own. */
type HelperClassName =
	'CCSGameRulesProxy' | 'CCSPlayerController' | 'CCSPlayerPawn' | 'CCSTeam' | 'CSmokeGrenadeProjectile';
/** The `entity` types of the built-in helpers, by class. */
export type HelperEntities = { [C in HelperClassName]: TypedEntity<C> };
/** {@link HelperEntities} of a reader that stores the listed properties P. */
export type SelectedEntities<P extends string> = { [C in HelperClassName]: SelectedEntity<C, P> };

/** A `parser.entities` slot under mode M: typed for stored classes, unstored otherwise. */
export type EntitySlot<M, P extends string = string> = M extends { readonly kind: 'all' }
	? SelectedEntity<KnownClassName, P> | BaseEntity
	: [KnownClassName] extends [StoredClass<M>]
		? SelectedEntity<KnownClassName, P> | BaseEntity | UnstoredEntity
		: SelectedEntity<StoredClass<M> & KnownClassName, P> | UnstoredEntity | ExtraEntity<StoredClass<M>>;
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

/** T with its helpers typed for the listed properties P: in results, arrays and unions. */
type WithSelected<T, P extends string> = unknown extends T
	? T
	: T extends (...args: infer A) => infer R
		? (...args: A) => WithSelected<R, P>
		: T extends (infer E)[]
			? WithSelected<E, P>[]
			: T extends Player
				? Player<SelectedEntities<P>>
				: T extends PlayerPawn
					? PlayerPawn<SelectedEntities<P>>
					: T extends Team
						? Team<SelectedEntities<P>>
						: T extends SmokeHelper
							? SmokeHelper<SelectedEntities<P>>
							: T extends GameRules
								? GameRules<SelectedEntities<P>>
								: T;
/** The members of T, with helpers typed for the listed properties P. */
type MembersWithSelected<T, P extends string> = string extends P ? T : { [K in keyof T]: WithSelected<T[K], P> };
/** Game event arguments whose players are typed for the listed properties P. */
export type GameEventsWithProperties<P extends string> = {
	[E in keyof GameEventsArguments]: GameEventsArguments[E] extends [infer A]
		? [MembersWithSelected<A, P>]
		: GameEventsArguments[E] extends [infer N, infer A]
			? [N, A extends unknown ? MembersWithSelected<A, P> : never]
			: GameEventsArguments[E];
};

/** The `gameEvents` emitter under mode M. */
export type GameEventsFor<M, P extends string = string> =
	HasPlayers<M> extends true
		? string extends P
			? TypedEventEmitter<GameEventsArguments>
			: TypedEventEmitter<GameEventsWithProperties<P>>
		: TypedEventEmitter<GameEventsWithoutPlayers>;

/** Entity access for the stored classes S. */
export type EntityCapability<M, P extends string = string> = {
	/**
	 * Sparse array indexed by entity ID. Every live entity has a slot; classes the mode does not
	 * store have empty properties. `undefined` slots mean the entity was deleted or never existed.
	 */
	entities: EntitySlot<M, P>[];
	/** Get a typed entity by index and class name. Returns typed properties or undefined. */
	getEntity<T extends StoredClass<M> & KnownClassName>(
		entityId: number,
		className: T
	): SelectedProperties<T, P> | undefined;
	/** Find all entities of a stored class, with typed properties. */
	findEntities<T extends StoredClass<M> & KnownClassName>(
		className: T
	): { entityId: number; properties: SelectedProperties<T, P> }[];
} & ReaderStoring<StoredClass<M>>;

/**
 * A reader of runtime class R under entity mode M that stores the listed properties P. Members the
 * mode does not fill are hidden from the type; at runtime they exist and return empty values.
 */
export type ModeReader<R extends BaseDemoReader, M, P extends string = string> = Omit<R, ModeMember> & {
	/** Typed emitter for in-game events; player fields exist only in modes with players. */
	readonly gameEvents: GameEventsFor<M, P>;
} & (HasRules<M> extends true ? MembersWithSelected<Pick<R, 'gameRules'>, P> & EntityCapability<M, P> : {}) &
	(HasPlayers<M> extends true ? MembersWithSelected<Pick<R, PlayerMember>, P> : {});

/** Everything mode-independent: parsing, seeking, messages, header, ticks and userinfo. */
export type CoreReader<R extends BaseDemoReader = BaseDemoReader> = ModeReader<R, EntityModeValue>;
