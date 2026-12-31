import type { BaseDemoReader as DemoReader } from '../parser/base.js';
import type { EntityTypeMap, KnownClassName, TypedEntity } from '../generated/entityTypes.js';
import type { ReaderStoring } from '../parser/readerTypes.js';

/** A reader a helper for class C accepts: one whose entity mode stores C. */
export type HelperReader<C extends KnownClassName> = ReaderStoring<C> | DemoReader;

/**
 * Shared base class for entity-backed helpers (Player, PlayerPawn, Team, GameRules, …).
 *
 * Each subclass binds a single {@link KnownClassName} `C`, which gives:
 *   - {@link entity}: a typed view of the underlying entity slot (`TypedEntity<C> | undefined`)
 *   - {@link prop}: a typed lookup over `EntityTypeMap[C]` keys
 *
 * The base does not verify `className` at access time — instances are produced by
 * {@link DemoReader} factories that already discriminate on className and the relevant
 * caches are invalidated on `entitycreated` / `entitydeleted`.
 *
 * The constructor takes a reader whose entity mode stores `C`, so a helper for a class the
 * mode leaves empty is a type error: `class Sky extends EntityHelper<'CEnvSky'>` needs a reader
 * built with `EntityMode.gameplayWith(['CEnvSky'])` or `EntityMode.ALL`.
 *
 * `E` types {@link entity}: helpers of a reader with the `properties` option show only the listed
 * properties. {@link prop} takes any property of the class, so list the ones your own helpers read.
 */
export abstract class EntityHelper<C extends KnownClassName, E = TypedEntity<C>> {
	protected readonly _parser: DemoReader;

	constructor(
		parser: HelperReader<C>,
		public readonly entityId: number
	) {
		this._parser = parser as DemoReader;
	}

	/** The raw, typed entity for this helper, or `undefined` if the slot has been freed. */
	get entity(): E | undefined {
		return this._parser.entities[this.entityId] as E | undefined;
	}

	/** Typed property accessor over `EntityTypeMap[C]`. */
	protected prop<K extends keyof EntityTypeMap[C]>(name: K): EntityTypeMap[C][K] | undefined {
		const props = this._parser.entities[this.entityId]?.properties as Partial<EntityTypeMap[C]> | undefined;
		return props?.[name];
	}
}
