/**
 * Type-level checks for mode-dependent reader types (v3 plan, section 3). Checked by `tsc`
 * (`bun run typecheck`); never executed. Each `@ts-expect-error` must stay an error.
 */
import {
	DemoReader,
	EntityHelper,
	EntityMode,
	type CoreReader,
	type GameplayMode,
	type GameRules,
	type Player
} from '../../src/index.js';
import { DemoReader as BrowserReader } from '../../src/browser.js';

declare const expectType: <T>(value: T) => void;
const run = (check: () => void) => check;

run(() => {
	const events = new DemoReader();
	const rules = new DemoReader({ entities: EntityMode.GAME_RULES });
	const game = new DemoReader({ entities: EntityMode.GAMEPLAY });
	const env = new DemoReader({ entities: EntityMode.gameplayWith(['CEnvSky', 'CGradientFog']) });
	const all = new DemoReader({ entities: EntityMode.ALL });
	const guarded = new DemoReader({
		entities: EntityMode.gameplayWith((name): name is 'CEnvSky' => name === 'CEnvSky')
	});
	const loose = new DemoReader({ entities: EntityMode.gameplayWith(name => name.startsWith('CEnv')) });

	// Mode-independent members are always there.
	expectType<number>(events.currentTick);
	expectType<unknown[]>(events.players);
	events.on('tickend', tick => expectType<number>(tick));
	void events.parseDemo('demo.dem');

	// NONE: no players, rules or entities.
	// @ts-expect-error needs an entity mode with players
	void events.playerControllers;
	// @ts-expect-error needs an entity mode with game rules
	void events.gameRules;
	// @ts-expect-error NONE stores no entities
	void events.entities;
	events.gameEvents.on('player_death', event => {
		expectType<number>(event.userid);
		// @ts-expect-error player fields need an entity mode with players
		void event.attackerPlayer;
	});

	// GAME_RULES: rules and the rules proxy only.
	expectType<GameRules | null>(rules.gameRules);
	rules.findEntities('CCSGameRulesProxy');
	// @ts-expect-error the rules mode stores no players
	void rules.playerControllers;
	// @ts-expect-error only the rules proxy is stored
	rules.findEntities('CCSPlayerController');

	// GAMEPLAY: players and gameplay classes; map classes are not stored.
	expectType<Player[]>(game.playerControllers);
	game.findEntities('CCSPlayerController');
	game.getEntity(1, 'CWeaponAWP');
	// @ts-expect-error CEnvSky is not stored in this mode
	game.findEntities('CEnvSky');
	game.gameEvents.on('player_death', event => expectType<Player | null | undefined>(event.attackerPlayer));

	// gameplayWith: gameplay plus the listed or guarded classes.
	env.findEntities('CEnvSky');
	env.findEntities('CCSPlayerPawn');
	// @ts-expect-error not listed
	env.findEntities('CPostProcessingVolume');
	guarded.findEntities('CEnvSky');
	// @ts-expect-error not accepted by the guard
	guarded.findEntities('CGradientFog');
	loose.findEntities('CGradientFog');
	all.findEntities('CPostProcessingVolume');

	// Entity slots are typed for stored classes.
	for (const entity of game.entities) {
		if (entity?.className === 'CCSPlayerController' && 'properties' in entity) void entity.properties;
	}

	// Helpers require their class to be stored.
	class Sky extends EntityHelper<'CEnvSky'> {}
	new Sky(env, 1);
	new Sky(all, 1);
	// @ts-expect-error CEnvSky is not stored by GAMEPLAY
	new Sky(game, 1);
	// @ts-expect-error NONE stores nothing
	new Sky(events, 1);

	// Functions over any reader take CoreReader or DemoReader; gameplay functions take GameplayMode.
	const anyReader = (reader: DemoReader) => reader.currentTick;
	const core = (reader: CoreReader) => reader.currentTick;
	const gameplay = (reader: DemoReader<GameplayMode>) => reader.playerControllers;
	for (const reader of [events, rules, game, env, all]) (anyReader(reader), core(reader));
	gameplay(game);
	gameplay(env);
	gameplay(all);
	// @ts-expect-error a rules-only reader has no players
	gameplay(rules);
	// @ts-expect-error DemoReader without a mode exposes the core members only
	anyReader as unknown as (reader: DemoReader) => DemoReader['playerControllers'];

	// instanceof still narrows to the core type.
	const value: unknown = game;
	if (value instanceof DemoReader) expectType<number>(value.currentTick);

	// The browser export follows the same rules.
	const browser = new BrowserReader({ entities: EntityMode.GAMEPLAY });
	expectType<Player[]>(browser.playerControllers);
	// @ts-expect-error needs an entity mode with players
	void new BrowserReader().playerControllers;

	// Options moved to the constructor.
	// @ts-expect-error parseDemo takes only the input
	void game.parseDemo('demo.dem', { entities: EntityMode.ALL });
	// @ts-expect-error numeric v2 modes are gone
	new DemoReader({ entities: 1 });
});
