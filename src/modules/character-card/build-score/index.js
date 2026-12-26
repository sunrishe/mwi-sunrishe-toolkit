import {buildScoreEnhancementMethods, buildScoreLegacyCalculators} from './legacy.js';
import {buildScoreNewCalculators, buildScoreV26EnhancementMethods} from './v26.js';
// build-score-service
export class BuildScoreService {
  constructor(ctx, marketService) {
    this.ctx = ctx;
    this.marketService = marketService;
    this.marketPromise = null;
    this.assetValuationMarketSnapshot = null;
    this.scoreCache = new WeakMap();
    this.scoreCacheVersion = 0;
    this.scoreInputFields = new Set([
      '*', 'character', 'characterSkills', 'characterAbilities', 'characterItems',
      'characterHouseRoomMap', 'combatUnit', 'characterGuildBuffMap', 'guild', 'mooPassActionTypeBuffsMap',
      'communityActionTypeBuffsMap', 'houseActionTypeBuffsMap', 'guildActionTypeBuffsMap', 'achievementActionTypeBuffsMap', 'consumableActionTypeBuffsMap',
      'equipmentActionTypeBuffsMap', 'personalActionTypeBuffsMap', 'equipmentTaskActionBuffs', 'characterQuests', 'actionTypeDrinkSlotsMap'
    ]);
    // 仅缓存与装备 HRID、市场价格无关的强化期望值，供相同强化参数的装备共用。
    this.enhancementExpectationCache = new Map();
    // v26 强化流表缓存：同一目标等级与成功加成只构建一次，供多件装备共用。
    this.v26FlowTableCache = new Map();
    // v26 获取成本链索引缓存：同一客户端数据只构建一次动作产出索引与商店奖励索引。
    this.v26ActionOutputIndexSource = null;
    this.v26ActionOutputIndexes = null;
    this.v26ShopRewardIndexSource = null;
    this.v26ShopRewardIndex = null;
    this.v26GuildCreditHridsSource = null;
    this.v26GuildCreditHridsCache = null;
    this.enhancementSuccessRates = Object.freeze([
      50, 45, 45, 40, 40,
      40, 35, 35, 35, 35,
      30, 30, 30, 30, 30,
      30, 30, 30, 30, 30
    ]);
    this.phiMirrorFibonacci = Object.freeze([
      0, 1, 1, 2, 3,
      5, 8, 13, 21, 34,
      55, 89, 144, 233, 377,
      610, 987, 1597, 2584, 4181
    ]);
    this.inputDefaults = {
      enhancingLevel: 125,
      laboratoryLevel: 6,
      enhancerBonus: 5.42,
      gloveBonus: 12.9,
      teaEnhancing: false,
      teaSuperEnhancing: false,
      teaUltraEnhancing: true,
      teaBlessed: true,
      priceAskBidRatio: 1
    };
    Object.assign(
      this,
      buildScoreLegacyCalculators,
      buildScoreEnhancementMethods,
      buildScoreV26EnhancementMethods,
      buildScoreNewCalculators
    );
  }

  calculate(cardData, useNewBuildScore = true) {
    const {i18n} = this.ctx;
    if (!cardData || typeof cardData !== 'object') return Promise.reject(new Error(i18n.t('invalidCharacterCardData')));
    const mode = Boolean(useNewBuildScore);
    const cached = this.scoreCache.get(cardData);
    if (cached && cached.mode === mode && cached.version === this.scoreCacheVersion) return cached.promise;
    const promise = this._calculate(cardData, mode);
    this.scoreCache.set(cardData, {mode, promise, version: this.scoreCacheVersion});
    return promise;
  }

  invalidateScoreCache() {
    this.scoreCacheVersion += 1;
  }

  isScoreInputField(field) {
    return this.scoreInputFields.has(field);
  }

  async _calculate(cardData, useNewBuildScore) {
    const {DataHub, i18n} = this.ctx;
    DataHub.initClientDataFromCache();
    const clientData = DataHub.clientData.raw;
    if (!clientData?.itemDetailMap || !clientData?.houseRoomDetailMap || !clientData?.levelExperienceTable) {
      throw new Error(i18n.t('clientDataUnavailable'));
    }
    if (!this.marketPromise) {
      this.marketPromise = this.marketService.load().catch((error) => {
        this.marketPromise = null;
        throw error;
      });
    }
    await this.marketPromise;

    const equipmentHidden = cardData.hideWearableItems || cardData.dataAvailability?.equipment === false;
    if (useNewBuildScore) {
      return this._calculateNew(cardData, clientData, equipmentHidden);
    }
    return this._calculateLegacy(cardData, clientData, equipmentHidden);
  }

