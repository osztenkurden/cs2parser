import { describe, expect, test } from 'bun:test';
import { EquipmentTracker, type InventorySnapshot } from '../../src/helpers/equipment.js';
import type { Player } from '../../src/helpers/player.js';
import type { BaseDemoReader } from '../../src/parser/base.js';

const tracker = () => new EquipmentTracker({ _onInternal() {} } as unknown as BaseDemoReader);
const player = (pawnEntityId: number) => ({ pawnEntityId }) as Player;
const item = { itemId: '1', handle: 1, entityId: 1, className: 'CAK47', defindex: 7, name: 'ak47', quantity: 1 };
const snapshot = (): InventorySnapshot => {
	const items = [{ ...item }, { ...item, itemId: '2', handle: 2, entityId: 2, name: 'knife', defindex: 42 }];
	return { pawnHandle: 5, items, activeItem: items[0]! };
};

describe('Player.inventory snapshots', () => {
	test('every read returns the same frozen object instead of a copy', () => {
		const equipment = tracker();
		equipment.state.inventories.set(5, snapshot());
		const first = equipment.getInventory(player(5))!;
		expect(equipment.getInventory(player(5))).toBe(first);
		expect(Object.isFrozen(first)).toBe(true);
		expect(Object.isFrozen(first.items)).toBe(true);
		expect(first.items.every(entry => Object.isFrozen(entry))).toBe(true);
		expect(first.activeItem).toBe(first.items[0]!);
		expect(() => {
			(first.items as InventorySnapshot['items'][number][]).push(item);
		}).toThrow();
	});

	test('a snapshot restored by seeking is frozen when read', () => {
		const equipment = tracker();
		equipment.state.inventories.set(5, snapshot());
		equipment.getInventory(player(5));
		equipment.state = structuredClone(equipment.state);
		const restored = equipment.getInventory(player(5))!;
		expect(Object.isFrozen(restored)).toBe(true);
		expect(Object.isFrozen(restored.activeItem)).toBe(true);
		expect(restored.activeItem).toBe(restored.items[0]!);
	});

	test('a pawn without a snapshot has no inventory', () => {
		expect(tracker().getInventory(player(9))).toBeNull();
	});
});
