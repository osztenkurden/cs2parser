import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { DemoReader, EntityMode } from '../../src/index.js';
import type { ClassInfo } from '../../src/parser/entities/classInfo.js';
import type { PropInfo } from '../../src/parser/entities/constructorFields.js';
import { assertPropertiesExist, createPropertyFilter } from '../../src/parser/entities/propertyFilter.js';
import { checkpointDemo } from '../helpers/checkpointDemo.js';

const source = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
const matches = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(match => match[1]!);

describe('property filter', () => {
	test('a name selects a property or a dotted suffix of it', () => {
		const stores = createPropertyFilter([
			'CCSPlayerPawn.m_szLastPlaceName',
			'm_bInReload',
			'm_Item.m_iEntityLevel'
		])!;
		expect(stores('CCSPlayerPawn.m_szLastPlaceName')).toBe(true);
		expect(stores('COther.m_szLastPlaceName')).toBe(false);
		expect(stores('CAK47.m_bInReload')).toBe(true);
		expect(stores('CWeaponAWP.CNested.m_bInReload')).toBe(true);
		expect(stores('CAK47.m_bInReloadX')).toBe(false);
		expect(stores('CAK47.xm_bInReload')).toBe(false);
		expect(stores('CAK47.m_AttributeManager.m_Item.m_iEntityLevel')).toBe(true);
		expect(stores('CAK47.m_iEntityLevel')).toBe(false);
		expect(createPropertyFilter(undefined)).toBeNull();
	});

	test('keeps every property the library reads', () => {
		const stores = createPropertyFilter([])!;
		const helpers = readdirSync(new URL('../../src/helpers', import.meta.url)).map(file => `helpers/${file}`);
		const read = [...helpers, 'parser/base.ts', 'parser/descriptors/gameEventEmitter.ts'].flatMap(file =>
			matches(source(file), /'([A-Z]\w*\.[\w.]*m_\w+)'/g)
		);
		// The equipment tracker builds names from a class name or the weapon services prefix.
		const equipment = source('helpers/equipment.ts');
		read.push(
			...matches(equipment, /services \+ '([\w.]+)'/g).map(
				name => `CCSPlayerPawn.CCSPlayer_WeaponServices.${name}`
			),
			...matches(equipment, /this\.prop\([^,()]+, '([\w.]+)'\)/g).map(name => `CAnyClass.${name}`)
		);
		// Guards the patterns above: they find names in every file that reads properties.
		for (const name of [
			'CCSPlayerController.m_steamID',
			'CCSPlayerPawn.m_iHealth',
			'CCSTeam.m_iScore',
			'CSmokeGrenadeProjectile.m_VoxelFrameData',
			'CCSGameRulesProxy.CCSGameRules.m_gamePhase',
			'CCSGameRulesProxy.CCSGameRules.m_nRoundEndCount',
			'CCSPlayerPawn.CCSPlayer_WeaponServices.m_iAmmo',
			'CAnyClass.m_hThrower'
		])
			expect(read).toContain(name);
		expect(read.filter(name => !stores(name))).toEqual([]);
	});

	test('names every selected property the demo lacks', () => {
		const info = (name: string, containerKey?: string) => ({ name, containerKey }) as PropInfo;
		const classInfo = {
			propInfoById: [
				info('CCSPlayerPawn.m_iHealth'),
				undefined,
				info('CAK47.m_vec.m_x', 'CAK47.m_vec'),
				info('CAK47.m_iClip1')
			]
		} as ClassInfo;
		assertPropertiesExist(['CCSPlayerPawn.m_iHealth', 'm_iHealth', 'm_vec', 'm_iClip1'], classInfo);
		assertPropertiesExist([], classInfo);
		expect(() => assertPropertiesExist(['m_iHealth', 'm_iHelath', 'CAK47.m_iHealth'], classInfo)).toThrow(
			'properties: no entity class in this demo has m_iHelath, CAK47.m_iHealth'
		);
	});
});

describe('properties option', () => {
	test('must be an array of names, and is copied', () => {
		for (const bad of ['m_iHealth', null, {}, [''], [1], new Set(['m_iHealth'])])
			expect(() => new DemoReader({ properties: bad as never })).toThrow(TypeError);
		const list = ['m_iHealth'];
		const reader = new DemoReader({ entities: EntityMode.GAMEPLAY, properties: list });
		list.push('m_iClip1');
		expect(reader._sessionOptions.properties).toEqual(['m_iHealth']);
	});

	test('a name no class has fails the parse, except when no entities are stored', async () => {
		const properties = ['m_iHelath'];
		await expect(
			new DemoReader({ entities: EntityMode.GAMEPLAY, properties }).parseDemo(checkpointDemo())
		).rejects.toThrow('properties: no entity class in this demo has m_iHelath');
		expect(await new DemoReader({ properties }).parseDemo(checkpointDemo())).toEqual({ status: 'complete' });
	});
});
