import type { GameplayClassName, KnownClassName } from '../../generated/entityTypes.js';

/** No entities: game events, userinfo and messages only. */
export interface NoneMode {
	readonly kind: 'none';
}
/** The game rules proxy only, which drives the synthetic round events. */
export interface GameRulesMode {
	readonly kind: 'game_rules';
}
/** Every class, including map and world entities. */
export interface AllMode {
	readonly kind: 'all';
}
/** Selects extra classes by name. */
export type ClassPredicate = (className: string) => boolean;
/**
 * The gameplay classes (players, pawns, teams, rules, C4, weapons, grenades, projectiles), plus
 * the classes `include` names or accepts.
 */
export interface GameplayMode {
	readonly kind: 'gameplay';
	readonly include?: readonly string[] | ClassPredicate;
}

/** Any entity mode value. */
export type EntityModeValue = NoneMode | GameRulesMode | GameplayMode | AllMode;
/** Any entity mode value (same as {@link EntityModeValue}). */
export type EntityMode = EntityModeValue;

const NONE: NoneMode = Object.freeze({ kind: 'none' });
const GAME_RULES: GameRulesMode = Object.freeze({ kind: 'game_rules' });
const GAMEPLAY: GameplayMode & { readonly include?: undefined } = Object.freeze({ kind: 'gameplay' });
const ALL: AllMode = Object.freeze({ kind: 'all' });

function gameplayWith<const C extends readonly (KnownClassName | (string & {}))[]>(
	classes: C
): { readonly kind: 'gameplay'; readonly include: C };
function gameplayWith<X extends string>(
	filter: (className: string) => className is X
): { readonly kind: 'gameplay'; readonly include: (className: string) => className is X };
function gameplayWith(filter: ClassPredicate): { readonly kind: 'gameplay'; readonly include: ClassPredicate };
function gameplayWith(include: readonly string[] | ClassPredicate): GameplayMode {
	if (typeof include === 'function') return Object.freeze({ kind: 'gameplay', include });
	if (!Array.isArray(include) || !include.every(name => typeof name === 'string'))
		throw new TypeError('EntityMode.gameplayWith() takes an array of class names or a predicate');
	return Object.freeze({ kind: 'gameplay', include: Object.freeze([...include]) });
}

/**
 * What a parse stores. Pass one to the `DemoReader` constructor as `entities`; the reader's types
 * follow it. Values are plain frozen objects. A `gameplayWith` predicate cannot be serialized
 * (for example with `postMessage`); use a class list for modes that cross threads.
 */
export const EntityMode = Object.freeze({
	/** No entities; game events, userinfo and messages only. The default. */
	NONE,
	/** The game rules proxy only; enables the synthetic `round_start` / `round_end` events. */
	GAME_RULES,
	/** Players, pawns, teams, rules, C4, weapons, grenades and projectiles. */
	GAMEPLAY,
	/** Every class, including map and world entities. Slower than `GAMEPLAY`. */
	ALL,
	/**
	 * Gameplay classes plus the listed classes, or the classes a predicate accepts. A type-guard
	 * predicate narrows the stored class types; a plain predicate types every known class.
	 */
	gameplayWith
});

/**
 * Class names a mode stores, as a union. `never` for `NONE`; a plain predicate gives every known
 * class, a type-guard predicate its guarded type.
 */
export type StoredClass<M> = M extends { readonly kind: 'none' }
	? never
	: M extends { readonly kind: 'game_rules' }
		? 'CCSGameRulesProxy'
		: M extends { readonly kind: 'all' }
			? KnownClassName
			: M extends { readonly include: readonly (infer X extends string)[] }
				? GameplayClassName | X
				: M extends { readonly include: (className: string) => className is infer X extends string }
					? GameplayClassName | X
					: M extends { readonly include: ClassPredicate }
						? KnownClassName
						: GameplayClassName;

/** @internal How a session keeps entity properties, resolved from a mode value. */
export const Storage = { NONE: 0, ENTITIES: 1, GAME_RULES: 2 } as const;
/** @internal */
export type Storage = (typeof Storage)[keyof typeof Storage];

/** @internal Which classes keep their properties when entities are stored. */
export type EntityClassFilter = 'all' | 'gameplay' | readonly string[] | ClassPredicate;

/** @internal Validate a mode value and resolve it for the parser. */
export const resolveEntityMode = (mode: unknown): { storage: Storage; classes: EntityClassFilter } => {
	if (mode === undefined) return { storage: Storage.NONE, classes: 'gameplay' };
	if (typeof mode === 'number')
		throw new TypeError(
			'Numeric entity modes were removed in v3: use EntityMode.NONE, GAME_RULES, GAMEPLAY or ALL (see MIGRATION.md)'
		);
	const kind = mode !== null && typeof mode === 'object' ? (mode as { kind?: unknown }).kind : undefined;
	switch (kind) {
		case 'none':
			return { storage: Storage.NONE, classes: 'gameplay' };
		case 'game_rules':
			return { storage: Storage.GAME_RULES, classes: 'gameplay' };
		case 'all':
			return { storage: Storage.ENTITIES, classes: 'all' };
		case 'gameplay': {
			const include = (mode as GameplayMode).include;
			if (include === undefined) return { storage: Storage.ENTITIES, classes: 'gameplay' };
			if (typeof include === 'function') return { storage: Storage.ENTITIES, classes: include };
			if (Array.isArray(include) && include.every(name => typeof name === 'string'))
				return { storage: Storage.ENTITIES, classes: Object.freeze([...include]) };
			throw new TypeError('A gameplay mode includes an array of class names or a predicate');
		}
	}
	throw new TypeError('entities must be an EntityMode value');
};