  // 单物品评分：装备/技能/房屋各自的分值（折算到 M）；着装评分口径附带神龛逐项明细
  // （每个已激活公会增益一行），战力打造分不计神龛。
  // 勾选着装评分用 v26 口径，未勾选用 v25 战力打造分口径；供名片物品悬浮提示与评分明细浮层使用。
  // 需在 calculate() 成功后调用（此时客户端字典与市场行情已就绪）。
  calculateItemScores(cardData, useNewBuildScore = true) {
    if (!cardData || typeof cardData !== 'object') return null;
    const {DataHub} = this.ctx;
    const clientData = DataHub.clientData.raw;
    if (!clientData?.itemDetailMap || !clientData?.houseRoomDetailMap || !clientData?.levelExperienceTable) {
      return null;
    }
    return useNewBuildScore
      ? {
          ...this._calculateNewItemScores(cardData, clientData),
          shrines: this._calculateV26ShrineDetails(cardData, clientData)
        }
      : {...this._calculateLegacyItemScores(cardData, clientData), shrines: {battle: [], skilling: []}};
  }

  _calculateLegacy(cardData, clientData, equipmentHidden) {
    const houseScore = this._calculateHouseScore(cardData, clientData);
    if (equipmentHidden) {
      return {total: houseScore, house: houseScore, ability: 0, equipment: 0, equipmentHidden: true, newVersion: false};
    }
    const abilityScore = this._calculateAbilityScore(cardData, clientData);
    const equipmentScore = this._calculateEquipmentScore(cardData, clientData);
    return {
      total: houseScore + abilityScore + equipmentScore,
      house: houseScore,
      ability: abilityScore,
      equipment: equipmentScore,
      equipmentHidden: false,
      newVersion: false
    };
  }

  // 与 MWITools createScoreResult 一致：返回战斗/生活两套分数。
  // 战斗分 = 战斗房屋 + 技能 + 战斗装备 + 战斗神龛；生活分 = 生活房屋 + 工具 + 生活装备 + 生活神龛。
  // 评分技能只认当前已装备技能：适配器给出的显式 equippedAbilities（含空数组）优先；
  // 缺该字段的旧数据才从 abilities 里按 slotNumber 兜底。
  _getScoreAbilities(cardData) {
    const allAbilities = Array.isArray(cardData?.abilities) ? cardData.abilities : [];
    if (Array.isArray(cardData?.equippedAbilities)) return cardData.equippedAbilities;
    const slotted = allAbilities.filter((ability) => Number(ability.slotNumber) > 0);
    return slotted.length ? slotted : allAbilities;
  }

  _calculateNew(cardData, clientData, equipmentHidden) {
    // 获取成本链上下文：单次评分内共享结果缓存并做循环检测，与 MWITools 的 context 语义一致。
    const valuationContext = {cache: new Map(), visited: new Set()};
    const houseScores = this._calculateHouseScores(cardData, clientData);
    // 公会神龛分（MWITools v26.4.14 起计入）：按个人增益等级累加，不可估值组不计入。
    const shrineScores = this._v26GuildShrineScores(cardData, clientData, valuationContext);
    // MWITools 自身名片读取 combatUnit.combatAbilities，资料名片读取 equippedAbilities；
    // 两者都只包含当前已装备技能。适配器提供显式字段后不得再回退到全部已学技能。
    const scoreAbilities = this._getScoreAbilities(cardData);
    // 装备隐藏时与 v26 一致：技能分与装备分都归零，房屋与神龛仍计入。
    const abilityScore = equipmentHidden ? 0 : this._calculateNewAbilityScore(scoreAbilities, clientData);
    const gearScores = equipmentHidden
      ? {combatEquipment: 0, skillingTools: 0, skillingEquipment: 0}
      : this._calculateGearScores(cardData, clientData, valuationContext);
    const battle = {
      house: houseScores.combat,
      abilities: abilityScore,
      equipment: gearScores.combatEquipment,
      shrine: shrineScores.battle
    };
    battle.total =
      battle.house + battle.abilities + battle.equipment + (Number.isFinite(battle.shrine) ? battle.shrine : 0);
    const skilling = {
      house: houseScores.skilling,
      tools: gearScores.skillingTools,
      equipment: gearScores.skillingEquipment,
      shrine: shrineScores.skilling,
      available: !equipmentHidden
    };
    skilling.total =
      skilling.house + skilling.tools + skilling.equipment + (Number.isFinite(skilling.shrine) ? skilling.shrine : 0);
    return {
      battle,
      skilling,
      equipmentHidden,
      newVersion: true
    };
  }
}
