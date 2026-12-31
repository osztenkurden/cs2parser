import { beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
	DemoReader,
	EntityHelper,
	EntityMode,
	fileDemoSource,
	type GameplayMode,
	type ReaderOptions
} from '../../src/index.js';
import { createPropertyFilter } from '../../src/parser/entities/propertyFilter.js';
import { oneTick, pausedParser } from '../helpers/pausedParser.js';

const demoPath = process.env.CS2_DEMO_PATH ?? 'tests/fixtures/demo.dem';
const LIMIT_TICK = 30000;
/** A scalar of one class, a scalar of many, a typed array and a vector of structs. */
const PROPERTIES = [
	'CCSPlayerPawn.m_szLastPlaceName',
	'm_iClip1',
	'm_vecVelocity.m_vecX',
	'CCSGameRulesProxy.CCSGameRules.m_iMatchStats_RoundResults',
	'CInferno.m_firePositions'
];
const stores = createPropertyFilter(PROPERTIES)!;

/** Helpers become ids, so values compare without following their back-references. */
const plain = (value: unknown): unknown => {
	if (value instanceof EntityHelper) return `${value.constructor.name} ${value.entityId}`;
	if (typeof value === 'bigint') return `${value}n`;
	if (ArrayBuffer.isView(value)) return [value.constructor.name, ...(value as unknown as number[])].map(plain);
	if (Array.isArray(value)) return value.map(plain);
	if (value && typeof value === 'object')
		return Object.fromEntries(
			Object.keys(value)
				.sort()
				.map(key => [key, plain((value as Record<string, unknown>)[key])])
		);
	return value;
};
const hash = (value: unknown) =>
	createHash('sha256')
		.update(JSON.stringify(plain(value))!)
		.digest('hex');

/** Every getter of a helper except its raw entity: new getters are covered without a change here. */
const getters = (helper: EntityHelper<any, any>) =>
	Object.entries(Object.getOwnPropertyDescriptors(Object.getPrototypeOf(helper)))
		.filter(([, descriptor]) => descriptor.get)
		.map(([name, descriptor]) => [name, descriptor.get!.call(helper)]);

const helperState = (reader: DemoReader<GameplayMode>) => {
	const players = reader.playerControllers;
	const helpers = [...players, ...players.map(p => p.pawn), ...reader.teams, ...reader.smokes, reader.gameRules];
	return helpers.flatMap(helper => (helper ? [[plain(helper), getters(helper)]] : []));
};
/** Stored properties, without the ones the option leaves out. */
const propertyState = (reader: DemoReader<GameplayMode>) =>
	reader.entities.flatMap((entity, id) =>
		entity
			? [
					[
						id,
						entity.className,
						Object.entries(entity.properties)
							.filter(([name]) => stores(name))
							.sort()
					]
				]
			: []
	);
const state = (reader: DemoReader<GameplayMode>) => ({
	helpers: hash(helperState(reader)),
	properties: hash(propertyState(reader))
});

const parse = async (options: Omit<ReaderOptions, 'entities'>) => {
	const reader: DemoReader<GameplayMode> = new DemoReader({ entities: EntityMode.GAMEPLAY, ...options });
	const states: ({ tick: number } & ReturnType<typeof state>)[] = [];
	const events: string[] = [];
	const unlisted = new Set<string>();
	reader.on('tickend', tick => {
		if (tick % 500 === 0) {
			states.push({ tick, ...state(reader) });
			for (const entity of reader.entities)
				for (const name in entity?.properties) if (!stores(name)) unlisted.add(name);
		}
		if (tick >= LIMIT_TICK) reader.cancel();
	});
	reader.gameEvents.on('gameEvent', (name, event) => events.push(`${reader.currentTick} ${name} ${hash(event)}`));
	expect(await reader.parseDemo(demoPath)).toEqual({ status: 'cancelled' });
	return { states, events, unlisted };
};

describe.skipIf(!existsSync(demoPath))('properties option on a real demo', () => {
	let full: Awaited<ReturnType<typeof parse>>;
	beforeAll(async () => {
		full = await parse({});
		expect(full.states.length).toBeGreaterThan(10);
		expect(full.unlisted.size).toBeGreaterThan(100);
	});

	test.each([false, true])(
		'stores the listed properties and leaves helpers and events as they are (pipeline=%s)',
		async pipeline => {
			const some = await parse({ properties: PROPERTIES, pipeline });
			expect([...some.unlisted]).toEqual([]);
			expect(some.states).toEqual(full.states);
			expect(some.events).toEqual(full.events);
		},
		300000
	);

	test('stays in effect after seeking forward and back', async () => {
		const { reader, parsing } = await pausedParser(await fileDemoSource(demoPath), { properties: PROPERTIES });
		for (const target of [20000, 5000]) {
			expect(await reader.seekTo(target)).toEqual({ status: 'complete', tick: target });
			const tick = await oneTick(reader);
			expect({ tick, ...state(reader) }).toEqual(full.states.find(entry => entry.tick === tick)!);
			for (const entity of reader.entities)
				expect(Object.keys(entity?.properties ?? {}).filter(name => !stores(name))).toEqual([]);
		}
		reader.cancel();
		await parsing;
	}, 300000);

	test('GAME_RULES: round events and rules need nothing listed', async () => {
		const rounds = async (options: ReaderOptions) => {
			const reader = new DemoReader({ ...options, entities: EntityMode.GAME_RULES });
			const log: unknown[] = [];
			for (const name of ['round_start', 'round_end'] as const)
				reader.gameEvents.on(name, event =>
					log.push([reader.currentTick, name, plain(event), getters(reader.gameRules!)])
				);
			await reader.parseDemo(demoPath);
			return log;
		};
		const [every, some] = await Promise.all([rounds({}), rounds({ properties: [] })]);
		expect(every.length).toBeGreaterThan(10);
		expect(some).toEqual(every);
	}, 300000);
});
