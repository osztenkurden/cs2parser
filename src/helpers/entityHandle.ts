// Source 2 entity handles keep the entity index in their 14 low bits and a serial above it.
const INDEX_MASK = 0x3fff;

/**
 * The entity ID (index) an entity handle points at, or `null` for an invalid handle such as
 * `0xFFFFFF` or an event's `-1`. The serial bits are ignored, so the entity may since have been replaced.
 */
export function entityIdFromHandle(handle: number): number | null {
	const id = handle & INDEX_MASK;
	return id === INDEX_MASK ? null : id;
}
