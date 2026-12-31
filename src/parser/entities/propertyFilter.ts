import type { ClassInfo } from './classInfo.js';

/**
 * Properties the library reads itself: helpers, the equipment tracker, round events and player
 * lookups. The `properties` option always keeps them. Names match like the option's own names, so
 * the ones read from several classes have no class prefix.
 *
 * A property missing here reads as `undefined` in helpers of a reader with the option.
 * `propertyFilter.test.ts` compares this list with the names in the source.
 */
export const LIBRARY_PROPERTIES: readonly string[] = [
	// Equipment tracker: weapons and projectiles of any class
	'm_AttributeManager.m_Item.m_iItemDefinitionIndex',
	'm_hOwnerEntity',
	'm_hThrower',
	'm_bIsIncGrenade',
	'm_nExplodeEffectTickBegin',
	'm_nSmokeEffectTickBegin',
	'CCSPlayerPawn.CCSPlayer_WeaponServices.m_hMyWeapons',
	'CCSPlayerPawn.CCSPlayer_WeaponServices.m_hActiveWeapon',
	'CCSPlayerPawn.CCSPlayer_WeaponServices.m_iAmmo',
	// Player
	'CCSPlayerController.m_iszPlayerName',
	'CCSPlayerController.m_steamID',
	'CCSPlayerController.m_iConnected',
	'CCSPlayerController.m_iTeamNum',
	'CCSPlayerController.m_hPlayerPawn',
	'CCSPlayerController.m_bPawnIsAlive',
	'CCSPlayerController.CCSPlayerController_InGameMoneyServices.m_iAccount',
	'CCSPlayerController.CCSPlayerController_InGameMoneyServices.m_iTotalCashSpent',
	'CCSPlayerController.CCSPlayerController_InGameMoneyServices.m_iCashSpentThisRound',
	'CCSPlayerController.CCSPlayerController_ActionTrackingServices.m_matchStats.m_iKills',
	'CCSPlayerController.CCSPlayerController_ActionTrackingServices.m_matchStats.m_iDeaths',
	'CCSPlayerController.CCSPlayerController_ActionTrackingServices.m_matchStats.m_iAssists',
	'CCSPlayerController.CCSPlayerController_ActionTrackingServices.m_matchStats.m_iDamage',
	'CCSPlayerController.CCSPlayerController_ActionTrackingServices.m_matchStats.m_iHeadShotKills',
	'CCSPlayerController.CCSPlayerController_ActionTrackingServices.m_matchStats.m_iUtilityDamage',
	'CCSPlayerController.CCSPlayerController_ActionTrackingServices.m_matchStats.m_iEnemiesFlashed',
	'CCSPlayerController.CCSPlayerController_ActionTrackingServices.m_matchStats.m_iEnemy3Ks',
	'CCSPlayerController.CCSPlayerController_ActionTrackingServices.m_matchStats.m_iEnemy4Ks',
	'CCSPlayerController.CCSPlayerController_ActionTrackingServices.m_matchStats.m_iEnemy5Ks',
	'CCSPlayerController.CCSPlayerController_ActionTrackingServices.m_matchStats.m_iObjective',
	'CCSPlayerController.CCSPlayerController_ActionTrackingServices.m_perRoundStats',
	'CCSPlayerController.m_iMVPs',
	'CCSPlayerController.m_iScore',
	'CCSPlayerController.m_iPing',
	'CCSPlayerController.m_iCompTeammateColor',
	'CCSPlayerController.m_szClan',
	// PlayerPawn
	'CCSPlayerPawn.CBodyComponentBaseAnimGraph.m_skeletonInstance.m_vecOrigin.m_cellX',
	'CCSPlayerPawn.CBodyComponentBaseAnimGraph.m_skeletonInstance.m_vecOrigin.m_cellY',
	'CCSPlayerPawn.CBodyComponentBaseAnimGraph.m_skeletonInstance.m_vecOrigin.m_cellZ',
	'CCSPlayerPawn.CBodyComponentBaseAnimGraph.m_skeletonInstance.m_vecOrigin.m_vecX',
	'CCSPlayerPawn.CBodyComponentBaseAnimGraph.m_skeletonInstance.m_vecOrigin.m_vecY',
	'CCSPlayerPawn.CBodyComponentBaseAnimGraph.m_skeletonInstance.m_vecOrigin.m_vecZ',
	'CCSPlayerPawn.m_iHealth',
	'CCSPlayerPawn.m_iMaxHealth',
	'CCSPlayerPawn.m_ArmorValue',
	'CCSPlayerPawn.m_lifeState',
	'CCSPlayerPawn.CCSPlayer_ItemServices.m_bHasDefuser',
	'CCSPlayerPawn.CCSPlayer_ItemServices.m_bHasHelmet',
	'CCSPlayerPawn.m_bIsScoped',
	'CCSPlayerPawn.m_bIsWalking',
	'CCSPlayerPawn.m_bIsDefusing',
	'CCSPlayerPawn.m_angEyeAngles',
	'CCSPlayerPawn.m_fFlags',
	'CCSPlayerPawn.m_hController',
	// Team
	'CCSTeam.m_iTeamNum',
	'CCSTeam.m_szTeamname',
	'CCSTeam.m_szClanTeamname',
	'CCSTeam.m_iScore',
	'CCSTeam.m_scoreFirstHalf',
	'CCSTeam.m_scoreSecondHalf',
	// SmokeHelper
	'CSmokeGrenadeProjectile.m_vSmokeDetonationPos',
	'CSmokeGrenadeProjectile.m_VoxelFrameData',
	'CSmokeGrenadeProjectile.m_nVoxelFrameDataSize',
	// GameRules
	'CCSGameRulesProxy.CCSGameRules.m_bWarmupPeriod',
	'CCSGameRulesProxy.CCSGameRules.m_bFreezePeriod',
	'CCSGameRulesProxy.CCSGameRules.m_bGamePaused',
	'CCSGameRulesProxy.CCSGameRules.m_bTerroristTimeOutActive',
	'CCSGameRulesProxy.CCSGameRules.m_bCTTimeOutActive',
	'CCSGameRulesProxy.CCSGameRules.m_totalRoundsPlayed',
	'CCSGameRulesProxy.CCSGameRules.m_gamePhase',
	'CCSGameRulesProxy.CCSGameRules.m_iRoundTime',
	'CCSGameRulesProxy.CCSGameRules.m_fRoundStartTime',
	'CCSGameRulesProxy.CCSGameRules.m_flTerroristTimeOutRemaining',
	'CCSGameRulesProxy.CCSGameRules.m_flCTTimeOutRemaining',
	// Round events
	'CCSGameRulesProxy.CCSGameRules.m_nRoundEndCount',
	'CCSGameRulesProxy.CCSGameRules.m_nRoundStartCount',
	'CCSGameRulesProxy.CCSGameRules.m_iRoundEndWinnerTeam',
	'CCSGameRulesProxy.CCSGameRules.m_eRoundEndReason',
	'CCSGameRulesProxy.CCSGameRules.m_sRoundEndMessage',
	'CCSGameRulesProxy.CCSGameRules.m_iRoundEndLegacy',
	'CCSGameRulesProxy.CCSGameRules.m_iRoundEndPlayerCount',
	'CCSGameRulesProxy.CCSGameRules.m_bRoundEndNoMusic'
];

