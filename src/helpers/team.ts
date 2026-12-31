import type { BaseDemoReader as DemoReader } from '../parser/base.js';
import type { Player } from './player.js';
import { EntityHelper, type HelperReader } from './entityHelper.js';
import type { HelperEntities } from '../parser/readerTypes.js';

export const TeamNumber = {
	Unassigned: 0,
	Spectators: 1,
	Terrorists: 2,
	CounterTerrorists: 3
} as const;

export type TeamNumber = (typeof TeamNumber)[keyof typeof TeamNumber];

export class Team<E extends HelperEntities = HelperEntities> extends EntityHelper<'CCSTeam', E['CCSTeam']> {
	constructor(parser: HelperReader<'CCSTeam'>, entityId: number) {
		super(parser, entityId);
	}

	get teamNumber(): TeamNumber {
		return (this.prop('CCSTeam.m_iTeamNum') ?? TeamNumber.Unassigned) as TeamNumber;
	}

	get teamName(): string {
		return this.prop('CCSTeam.m_szTeamname') ?? '';
	}

	get clanName(): string {
		return this.prop('CCSTeam.m_szClanTeamname') ?? '';
	}

	get score(): number {
		return this.prop('CCSTeam.m_iScore') ?? 0;
	}

	get scoreFirstHalf(): number {
		return this.prop('CCSTeam.m_scoreFirstHalf') ?? 0;
	}

	get scoreSecondHalf(): number {
		return this.prop('CCSTeam.m_scoreSecondHalf') ?? 0;
	}

	get members(): Player<E>[] {
		const num = this.teamNumber;
		const players: Player<any>[] = this._parser.playerControllers;
		return players.filter(p => p.teamNumber === num);
	}
}
