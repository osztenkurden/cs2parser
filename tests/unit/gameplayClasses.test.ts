import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import snapshot from '../../src/generated/serializerSnapshot.json';
import type { GameplayClassName, KnownClassName } from '../../src/generated/entityTypes.js';
import {
	GAMEPLAY_CLASS_NAMES,
	gameplayClassesFromPropNames,
	isGameplayClass
} from '../../src/parser/entities/gameplayClasses.js';
import { DemoReader, EntityMode } from '../../src/index.js';

const entities = snapshot.entities as Record<string, { serializers: string[]; ownFields: Record<string, string> }>;
const fromSnapshot = Object.keys(entities)
	.filter(name => isGameplayClass(name, Object.keys(entities[name]!.ownFields)))
	.sort();

/** The members of the generated `GameplayClassName` union, read from the generated source. */
const generated = () => {
	const source = readFileSync(new URL('../../src/generated/entityTypes.ts', import.meta.url), 'utf8');
	const union = /export type GameplayClassName =([^;]*);/.exec(source)?.[1] ?? '';
	return [...union.matchAll(/"([^"]+)"/g)].map(match => match[1]!).sort();
};

// Compile-time: the gameplay union is a subset of the known classes.
const _subset: KnownClassName = '' as GameplayClassName;
void _subset;

describe('gameplay class definition', () => {
	test('the generated GameplayClassName union matches the runtime definition on the snapshot', () => {
		expect(generated()).toEqual(fromSnapshot);
	});

	test('prop-name detection matches own-field detection and ignores nested serializers', () => {
		const props: string[] = [];
		for (const [name, entity] of Object.entries(entities)) {
			for (const field of Object.keys(entity.ownFields)) props.push(`${name}.${field}`);
			// Nested serializer fields carry the serializer prefix; markers there must not count.
			for (const serializer of entity.serializers) props.push(`${name}.${serializer}.m_hThrower`);
		}
		expect([...gameplayClassesFromPropNames(Object.keys(entities), props)].sort()).toEqual(fromSnapshot);
	});

	test('stores players, weapons and projectiles, not stray name matches', () => {
		for (const name of GAMEPLAY_CLASS_NAMES) expect(fromSnapshot).toContain(name);
		for (const name of ['CAK47', 'CKnife', 'CC4', 'CWeaponTaser', 'CItem_Healthshot', 'CSmokeGrenadeProjectile'])
			expect(fromSnapshot).toContain(name);
		for (const name of [
			'CFogController',
			'CVoteController',
			'CPlayerPing',
			'CPlayerVisibility',
			'CChicken',
			'CEconWearable',
			'CCSGO_TeamIntroTerroristPosition',
			'CEnvSky'
		])
			expect(fromSnapshot).not.toContain(name);
	});
});

const demoPath = process.env.CS2_DEMO_PATH ?? 'tests/fixtures/demo.dem';

describe.skipIf(!existsSync(demoPath))('gameplay classes on a real demo', () => {
	test('GAMEPLAY stores properties only for gameplay classes and gameplayWith adds the listed ones', async () => {
		const gameplay = new Set(generated());
		const stored = async (reader: DemoReader<typeof EntityMode.ALL>) => {
			const classes = new Set<string>();
			reader.on('tickend', () => {
				for (const entity of reader.entities)
					if (entity && Object.keys(entity.properties).length > 0) classes.add(entity.className);
			});
			await reader.parseDemo(demoPath);
			return classes;
		};
		const asAll = (reader: object) => reader as unknown as DemoReader<typeof EntityMode.ALL>;
		const game = await stored(asAll(new DemoReader({ entities: EntityMode.GAMEPLAY })));
		for (const name of game) expect(gameplay.has(name)).toBe(true);
		expect(game.has('CCSPlayerController')).toBe(true);
		const withSky = await stored(asAll(new DemoReader({ entities: EntityMode.gameplayWith(['CEnvSky']) })));
		expect([...withSky].sort()).toEqual([...game, 'CEnvSky'].sort());
	}, 300000);
});