/** Whether a property is stored; takes its name in `entity.properties`. */
export type PropertyFilter = (name: string) => boolean;

/** Whether `names` has the property name or a dotted suffix of it (`Class.a.b`, `a.b` or `b`). */
const findName = (names: ReadonlySet<string>, property: string): string | undefined => {
	for (let start = 0; ;) {
		const name = start === 0 ? property : property.slice(start);
		if (names.has(name)) return name;
		const dot = property.indexOf('.', start);
		if (dot === -1) return undefined;
		start = dot + 1;
	}
};

/** The filter for the `properties` option, or null to store every property. */
export const createPropertyFilter = (selected: readonly string[] | undefined): PropertyFilter | null => {
	if (selected === undefined) return null;
	const names = new Set([...LIBRARY_PROPERTIES, ...selected]);
	return property => findName(names, property) !== undefined;
};

/** Throw when no class of the demo has one of the selected properties: a misspelled name would only read as `undefined`. */
export const assertPropertiesExist = (selected: readonly string[], { propInfoById }: ClassInfo): void => {
	const missing = new Set(selected);
	for (const info of propInfoById) {
		if (missing.size === 0) return;
		if (info === undefined) continue;
		const property = info.containerKey ?? info.name;
		// One property can match several names, such as `m_iHealth` and `CCSPlayerPawn.m_iHealth`.
		for (let name = findName(missing, property); name !== undefined; name = findName(missing, property))
			missing.delete(name);
	}
	if (missing.size > 0) throw new Error(`properties: no entity class in this demo has ${[...missing].join(', ')}`);
};
