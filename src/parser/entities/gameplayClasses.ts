/**
 * The gameplay class set: what `EntityMode.GAMEPLAY` (and every mode above game rules) stores.
 * Shared by the runtime and the entity type generator, which emits `GameplayClassName` from it.
 *
 * - Named classes: players, pawns, teams, game rules, the player resource, the planted bomb and
 *   molotov fire.
 * - Weapons: classes with an econ item definition and a clip. Every weapon networks `m_iClip1`;
 *   the clip keeps out econ classes that are not weapons (wearables, chickens, intro positions).
 * - Projectiles: classes with a thrower.
 *
 * Field detection picks up new weapon and projectile classes without a list update.
 */
export const GAMEPLAY_CLASS_NAMES: readonly string[] = [
	'CCSGameRulesProxy',
	'CCSPlayerController',
	'CCSPlayerPawn',
	'CCSPlayerResource',
	'CCSTeam',
	'CInferno',
	'CPlantedC4'
];

const NAMED = new Set(GAMEPLAY_CLASS_NAMES);

const hasField = (paths: readonly string[], name: string) =>
	paths.some(path => path === name || path.endsWith(`.${name}`));

/**
 * Whether a class is in the gameplay set. `ownFields` are the class's own field paths, without
 * the class prefix and without fields of nested serializers (paths whose first segment starts
 * with an uppercase letter).
 */
export const isGameplayClass = (className: string, ownFields: readonly string[]): boolean =>
	NAMED.has(className) ||
	(hasField(ownFields, 'm_iItemDefinitionIndex') && hasField(ownFields, 'm_iClip1')) ||
	hasField(ownFields, 'm_hThrower');

/** A field path under its class prefix that belongs to the class itself, not a nested serializer. */
const ownField = (path: string): boolean => {
	const first = path.charCodeAt(0);
	return !(first >= 65 && first <= 90 && path.includes('.'));
};

/** The gameplay classes among the classes of one demo, from its `Class.field.path` prop names. */
export const gameplayClassesFromPropNames = (
	classNames: Iterable<string>,
	propNames: Iterable<string | undefined>
): Set<string> => {
	const fields = new Map<string, string[]>();
	for (const name of classNames) fields.set(name, []);
	for (const prop of propNames) {
		if (prop === undefined) continue;
		const dot = prop.indexOf('.');
		if (dot === -1) continue;
		const own = fields.get(prop.slice(0, dot));
		const path = prop.slice(dot + 1);
		if (own && ownField(path)) own.push(path);
	}
	const result = new Set<string>();
	for (const [name, own] of fields) if (isGameplayClass(name, own)) result.add(name);
	return result;
};
