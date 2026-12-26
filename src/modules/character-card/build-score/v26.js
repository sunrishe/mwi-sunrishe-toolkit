// build-score-v26（MWITools v26 起的“着装评分”算法，与 legacy.js 战力打造分并行可选）
// 对应参考：references/legacy-scripts/MWITools/MWITools_v26.4.28.js（src/features/build-score.js + calculateEnhancementPlan）
export const buildScoreV26EnhancementMethods = {
  v26MaxAcquisitionDepth: 12,
  v26ShopCurrencyHrids: Object.freeze([
    '/items/chimerical_token', '/items/sinister_token', '/items/enchanted_token', '/items/pirate_token', '/items/task_token',
    '/items/labyrinth_token', '/items/constellation_token'
  ]),
  // v26 ENHANCEMENT_PROFILE：强化模拟按 MWITools v26.4.28 顶配预设（148 级、房屋 8 级、星辰强化工具 +18、三件套 +10、幸运披风 +5、超强化茶 8 级）。
  v26EnhancementProfile: Object.freeze({
    playerLevel: 148,
    houseLevel: 8,
    tool: {hrid: '/items/celestial_enhancer', enhancementLevel: 18},
    top: {hrid: '/items/enhancers_top', enhancementLevel: 10},
    bottoms: {hrid: '/items/enhancers_bottoms', enhancementLevel: 10},
    gloves: {hrid: '/items/enchanted_gloves', enhancementLevel: 10},
    cape: {hrid: '/items/chance_cape_refined', enhancementLevel: 5},
    ultraTeaLevel: 8,
    ultraTeaSpeed: 0.06,
    blessedChance: 0.01,
    houseSpeedPerLevel: 0.01,
    houseSuccessPerLevel: 5e-4,
    baseActionSeconds: 12,
    teaDurationSeconds: 300
  }),
  v26DefaultBonusMultipliers: Object.freeze([
    0, 1, 2.1, 3.3, 4.6,
    6, 7.5, 9.1, 10.8, 12.6,
    14.5, 16.7, 19.2, 22, 25.1,
    28.5, 32.2, 36.2, 40.5, 45.1,
    50
  ]),
  v26EnhancementBonuses: Object.freeze([
    0, 0.02, 0.042, 0.066, 0.092,
    0.12, 0.15, 0.182, 0.216, 0.255,
    0.29, 0.33, 0.372, 0.416, 0.462,
    0.51, 0.56, 0.612, 0.666, 0.722,
    0.78
  ]),
  v26ActionTypeBuffSourceKeys: Object.freeze([
    'mooPassActionTypeBuffsMap', 'communityActionTypeBuffsMap', 'houseActionTypeBuffsMap', 'guildActionTypeBuffsMap', 'achievementActionTypeBuffsMap',
    'consumableActionTypeBuffsMap', 'equipmentActionTypeBuffsMap', 'personalActionTypeBuffsMap'
  ]),
  // v26 保护物品允许候选：基础物品、官方保护物品、保护之镜中取最便宜。
  _v26ProtectionCandidates(itemHrid, clientData) {
    const itemDetail = clientData.itemDetailMap?.[itemHrid];
    return itemDetail?.protectionItemHrids == null ? [
          itemHrid, '/items/mirror_of_protection'
        ] : [
          itemHrid, '/items/mirror_of_protection', ...itemDetail.protectionItemHrids
        ];
  },

  // 官方强化成功率表（v26 用 initData_enhancementLevelSuccessRateTable，缺失时回退内置表）。
  _v26SuccessRates(clientData) {
    const official = clientData.enhancementLevelSuccessRateTable;
    if (Array.isArray(official) && official.length) return official.map(Number);
    return this.enhancementSuccessRates.map((rate) => rate / 100);
  },

  _v26SuccessRateAt(table, level) {
    const value = Number(table[level] ?? table[table.length - 1]);
    if (!Number.isFinite(value)) return 0;
    return value > 1 ? value / 100 : value;
  },

  _v26NormalizedTable(source, fallback) {
    if (!source) return fallback;
    const values = Array.isArray(source)
      ? source
      : Object.keys(source)
          .sort((left, right) => Number(left) - Number(right))
          .map((key) => source[key]);
    return values.length ? values.map(Number) : fallback;
  },

  // v26 getEnhancementProfileStats：按官方强化加成表与顶配装备的非战斗统计计算成功/速度加成。
  _v26EnhancementProfileStats(itemLevel, clientData) {
    const profile = this.v26EnhancementProfile;
    const bonusTable = this._v26NormalizedTable(
      clientData.enhancementLevelTotalBonusMultiplierTable,
      this.v26DefaultBonusMultipliers
    );
    const itemMap = clientData.itemDetailMap;
    const stat = (equipment, key) => {
      const detail = itemMap?.[equipment.hrid]?.equipmentDetail;
      const base = Number(detail?.noncombatStats?.[key]);
      const perMultiplier = Number(detail?.noncombatEnhancementBonuses?.[key] ?? 0);
      const multiplier = Number(bonusTable[equipment.enhancementLevel]);
      if (!Number.isFinite(base) || !Number.isFinite(multiplier)) return null;
      return base + perMultiplier * multiplier;
    };
    const toolSuccess = stat(profile.tool, 'enhancingSuccess');
    const gloveSpeed = stat(profile.gloves, 'enhancingSpeed');
    const topSpeed = stat(profile.top, 'enhancingSpeed');
    const bottomsSpeed = stat(profile.bottoms, 'enhancingSpeed');
    const capeSpeed = stat(profile.cape, 'enhancingSpeed');
    const targetItemLevel = Number(itemLevel);
    if (
      toolSuccess === null ||
      topSpeed === null ||
      bottomsSpeed === null ||
      gloveSpeed === null ||
      capeSpeed === null ||
      !Number.isFinite(targetItemLevel) ||
      targetItemLevel <= 0
    ) {
      return null;
    }
    const effectiveLevel = profile.playerLevel + profile.ultraTeaLevel;
    const levelSuccess =
      effectiveLevel >= targetItemLevel
        ? (effectiveLevel - targetItemLevel) * 5e-4
        : -0.5 * (1 - effectiveLevel / targetItemLevel);
    const speedBonus =
      gloveSpeed +
      topSpeed +
      bottomsSpeed +
      capeSpeed +
      profile.houseLevel * profile.houseSpeedPerLevel +
      profile.ultraTeaSpeed +
      Math.max(0, effectiveLevel - targetItemLevel) * 0.01;
    return {
      effectiveLevel,
      successBonus: levelSuccess + toolSuccess + profile.houseLevel * profile.houseSuccessPerLevel,
      speedBonus,
      blessedChance: profile.blessedChance,
      secondsPerAction: profile.baseActionSeconds / (1 + speedBonus)
    };
  },

  _v26AddTransition(matrix, from, to, rate, targetLevel) {
    if (rate <= 0 || to >= targetLevel) return;
    matrix[to][from] -= rate;
  },

  // 与 v26 solveLinearSystem 相同的高斯消元（连续数组实现，返回各等级期望访问次数）。
  _v26SolveLinearSystem(matrix, vector) {
    const size = matrix.length;
    const width = size + 1;
    const augmented = matrix.map((row, rowIndex) => {
      const nextRow = new Float64Array(width);
      for (let column = 0; column < size; column++) nextRow[column] = Number(row[column]);
      nextRow[size] = Number(vector[rowIndex]);
      return nextRow;
    });
    for (let column = 0; column < size; column++) {
      let pivot = column;
      for (let row = column + 1; row < size; row++) {
        if (Math.abs(augmented[row][column]) > Math.abs(augmented[pivot][column])) pivot = row;
      }
      if (Math.abs(augmented[pivot][column]) < 1e-12) return null;
      if (pivot !== column) [
          augmented[pivot], augmented[column]
        ] = [
          augmented[column], augmented[pivot]
        ];
      const divisor = augmented[column][column];
      for (let index = column; index < width; index++) augmented[column][index] /= divisor;
      for (let row = 0; row < size; row++) {
        if (row === column) continue;
        const factor = augmented[row][column];
        if (Math.abs(factor) < 1e-15) continue;
        for (let index = column; index < width; index++) {
          augmented[row][index] -= factor * augmented[column][index];
        }
      }
    }
    const result = augmented.map((row) => row[size]);
    return result.every(Number.isFinite) ? result : null;
  },

  // v26 calculateNormalEnhancementFlowUncached：普通强化流（含祝福茶双升概率）。
  _v26NormalFlowUncached({targetLevel, protectLevel, successRates, successBonus, blessedChance}) {
    if (targetLevel < 1) return null;
    const matrix = Array.from({length: targetLevel}, (_, row) =>
      Array.from({length: targetLevel}, (_2, column) => (row === column ? 1 : 0))
    );
    const source = Array(targetLevel).fill(0);
    source[0] = 1;
    const failRates = [];
    for (let level = 0; level < targetLevel; level++) {
      const success = Math.min(1, this._v26SuccessRateAt(successRates, level) * (1 + successBonus));
      const fail = Math.max(0, 1 - success);
      failRates[level] = fail;
      this._v26AddTransition(matrix, level, level + 1, success * (1 - blessedChance), targetLevel);
      this._v26AddTransition(matrix, level, level + 2, success * blessedChance, targetLevel);
      const failLevel = level >= protectLevel ? Math.max(0, level - 1) : 0;
      this._v26AddTransition(matrix, level, failLevel, fail, targetLevel);
    }
    const actionsByLevel = this._v26SolveLinearSystem(matrix, source);
    if (!actionsByLevel || actionsByLevel.some((value) => value < -1e-9 || !Number.isFinite(value))) {
      return null;
    }
    const normalizedActions = actionsByLevel.map((value) => (Math.abs(value) < 1e-9 ? 0 : value));
    const protectionCount = normalizedActions.reduce(
      (sum, actions, level) => sum + (level >= protectLevel ? actions * failRates[level] : 0),
      0
    );
    return {
      actionsByLevel: normalizedActions,
      totalActions: normalizedActions.reduce((sum, value) => sum + value, 0),
      protectionCount
    };
  },

  // v26 calculateMirrorRequirements：贤者之镜方案需要的底子/输入/镜子数量。
  _v26MirrorRequirements(targetLevel, philosopherStartLevel) {
    const requirements = Array(targetLevel + 1).fill(0);
    const actionsByLevel = Array(targetLevel).fill(0);
    requirements[targetLevel] = 1;
    for (let level = targetLevel - 1; level >= philosopherStartLevel; level--) {
      const actions = requirements[level + 1];
      actionsByLevel[level] = actions;
      requirements[level] += actions;
      requirements[level - 1] += actions;
    }
    const aCount = requirements[philosopherStartLevel];
    const bCount = requirements[philosopherStartLevel - 1];
    return {actionsByLevel, aCount, bCount, mirrorCount: aCount + bCount - 1};
  },

  // v26 calculatePhilosopherEnhancementFlowUncached：贤者之镜方案的精确流。
  _v26PhilosopherFlowUncached(
    {targetLevel, protectLevel, philosopherStartLevel, successRates, successBonus, blessedChance},
    resolveNormalFlow
  ) {
    if (targetLevel <= 1 || philosopherStartLevel < 1 || philosopherStartLevel >= targetLevel) {
      return null;
    }
    const mirror = this._v26MirrorRequirements(targetLevel, philosopherStartLevel);
    const aFlow = resolveNormalFlow({
      targetLevel: philosopherStartLevel,
      protectLevel,
      successRates,
      successBonus,
      blessedChance
    });
    const bFlow =
      philosopherStartLevel > 1
        ? resolveNormalFlow({
            targetLevel: philosopherStartLevel - 1,
            protectLevel,
            successRates,
            successBonus,
            blessedChance
          })
        : {actionsByLevel: [], totalActions: 0, protectionCount: 0};
    if (!aFlow || !bFlow) return null;
    const actionsByLevel = [
      ...mirror.actionsByLevel
    ];
    for (let level = 0; level < philosopherStartLevel; level++) {
      actionsByLevel[level] =
        mirror.aCount * (aFlow.actionsByLevel[level] ?? 0) + mirror.bCount * (bFlow.actionsByLevel[level] ?? 0);
    }
    const normalActions = mirror.aCount * aFlow.totalActions + mirror.bCount * bFlow.totalActions;
    const protectionCount = mirror.aCount * aFlow.protectionCount + mirror.bCount * bFlow.protectionCount;
    return {
      actionsByLevel,
      baseItemCount: mirror.aCount + mirror.bCount,
      mirrorCount: mirror.mirrorCount,
      protectionCount,
      totalActions: normalActions + mirror.mirrorCount,
      aCount: mirror.aCount,
      bCount: mirror.bCount
    };
  },

  // 目标等级+成功加成唯一确定全部流，按表缓存供同等级装备共用。
  // 目标等级+成功加成唯一确定全部流，按表缓存供同等级装备共用；普通流在表内二次缓存避免贤者之镜流重复求解。
  _v26FlowTable(targetLevel, successRates, successBonus, blessedChance) {
    const cacheKey = `${targetLevel}|${Number(blessedChance)}|${Number(successBonus).toFixed(9)}`;
    const cached = this.v26FlowTableCache.get(cacheKey);
    if (cached) return cached;
    const localNormalFlows = Array.from({length: targetLevel + 1}, () => []);
    const resolveNormalFlow = (options) => {
      const flowTarget = Math.max(0, Math.floor(Number(options.targetLevel) || 0));
      const protectLevel = Math.max(0, Math.floor(Number(options.protectLevel) || 0));
      if (localNormalFlows[flowTarget][protectLevel] === undefined) {
        localNormalFlows[flowTarget][protectLevel] = this._v26NormalFlowUncached(options);
      }
      return localNormalFlows[flowTarget][protectLevel];
    };
    const normal = Array(targetLevel + 1).fill(null);
    for (let protectLevel = 1; protectLevel <= targetLevel; protectLevel++) {
      normal[protectLevel] = resolveNormalFlow({
        targetLevel,
        protectLevel,
        successRates,
        successBonus,
        blessedChance
      });
    }
    const philosopher = Array.from({length: targetLevel}, () => []);
    for (let philosopherStartLevel = 1; philosopherStartLevel < targetLevel; philosopherStartLevel++) {
      for (let protectLevel = 1; protectLevel <= philosopherStartLevel; protectLevel++) {
        philosopher[philosopherStartLevel][protectLevel] = this._v26PhilosopherFlowUncached(
          {
            targetLevel,
            protectLevel,
            philosopherStartLevel,
            successRates,
            successBonus,
            blessedChance
          },
          resolveNormalFlow
        );
      }
    }
    const table = {normal, philosopher};
    this.v26FlowTableCache.set(cacheKey, table);
    return table;
  },

  _v26RefinementRecipe(itemHrid, baseItemHrid, clientData) {
    if (itemHrid === baseItemHrid) return {actionHrid: '', inputItems: []};
    const match = Object.entries(clientData.actionDetailMap || {}).find(
      ([
        , detail
      ]) =>
        detail?.upgradeItemHrid === baseItemHrid && detail?.outputItems?.some((output) => output.itemHrid === itemHrid)
    );
    if (!match) return null;
    return {actionHrid: match[1].hrid, inputItems: match[1].inputItems ?? []};
  },

  // 不可交易物品的商店金币价（v26 nonTradableCoinShopPrice）。
  _v26NonTradableCoinShopPrice(itemHrid, clientData) {
    if (clientData.itemDetailMap?.[itemHrid]?.isTradable === true) return 0;
    let best = Number.POSITIVE_INFINITY;
    for (const detail of Object.values(clientData.shopItemDetailMap || {})) {
      if (detail?.itemHrid !== itemHrid) continue;
      const costs = Array.isArray(detail.costs) ? detail.costs : [];
      if (costs.length !== 1 || costs[0]?.itemHrid !== '/items/coin' || !(Number(costs[0]?.count) > 0)) {
        continue;
      }
      best = Math.min(best, Number(costs[0].count));
    }
    return Number.isFinite(best) ? best : 0;
  },

  // 与 MWITools assetItemKey 一致：物品 + 强化等级作为产出/奖励索引键。
  _v26AssetItemKey(itemHrid, enhancementLevel = 0) {
    return `${itemHrid}#${Number(enhancementLevel) || 0}`;
  },

  // 与 MWITools normalizeCostRecords 一致：商店条目成本支持数组、单对象与映射三种形态。
  _v26NormalizeCostRecords(detail) {
    const raw = detail?.costs ?? detail?.costItems ?? detail?.cost;
    if (Array.isArray(raw)) return raw;
    if (raw?.itemHrid || raw?.hrid) return [
        raw
      ];
    return Object.entries(raw ?? {}).map(
      ([
        itemHrid, value
      ]) => ({
        itemHrid,
        count: value?.count ?? value
      })
    );
  },

  // 与 MWITools normalizeRewardRecords 一致：商店条目奖励支持数组、单对象与映射形态。
  _v26NormalizeRewardRecords(detail) {
    const raw = detail?.itemRewards ?? detail?.rewards ?? detail?.rewardItems;
    if (Array.isArray(raw)) return raw;
    if (raw?.itemHrid || raw?.hrid) return [
        raw
      ];
    const itemHrid = detail?.itemHrid ?? detail?.rewardItemHrid ?? detail?.item?.itemHrid;
    return itemHrid
      ? [
          {
            itemHrid,
            count: detail?.outputCount ?? detail?.itemCount ?? detail?.rewardCount ?? 1,
            enhancementLevel: detail?.enhancementLevel ?? 0
          }
        ]
      : [];
  },

  // 与 MWITools getShopDetails 一致：普通商店、任务商店与迷宫商店合并为候选来源。
  _v26ShopDetails(clientData) {
    return [
      clientData.shopItemDetailMap, clientData.taskShopItemDetailMap, clientData.labyrinthShopItemDetailMap
    ].flatMap((map) => Object.values(map || {}));
  },

  // 与 MWITools getShopCurrencyValue 一致：地下城代币按可兑换物品收益折算。
  // 当前代币商店的奖励与附加成本都有公平价值或官方出售价，缺价时按 0 处理。
  _v26ShopCurrencyValue(currencyItemHrid, clientData, context = {cache: new Map(), visited: new Set()}) {
    let bestValue = 0;
    for (const detail of this._v26ShopDetails(clientData)) {
      const costs = this._v26NormalizeCostRecords(detail);
      const targetCost = costs.find((cost) => (cost?.itemHrid ?? cost?.hrid) === currencyItemHrid);
      const targetCount = Number(targetCost?.count);
      if (!(targetCount > 0)) continue;
      let rewardValue = 0;
      for (const reward of this._v26NormalizeRewardRecords(detail)) {
        const itemHrid = reward?.itemHrid ?? reward?.hrid;
        if (!itemHrid) continue;
        const count = Number(reward.count ?? 1);
        if (!(count > 0)) continue;
        const unitValue = this._v26AssetValue(itemHrid, Number(reward.enhancementLevel ?? 0) || 0, clientData, context);
        rewardValue += count * unitValue;
      }
      let otherCostValue = 0;
      for (const cost of costs) {
        const itemHrid = cost?.itemHrid ?? cost?.hrid;
        if (!itemHrid || itemHrid === currencyItemHrid) continue;
        const count = Number(cost?.count);
        if (!(count > 0)) continue;
        const unitValue = this._v26AssetValue(itemHrid, 0, clientData, context);
        otherCostValue += count * unitValue;
      }
      bestValue = Math.max(bestValue, Math.max(0, rewardValue - otherCostValue) / targetCount);
    }
    return bestValue;
  },

  // 与 MWITools getDropRecords / getOpenableValue 一致：开启类物品按掉落期望值减钥匙成本。
  _v26DropRecords(itemHrid, clientData) {
    const entry = clientData.openableLootDropMap?.[itemHrid];
    return Array.isArray(entry) ? entry : (entry?.drops ?? entry?.dropTable ?? entry?.items ?? []);
  },

  _v26DungeonEntryKeyItemHrid(itemHrid, clientData) {
    const match = /^\/items\/(.+?)(?:_refinement)?_chest$/.exec(String(itemHrid ?? ''));
    if (!match) return null;
    const entryKeyItemHrid = `/items/${match[1]}_entry_key`;
    return clientData.itemDetailMap?.[entryKeyItemHrid] ? entryKeyItemHrid : null;
  },

  _v26OpenableValue(itemHrid, clientData, context) {
    const drops = this._v26DropRecords(itemHrid, clientData);
    if (!Array.isArray(drops) || !drops.length) return 0;
    let total = 0;
    for (const drop of drops) {
      const dropItemHrid = drop?.itemHrid ?? drop?.hrid;
      if (!dropItemHrid) continue;
      const rawDropRate = Array.isArray(drop.dropRate) ? drop.dropRate[0] : drop.dropRate;
      const dropRate = Number.isFinite(Number(rawDropRate)) ? Math.max(0, Number(rawDropRate)) : 1;
      const minimum = Number(drop.minCount ?? drop.count ?? 1);
      const maximum = Number(drop.maxCount ?? drop.count ?? minimum);
      if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) continue;
      const expectedCount = dropRate * (minimum + maximum) * 0.5;
      const value = this._v26AssetValue(dropItemHrid, Number(drop.enhancementLevel ?? 0) || 0, clientData, context);
      total += expectedCount * value;
    }
    const keyItemHrid = clientData.itemDetailMap?.[itemHrid]?.openKeyItemHrid;
    let keyCost = 0;
    if (keyItemHrid) {
      const keyCraftingCost = this._v26CraftedAcquisitionValue(keyItemHrid, 0, clientData, context);
      if (!(keyCraftingCost > 0)) return 0;
      keyCost += keyCraftingCost;
    }
    const entryKeyItemHrid = this._v26DungeonEntryKeyItemHrid(itemHrid, clientData);
    if (entryKeyItemHrid) {
      const entryKeyCost = this._v26AssetValue(entryKeyItemHrid, 0, clientData, context);
      if (!(entryKeyCost > 0)) return 0;
      keyCost += entryKeyCost;
    }
    return Math.max(0, total - keyCost);
  },

  // 与 MWITools getAssetValueInternal 的非强化分支一致：直接公平价值优先，
  // 缺价时再尝试代币、信用、商店、精炼、开启期望和官方出售价。
  _v26AssetValue(itemHrid, enhancementLevel = 0, clientData, context = {cache: new Map(), visited: new Set()}) {
    if (!itemHrid) return 0;
    if (itemHrid === '/items/coin') return 1;
    const level = Number(enhancementLevel) || 0;
    const cacheKey = `asset:${this._v26AssetItemKey(itemHrid, level)}`;
    const cached = context.cache.get(cacheKey);
    if (cached !== undefined) return cached;
    if (context.visited.has(cacheKey)) return 0;
    const directFairValue = this._assetFairValue(itemHrid, level);
    if (directFairValue > 0) return directFairValue;
    if (clientData.itemDetailMap?.[itemHrid]?.scrollDetail?.personalBuffTypeHrid) return 0;
    context.visited.add(cacheKey);
    let value = 0;
    if (itemHrid === '/items/cowbell') {
      value = this._v26AssetValue('/items/bag_of_10_cowbells', 0, clientData, context) / 10;
    } else if (this._v26GuildCreditHrids(clientData).has(itemHrid)) {
      value = this._v26GuildCreditValue(itemHrid, clientData);
    } else if (itemHrid === '/items/guild_token') {
      value = this._v26GuildTokenValue(clientData, context);
    } else if (this.v26ShopCurrencyHrids.includes(itemHrid)) {
      value = this._v26ShopCurrencyValue(itemHrid, clientData, context);
    } else {
      value = Math.max(
        this._v26ShopAcquisitionValue(itemHrid, level, clientData, context),
        this._v26RefinedAcquisitionValue(itemHrid, level, clientData, context),
        this._v26OpenableValue(itemHrid, clientData, context)
      );
    }
    context.visited.delete(cacheKey);
    if (!(value > 0)) value = directFairValue;
    if (!(value > 0)) value = Number(clientData.itemDetailMap?.[itemHrid]?.sellPrice) || 0;
    const normalizedValue = Number.isFinite(value) && value > 0 ? value : 0;
    context.cache.set(cacheKey, normalizedValue);
    return normalizedValue;
  },

  // 与 MWITools getActionOutputIndexes 一致：动作产出按 物品#等级 与 升级目标 两种索引。
  _v26ActionOutputIndexes(clientData) {
    const source = clientData.actionDetailMap;
    if (source === this.v26ActionOutputIndexSource && this.v26ActionOutputIndexes) {
      return this.v26ActionOutputIndexes;
    }
    const byItemAndLevel = new Map();
    const upgradesByItem = new Map();
    for (const action of Object.values(source || {})) {
      const countsByKey = new Map();
      const countsByItem = new Map();
      for (const output of action?.outputItems ?? []) {
        const itemHrid = output?.itemHrid ?? output?.hrid;
        if (!itemHrid) continue;
        const count = Number(output.count ?? 1);
        if (!Number.isFinite(count) || count <= 0) continue;
        const key = this._v26AssetItemKey(itemHrid, output.enhancementLevel);
        countsByKey.set(key, (countsByKey.get(key) ?? 0) + count);
        countsByItem.set(itemHrid, (countsByItem.get(itemHrid) ?? 0) + count);
      }
      for (const [
        key, outputCount
      ] of countsByKey) {
        const candidates = byItemAndLevel.get(key) ?? [];
        candidates.push({action, outputCount});
        byItemAndLevel.set(key, candidates);
      }
      if (action?.upgradeItemHrid) {
        for (const [
          itemHrid, outputCount
        ] of countsByItem) {
          const candidates = upgradesByItem.get(itemHrid) ?? [];
          candidates.push({action, outputCount});
          upgradesByItem.set(itemHrid, candidates);
        }
      }
    }
    this.v26ActionOutputIndexSource = source;
    this.v26ActionOutputIndexes = {byItemAndLevel, upgradesByItem};
    return this.v26ActionOutputIndexes;
  },

  // 与 MWITools getShopRewardIndex 一致：商店条目按 奖励物品#等级 建立索引。
  _v26ShopRewardIndex(clientData) {
    const sources = [
      clientData.shopItemDetailMap, clientData.taskShopItemDetailMap, clientData.labyrinthShopItemDetailMap
    ];
    if (this.v26ShopRewardIndex && this.v26ShopRewardIndexSource?.every((source, index) => source === sources[index])) {
      return this.v26ShopRewardIndex;
    }
    const index = new Map();
    for (const detail of this._v26ShopDetails(clientData)) {
      const countsByKey = new Map();
      for (const reward of this._v26NormalizeRewardRecords(detail)) {
        const itemHrid = reward?.itemHrid ?? reward?.hrid;
        if (!itemHrid) continue;
        const count = Number(reward.count ?? 1);
        if (!Number.isFinite(count) || count <= 0) continue;
        const key = this._v26AssetItemKey(itemHrid, reward.enhancementLevel);
        countsByKey.set(key, (countsByKey.get(key) ?? 0) + count);
      }
      for (const [
        key, rewardCount
      ] of countsByKey) {
        const candidates = index.get(key) ?? [];
        candidates.push({detail, rewardCount});
        index.set(key, candidates);
      }
    }
    this.v26ShopRewardIndexSource = sources;
    this.v26ShopRewardIndex = index;
    return index;
  },

  // 与 MWITools getShopAcquisitionValue 一致：商店购买成本（成本按获取成本链递归计价）。
  _v26ShopAcquisitionValue(itemHrid, enhancementLevel, clientData, context) {
    let bestValue = Number.POSITIVE_INFINITY;
    const candidates =
      this._v26ShopRewardIndex(clientData).get(this._v26AssetItemKey(itemHrid, enhancementLevel)) ?? [];
    for (const {detail, rewardCount} of candidates) {
      let totalCost = 0;
      let complete = true;
      for (const cost of this._v26NormalizeCostRecords(detail)) {
        const costHrid = cost?.itemHrid ?? cost?.hrid;
        const count = Number(cost?.count);
        if (!costHrid || !(count > 0)) continue;
        const unitValue = this._v26AcquisitionCostValue(
          costHrid,
          Number(cost?.enhancementLevel ?? 0) || 0,
          clientData,
          context
        );
        if (!(unitValue > 0)) {
          complete = false;
          break;
        }
        totalCost += count * unitValue;
      }
      if (complete && totalCost > 0) {
        bestValue = Math.min(bestValue, totalCost / rewardCount);
      }
    }
    return Number.isFinite(bestValue) ? bestValue : 0;
  },

  // 与 MWITools getCraftedAcquisitionValue 一致：制作成本（输入与升级底子按获取成本链递归计价）。
  _v26CraftedAcquisitionValue(itemHrid, enhancementLevel, clientData, context) {
    let bestValue = Number.POSITIVE_INFINITY;
    const candidates =
      this._v26ActionOutputIndexes(clientData).byItemAndLevel.get(this._v26AssetItemKey(itemHrid, enhancementLevel)) ??
      [];
    for (const {action, outputCount} of candidates) {
      let totalCost = 0;
      let complete = true;
      const inputItems = action?.inputItems ?? [];
      const upgradeItemHrid = action?.upgradeItemHrid;
      if (upgradeItemHrid) {
        const retainedLevel = action.retainAllEnhancement ? enhancementLevel : 0;
        const upgradeValue = this._v26AcquisitionCostValue(upgradeItemHrid, retainedLevel, clientData, context);
        if (!(upgradeValue > 0)) complete = false;
        else totalCost += upgradeValue;
      }
      for (const input of inputItems) {
        const inputHrid = input?.itemHrid ?? input?.hrid;
        const count = Number(input?.count);
        if (!inputHrid || !(count > 0)) continue;
        const inputValue = this._v26AcquisitionCostValue(
          inputHrid,
          Number(input?.enhancementLevel ?? 0) || 0,
          clientData,
          context
        );
        if (!(inputValue > 0)) {
          complete = false;
          break;
        }
        totalCost += count * inputValue;
      }
      if (complete && totalCost > 0) {
        bestValue = Math.min(bestValue, totalCost / outputCount);
      }
    }
    return Number.isFinite(bestValue) ? bestValue : 0;
  },

  // 与 MWITools getRefinedAcquisitionValue 一致：精炼成本（底子与材料按获取成本链递归计价）。
  _v26RefinedAcquisitionValue(itemHrid, enhancementLevel, clientData, context) {
    if (!String(itemHrid).endsWith('_refined')) return 0;
    let bestValue = Number.POSITIVE_INFINITY;
    const candidates = this._v26ActionOutputIndexes(clientData).upgradesByItem.get(itemHrid) ?? [];
    for (const {action, outputCount} of candidates) {
      const baseItemHrid = action?.upgradeItemHrid;
      if (!baseItemHrid) continue;
      const retainedLevel = action.retainAllEnhancement ? enhancementLevel : 0;
      let totalCost = this._v26AcquisitionCostValue(baseItemHrid, retainedLevel, clientData, context);
      let complete = totalCost > 0;
      for (const cost of action.inputItems ?? []) {
        const costHrid = cost?.itemHrid ?? cost?.hrid;
        const count = Number(cost?.count);
        if (!costHrid || !(count > 0)) continue;
        const unitValue = this._v26AcquisitionCostValue(
          costHrid,
          Number(cost?.enhancementLevel ?? 0) || 0,
          clientData,
          context
        );
        if (!(unitValue > 0)) {
          complete = false;
          break;
        }
        totalCost += count * unitValue;
      }
      if (complete && totalCost > 0) {
        bestValue = Math.min(bestValue, totalCost / outputCount);
      }
    }
    return Number.isFinite(bestValue) ? bestValue : 0;
  },

  // 与 MWITools getGuildCreditHrids 一致：收集所有公会信用转换的目标物品。
  _v26GuildCreditHrids(clientData) {
    if (clientData === this.v26GuildCreditHridsSource && this.v26GuildCreditHridsCache) {
      return this.v26GuildCreditHridsCache;
    }
    const result = new Set();
    for (const detail of Object.values(clientData.itemDetailMap || {})) {
      for (const conversion of detail?.guildCreditConversions ?? []) {
        if (conversion?.creditItemHrid) result.add(conversion.creditItemHrid);
      }
    }
    this.v26GuildCreditHridsSource = clientData;
    this.v26GuildCreditHridsCache = result;
    return result;
  },

  // 与 MWITools getGuildCreditValue 一致：公会信用价值按可转换来源物品的市场公平价值折算（取最小）。
  _v26GuildCreditValue(creditItemHrid, clientData) {
    let bestValue = Number.POSITIVE_INFINITY;
    for (const detail of Object.values(clientData.itemDetailMap || {})) {
      const itemHrid = detail?.hrid ?? detail?.itemHrid;
      if (!itemHrid || itemHrid === '/items/guild_token') continue;
      const materialValue = this._assetFairValue(itemHrid, 0);
      if (!(materialValue > 0)) continue;
      for (const conversion of detail?.guildCreditConversions ?? []) {
        if (conversion?.creditItemHrid !== creditItemHrid) continue;
        const itemCount = Number(conversion.itemCount);
        const creditCount = Number(conversion.creditCount);
        if (!(itemCount > 0) || !(creditCount > 0)) continue;
        bestValue = Math.min(bestValue, (materialValue * itemCount) / creditCount);
      }
    }
    return Number.isFinite(bestValue) ? bestValue : 0;
  },

  // 与 MWITools getGuildTokenValue 一致：公会代币价值按可兑换信用价值的最大值折算。
  _v26GuildTokenValue(clientData, context = {cache: new Map(), visited: new Set()}) {
    const detail = clientData.itemDetailMap?.['/items/guild_token'];
    let bestValue = 0;
    for (const conversion of detail?.guildCreditConversions ?? []) {
      const creditItemHrid = conversion?.creditItemHrid;
      const tokenCount = Number(conversion?.guildTokenCount ?? conversion?.itemCount);
      const creditCount = Number(conversion?.creditCount);
      if (!creditItemHrid || !(tokenCount > 0) || !(creditCount > 0)) continue;
      const creditValue = this._v26AssetValue(creditItemHrid, 0, clientData, context);
      if (!(creditValue > 0)) continue;
      bestValue = Math.max(bestValue, (creditValue * creditCount) / tokenCount);
    }
    return bestValue;
  },

  // 与 MWITools getActionBuffs / getAuthoritativeActionBuffs 一致：把当前生效的行动增益
  // 按来源合并；正在执行对应任务时额外带入任务装备增益。
  _v26ActionBuffs(actionDetail, rawCharacterData) {
    const actionType = actionDetail?.type;
    if (!actionType) return [];
    const buffs = this.v26ActionTypeBuffSourceKeys.flatMap((key) => {
      const source = rawCharacterData?.[key]?.[actionType];
      return Array.isArray(source) ? source : [];
    });
    const isActiveTask =
      Boolean(actionDetail?.hrid) &&
      (rawCharacterData?.characterQuests || []).some((quest) => {
        if (quest?.actionHrid !== actionDetail.hrid) return false;
        return (
          quest.category === '/quest_category/random_task' &&
          quest.type === '/quest_type/action' &&
          quest.status === '/quest_status/in_progress'
        );
      });
    if (isActiveTask && Array.isArray(rawCharacterData?.equipmentTaskActionBuffs)) {
      buffs.push(...rawCharacterData.equipmentTaskActionBuffs);
    }
    return buffs;
  },

  _v26SumActionBuffs(buffs, typeHrid, {includeRatio = true} = {}) {
    return (buffs || [])
      .filter((buff) => buff?.typeHrid === typeHrid)
      .reduce(
        (sum, buff) => sum + (Number(buff.flatBoost) || 0) + (includeRatio ? Number(buff.ratioBoost) || 0 : 0),
        0
      );
  },

  // 与 MWITools getTotalEffiPercentage / getActionSpeedPercent 的旧数据兜底一致：
  // 尚未收到行动增益快照时，用技能等级差、房屋、茶、装备与工具分别计算效率和速度。
  _v26LegacyActionTiming(detail, rawCharacterData, clientData) {
    const actionType = detail?.type || '';
    const actionTypeName = actionType.replace('/action_types/', '');
    const itemDetailMap = clientData.itemDetailMap || {};
    const items = rawCharacterData.characterItems || [];
    const speedStatMap = {
      '/action_types/brewing': 'brewingSpeed',
      '/action_types/cheesesmithing': 'cheesesmithingSpeed',
      '/action_types/cooking': 'cookingSpeed',
      '/action_types/crafting': 'craftingSpeed',
      '/action_types/foraging': 'foragingSpeed',
      '/action_types/milking': 'milkingSpeed',
      '/action_types/tailoring': 'tailoringSpeed',
      '/action_types/woodcutting': 'woodcuttingSpeed',
      '/action_types/alchemy': 'alchemySpeed'
    };
    const houseMap = {
      '/action_types/brewing': '/house_rooms/brewery',
      '/action_types/cheesesmithing': '/house_rooms/forge',
      '/action_types/cooking': '/house_rooms/kitchen',
      '/action_types/crafting': '/house_rooms/workshop',
      '/action_types/foraging': '/house_rooms/garden',
      '/action_types/milking': '/house_rooms/dairy_barn',
      '/action_types/tailoring': '/house_rooms/sewing_parlor',
      '/action_types/woodcutting': '/house_rooms/log_shed',
      '/action_types/alchemy': '/house_rooms/laboratory'
    };
    let speedBuff = 0;
    const speedStat = speedStatMap[actionType];
    for (const item of items) {
      if (!String(item?.itemLocationHrid || '').includes('_tool') || !speedStat) continue;
      const speed = Number(itemDetailMap[item.itemHrid]?.equipmentDetail?.noncombatStats?.[speedStat]) || 0;
      const enhancementBonus = 1 + (this.v26EnhancementBonuses[Number(item.enhancementLevel) || 0] ?? 0);
      speedBuff += speed * enhancementBonus;
    }
    const speedPercent = Number((speedBuff * 100).toFixed(1));
    const requiredLevel = Number(detail?.levelRequirement?.level || 0);
    const currentLevel = Number(
      (rawCharacterData.characterSkills || []).find((skill) => skill?.skillHrid === detail?.levelRequirement?.skillHrid)
        ?.level ?? requiredLevel
    );
    let efficiencyPercent = Math.max(0, currentLevel - requiredLevel);
    const houseRoomHrid = houseMap[actionType];
    const houseRoom = rawCharacterData.characterHouseRoomMap?.[houseRoomHrid];
    const houseLevel = Number(typeof houseRoom === 'object' ? houseRoom?.level : houseRoom) || 0;
    if (houseRoomHrid && houseLevel > 0) efficiencyPercent += houseLevel * 1.5;
    for (const drink of rawCharacterData.actionTypeDrinkSlotsMap?.[actionType] || []) {
      if (!drink?.itemHrid) continue;
      for (const buff of itemDetailMap[drink.itemHrid]?.consumableDetail?.buffs || []) {
        const flatBoost = Number(buff?.flatBoost) || 0;
        if (buff?.typeHrid === '/buff_types/efficiency') efficiencyPercent += flatBoost * 100;
        else if (buff?.typeHrid === '/buff_types/action_level') efficiencyPercent -= flatBoost;
        else if (buff?.typeHrid === `/buff_types/${actionTypeName}_level`) efficiencyPercent += flatBoost;
      }
    }
    let equipmentEfficiency = 0;
    const actionEfficiencyStat = `${actionTypeName}Efficiency`;
    for (const item of items) {
      if (item?.itemLocationHrid === '/item_locations/inventory') continue;
      const equipmentDetail = itemDetailMap[item?.itemHrid]?.equipmentDetail;
      const level = Number(item?.enhancementLevel) || 0;
      const accessory = /earrings|ring|neck/.test(String(item?.itemLocationHrid || ''));
      const bonus = accessory
        ? 1 + (this.v26EnhancementBonuses[level] ?? 0) * 5
        : 1 + (this.v26EnhancementBonuses[level] ?? 0);
      for (const stat of [
        actionEfficiencyStat, 'skillingEfficiency'
      ]) {
        const value = Number(equipmentDetail?.noncombatStats?.[stat]) || 0;
        if (value > 0) equipmentEfficiency += value * bonus;
      }
    }
    efficiencyPercent += Number((equipmentEfficiency * 100).toFixed(1));
    return {speedPercent, efficiencyPercent};
  },

  // 与 MWITools getDrinkConcentrationMultiplier 一致：按当前穿戴的暴饮之囊及强化等级放大茶效果。
  _v26DrinkConcentrationMultiplier(rawCharacterData, clientData) {
    const pouch = (rawCharacterData?.characterItems || [])
      .filter(
        (item) =>
          item?.itemLocationHrid !== '/item_locations/inventory' &&
          item?.itemHrid === '/items/guzzling_pouch' &&
          Number(item.count ?? 1) > 0
      )
      .sort((left, right) => Number(right.enhancementLevel || 0) - Number(left.enhancementLevel || 0))[0];
    if (!pouch) return 1;
    const equipment = clientData.itemDetailMap?.['/items/guzzling_pouch']?.equipmentDetail;
    const base = Number(equipment?.noncombatStats?.drinkConcentration ?? 0.1);
    const enhancementPercent = Number(equipment?.noncombatEnhancementBonuses?.drinkConcentration ?? base);
    const level = Math.max(0, Math.floor(Number(pouch.enhancementLevel) || 0));
    return Math.max(1, 1 + base + enhancementPercent * (this.v26EnhancementBonuses[level] ?? 0));
  },

  // 与 MWITools getDirectInputs 一致：配方输入合并升级底子（upgradeItemHrid 计入输入并 +1）。
  _v26DirectInputs(detail) {
    const inputs = (detail?.inputItems || []).map((item) => ({
      itemHrid: item.itemHrid,
      enhancementLevel: Number(item.enhancementLevel ?? 0) || 0,
      count: Number(item.count) || 0,
      isUpgradeItem: false,
      upgradeItemCount: 0
    }));
    if (detail?.upgradeItemHrid) {
      const matchingIndex = inputs.findIndex((input) => input.itemHrid === detail.upgradeItemHrid);
      if (matchingIndex >= 0) {
        inputs[matchingIndex] = {
          ...inputs[matchingIndex],
          count: inputs[matchingIndex].count + 1,
          isUpgradeItem: true,
          upgradeItemCount: 1
        };
      } else {
        inputs.push({
          itemHrid: detail.upgradeItemHrid,
          enhancementLevel: 0,
          count: 1,
          isUpgradeItem: true,
          upgradeItemCount: 1
        });
      }
    }
    return inputs;
  },

  // MWITools projectAction 的生产投影子集：精炼与 charm 成本只依赖每行动实际投入、产出数量和茶消耗。
  // 按当前角色效率、速度与茶槽计算；客户端或角色数据缺失时返回 null，由调用方回退原始配方。
  _v26ProjectProductionAction(actionHrid, clientData) {
    const rawCharacterData = this.ctx?.DataHub?.characterData?.raw;
    const detail = clientData?.actionDetailMap?.[actionHrid];
    if (
      !rawCharacterData ||
      !detail ||
      !Array.isArray(rawCharacterData.characterSkills) ||
      !rawCharacterData.actionTypeDrinkSlotsMap
    ) {
      return null;
    }
    const drinks = (rawCharacterData.actionTypeDrinkSlotsMap?.[detail.type] || [])
      .filter((drink) => drink?.itemHrid)
      .map((drink) => drink.itemHrid);
    if (drinks.some((itemHrid) => !clientData.itemDetailMap?.[itemHrid])) return null;
    const concentrationMultiplier = this._v26DrinkConcentrationMultiplier(rawCharacterData, clientData);
    let baseArtisan = 0;
    let baseQuantity = 0;
    for (const drink of drinks) {
      for (const buff of clientData.itemDetailMap[drink]?.consumableDetail?.buffs || []) {
        const flatBoost = Number(buff?.flatBoost) || 0;
        if (buff?.typeHrid === '/buff_types/artisan') baseArtisan += flatBoost;
        else if (buff?.typeHrid === '/buff_types/gathering' || buff?.typeHrid === '/buff_types/gourmet') {
          baseQuantity += flatBoost;
        }
      }
    }
    const buffs = this._v26ActionBuffs(detail, rawCharacterData);
    const hasAuthoritativeBuffSources = this.v26ActionTypeBuffSourceKeys.some(
      (key) => rawCharacterData[key] && typeof rawCharacterData[key] === 'object'
    );
    const consumableBuffs = rawCharacterData?.consumableActionTypeBuffsMap?.[detail.type];
    const hasConsumableBuffs = Array.isArray(consumableBuffs);
    const effectiveTeaBuff = (typeHrids, baseValue) => {
      const fromAuthoritative = typeHrids.reduce((sum, typeHrid) => sum + this._v26SumActionBuffs(buffs, typeHrid), 0);
      return fromAuthoritative + (hasConsumableBuffs ? 0 : baseValue * concentrationMultiplier);
    };
    const lessResource = Math.min(
      1,
      Math.max(
        0,
        effectiveTeaBuff(
          [
            '/buff_types/artisan'
          ],
          baseArtisan
        )
      )
    );
    const directEfficiency = this._v26SumActionBuffs(buffs, '/buff_types/efficiency') * 100;
    const actionTypeName = String(detail.type || '').replace('/action_types/', '');
    const skillHrid = `/skills/${actionTypeName}`;
    const baseSkillLevel = Number(
      (rawCharacterData.characterSkills || []).find((skill) => skill?.skillHrid === skillHrid)?.level
    );
    let levelEfficiency = 0;
    if (Number.isFinite(baseSkillLevel) && detail.levelRequirement) {
      const levelBuffs = buffs.filter((buff) => buff?.typeHrid === `/buff_types/${actionTypeName}_level`);
      const levelRatioBoost = levelBuffs.reduce((sum, buff) => sum + (Number(buff.ratioBoost) || 0), 0);
      const levelFlatBoost = levelBuffs.reduce((sum, buff) => sum + (Number(buff.flatBoost) || 0), 0);
      const boostedSkillLevel = (1 + levelRatioBoost) * baseSkillLevel + levelFlatBoost;
      const actionLevelBoost = this._v26SumActionBuffs(buffs, '/buff_types/action_level', {
        includeRatio: false
      });
      const requiredLevel = Number(detail.levelRequirement.level || 0) + actionLevelBoost;
      levelEfficiency = Math.max(0, boostedSkillLevel - requiredLevel);
    }
    let efficiencyPercent = directEfficiency + levelEfficiency;
    let speedPercent = this._v26SumActionBuffs(buffs, '/buff_types/action_speed') * 100;
    if (!hasAuthoritativeBuffSources) {
      const legacy = this._v26LegacyActionTiming(detail, rawCharacterData, clientData);
      efficiencyPercent = legacy.efficiencyPercent;
      speedPercent = legacy.speedPercent;
    }
    const baseSeconds = Number(detail.baseTimeCost) / 1e9;
    let secondsPerAction = null;
    if (Number.isFinite(baseSeconds) && baseSeconds > 0) {
      const cycleSeconds = Math.max(3, baseSeconds / (1 + speedPercent / 100));
      secondsPerAction = cycleSeconds / (1 + efficiencyPercent / 100);
    }
    const inputs = this._v26DirectInputs(detail).map((input) => {
      const count = Math.max(0, Number(input.count) || 0);
      const effectiveCount = input.isUpgradeItem
        ? 1 + Math.max(0, count - 1) * (1 - lessResource)
        : count * (1 - lessResource);
      return {...input, effectiveCount};
    });
    const quantityMultiplier =
      1 +
      Math.max(
        0,
        effectiveTeaBuff(
          [
            '/buff_types/gathering', '/buff_types/gourmet'
          ],
          baseQuantity
        )
      );
    const outputs = (detail.outputItems || [])
      .filter((output) => output?.itemHrid)
      .map((output) => ({
        itemHrid: output.itemHrid,
        count: Number(output.count) || 0,
        effectiveCount: (Number(output.count) || 0) * quantityMultiplier
      }));
    const teaCountPerAction = secondsPerAction ? (secondsPerAction / 300) * concentrationMultiplier : 0;
    return {
      status: secondsPerAction ? 'complete' : 'incomplete',
      inputs,
      outputs,
      teaInputs: teaCountPerAction > 0 ? drinks.map((itemHrid) => ({itemHrid, count: teaCountPerAction})) : []
    };
  },

  // 与 MWITools charmRecipe 一致：第一个产出该 charm 的动作即其配方。
  _v26CharmRecipe(itemHrid, clientData) {
    return (
      Object.values(clientData.actionDetailMap || {}).find((action) =>
        action?.outputItems?.some((output) => output.itemHrid === itemHrid)
      ) || null
    );
  },

  // 与 MWITools getDirectInputs 一致：配方输入合并升级底子（upgradeItemHrid 计入输入并 +1）。
  _v26CharmInputs(recipe) {
    const inputs = (recipe.inputItems || []).map((item) => ({
      itemHrid: item.itemHrid,
      count: Number(item.count) || 0
    }));
    if (recipe.upgradeItemHrid) {
      const matchingIndex = inputs.findIndex((input) => input.itemHrid === recipe.upgradeItemHrid);
      if (matchingIndex >= 0) inputs[matchingIndex].count += 1;
      else inputs.push({itemHrid: recipe.upgradeItemHrid, count: 1});
    }
    return inputs;
  },

  _v26RefinementCostComponents(recipe, clientData) {
    const rawInputs = (recipe?.inputItems || []).map((input) => ({
      itemHrid: input.itemHrid,
      count: Number(input.count) || 0
    }));
    const projection = this._v26ProjectProductionAction(recipe?.actionHrid, clientData);
    if (!projection) return rawInputs;
    return [
      ...projection.inputs
        .filter((input) => !input.isUpgradeItem && input?.itemHrid && input.effectiveCount > 0)
        .map((input) => ({itemHrid: input.itemHrid, count: input.effectiveCount})), ...projection.teaInputs
    ];
  },

  // 与 MWITools resolveCharmLeafPrice 一致：charm 底子叶子价 = 市场公平价值或商店金币价。
  _v26CharmLeafPrice(itemHrid, clientData) {
    return this._assetFairValue(itemHrid, 0) || this._v26NonTradableCoinShopPrice(itemHrid, clientData);
  },

  // 与 MWITools charmBaseCost 一致：charm 底子成本按当前生产投影递归累加（charm 输入递归、
  // 其余按叶子价），并计入当前茶槽的茶消耗；除以投影后的单次产出数量。
  _v26CharmBaseCost(itemHrid, clientData, visited = new Set()) {
    if (!itemHrid || visited.has(itemHrid)) return 0;
    const recipe = this._v26CharmRecipe(itemHrid, clientData);
    if (!recipe) return this._v26CharmLeafPrice(itemHrid, clientData);
    const projection = this._v26ProjectProductionAction(recipe.hrid, clientData);
    const projectedOutputCount = (projection?.outputs || [])
      .filter((output) => output.itemHrid === itemHrid)
      .reduce((sum, output) => sum + (Number(output.effectiveCount ?? output.count) || 0), 0);
    const outputCount =
      projectedOutputCount ||
      (recipe.outputItems || [])
        .filter((output) => output.itemHrid === itemHrid)
        .reduce((sum, output) => sum + (Number(output.count) > 0 ? Number(output.count) : 0), 0);
    if (!(outputCount > 0)) return 0;
    const nextVisited = new Set(visited).add(itemHrid);
    let totalCost = 0;
    const inputs = projection
      ? projection.inputs.map((input) => ({itemHrid: input.itemHrid, count: input.effectiveCount}))
      : this._v26CharmInputs(recipe);
    for (const input of inputs) {
      if (!input.itemHrid || !(input.count > 0)) continue;
      const unitPrice = input.itemHrid.endsWith('_charm')
        ? this._v26CharmBaseCost(input.itemHrid, clientData, nextVisited)
        : this._v26CharmLeafPrice(input.itemHrid, clientData);
      if (!(unitPrice > 0)) return 0;
      totalCost += input.count * unitPrice;
    }
    for (const tea of projection?.teaInputs || []) {
      const unitPrice = this._v26CharmLeafPrice(tea.itemHrid, clientData);
      if (!(unitPrice > 0)) return 0;
      totalCost += tea.count * unitPrice;
    }
    return totalCost > 0 ? totalCost / outputCount : 0;
  },

  // 与 MWITools acquisitionCostValue / getAssetValueInternal（forceAcquisitionValue）一致：
  // 获取成本取市场公平价值、商店购买/代币兑换、制作、精炼最小，递归计价并带循环检测与结果缓存；
  // 公会代币与信用走官方兑换折算分支；全链无价时退回公平价值、再退回官方出售价。
  _v26AcquisitionCostValue(itemHrid, enhancementLevel, clientData, context) {
    if (itemHrid === '/items/coin') return 1;
    if (context.visited.size >= this.v26MaxAcquisitionDepth) return 0;
    const level = Number(enhancementLevel) || 0;
    const key = this._v26AssetItemKey(itemHrid, level);
    const cached = context.cache.get(key);
    if (cached !== undefined) return cached;
    if (context.visited.has(key)) return 0;
    context.visited.add(key);
    const directFairValue = this._assetFairValue(itemHrid, level);
    let value = 0;
    if (itemHrid === '/items/cowbell') {
      value = this._v26AcquisitionCostValue('/items/bag_of_10_cowbells', 0, clientData, context) / 10;
    } else if (this._v26GuildCreditHrids(clientData).has(itemHrid)) {
      value = this._v26GuildCreditValue(itemHrid, clientData);
    } else if (itemHrid === '/items/guild_token') {
      value = this._v26GuildTokenValue(clientData, context);
    } else if (this.v26ShopCurrencyHrids.includes(itemHrid)) {
      value = this._v26ShopCurrencyValue(itemHrid, clientData, context);
    } else {
      const candidates = [
        directFairValue, this._v26ShopAcquisitionValue(itemHrid, level, clientData, context), this._v26CraftedAcquisitionValue(itemHrid, level, clientData, context), this._v26RefinedAcquisitionValue(itemHrid, level, clientData, context)
      ].filter((candidate) => candidate > 0);
      value = candidates.length ? Math.min(...candidates) : 0;
    }
    context.visited.delete(key);
    if (!(value > 0)) value = directFairValue;
    if (!(value > 0)) value = Number(clientData.itemDetailMap?.[itemHrid]?.sellPrice) || 0;
    const normalizedValue = Number.isFinite(value) && value > 0 ? value : 0;
    context.cache.set(key, normalizedValue);
    return normalizedValue;
  },

  // 与 v26 getEnhancedEquipmentCost 对齐的强化计划；精炼与 charm 底子按当前生产投影计价，
  // 包含当前工匠茶减料与茶槽消耗，其余环节与 MWITools 同构。
  _calculateV26EnhancementPlan(
    itemHrid,
    targetLevel,
    clientData,
    {forcedProtectionItemHrid = null, allowPhilosopherMirror = true} = {},
    context = {cache: new Map(), visited: new Set()}
  ) {
    const target = Math.max(0, Math.floor(Number(targetLevel) || 0));
    const baseItemHrid = itemHrid.endsWith('_refined') ? itemHrid.replace('_refined', '') : itemHrid;
    const item = clientData.itemDetailMap?.[baseItemHrid];
    const refiningRecipe = this._v26RefinementRecipe(itemHrid, baseItemHrid, clientData);
    if (refiningRecipe === null || !item?.enhancementCosts?.length || target < 1) return null;
    const stats = this._v26EnhancementProfileStats(item.itemLevel, clientData);
    if (!stats) return null;
    // 与 v26 calculateEnhancementPlan 一致：charm 底子按递归配方成本，其余底子按完整获取成本链。
    const basePrice = baseItemHrid.endsWith('_charm')
      ? this._v26CharmBaseCost(baseItemHrid, clientData)
      : this._v26AcquisitionCostValue(baseItemHrid, 0, clientData, context);
    let materialCostPerAction = 0;
    let hasMissingRequiredPrice = !basePrice;
    for (const cost of item.enhancementCosts) {
      const unitPrice =
        this._assetFairValue(cost.itemHrid, 0) || this._v26NonTradableCoinShopPrice(cost.itemHrid, clientData);
      if (!unitPrice) hasMissingRequiredPrice = true;
      materialCostPerAction += unitPrice * Number(cost.count || 0);
    }
    let refinementCost = 0;
    for (const cost of this._v26RefinementCostComponents(refiningRecipe, clientData)) {
      const unitPrice = this._v26AcquisitionCostValue(cost.itemHrid, 0, clientData, context);
      if (!unitPrice) hasMissingRequiredPrice = true;
      refinementCost += unitPrice * Number(cost.count || 0);
    }
    const ultraTeaPrice = this._assetFairValue('/items/ultra_enhancing_tea', 0);
    const blessedTeaPrice = this._assetFairValue('/items/blessed_tea', 0);
    if (!ultraTeaPrice || !blessedTeaPrice) hasMissingRequiredPrice = true;
    if (hasMissingRequiredPrice) return null;
    let protectionChoice = null;
    const considerProtection = (hrid, value) => {
      if (hrid && value > 0 && (!protectionChoice || value < protectionChoice.value)) {
        protectionChoice = {hrid, value};
      }
    };
    if (forcedProtectionItemHrid) {
      considerProtection(forcedProtectionItemHrid, this._assetFairValue(forcedProtectionItemHrid, 0));
    } else {
      for (const candidate of this._v26ProtectionCandidates(baseItemHrid, clientData)) {
        considerProtection(candidate, this._assetFairValue(candidate, 0));
      }
    }
    const protectionPrice = protectionChoice?.value ?? 0;
    const philosopherMirrorPrice = this._assetFairValue('/items/philosophers_mirror', 0);
    const ultraTeaCostPerAction =
      (stats.secondsPerAction / this.v26EnhancementProfile.teaDurationSeconds) * ultraTeaPrice;
    const blessedTeaCostPerNormalAction =
      (stats.secondsPerAction / this.v26EnhancementProfile.teaDurationSeconds) * blessedTeaPrice;
    const normalActionCost = materialCostPerAction + ultraTeaCostPerAction + blessedTeaCostPerNormalAction;
    const successRates = this._v26SuccessRates(clientData);
    const flowTable = this._v26FlowTable(target, successRates, stats.successBonus, stats.blessedChance);
    let best = null;
    for (let protectLevel = 1; protectLevel <= target; protectLevel++) {
      const flow = flowTable.normal[protectLevel];
      if (!flow) continue;
      if (flow.protectionCount > 1e-9 && !protectionPrice) continue;
      const totalCost = basePrice + flow.totalActions * normalActionCost + flow.protectionCount * protectionPrice;
      if (!best || totalCost < best.totalCost) {
        best = {mode: 'normal', totalCost};
      }
    }
    if (allowPhilosopherMirror && philosopherMirrorPrice > 0) {
      for (let philosopherStartLevel = 1; philosopherStartLevel < target; philosopherStartLevel++) {
        for (let protectLevel = 1; protectLevel <= philosopherStartLevel; protectLevel++) {
          const flow = flowTable.philosopher[philosopherStartLevel][protectLevel];
          if (!flow || flow.baseItemCount < -1e-9) continue;
          if (flow.protectionCount > 1e-9 && !protectionPrice) continue;
          const totalCost =
            flow.baseItemCount * basePrice +
            flow.totalActions * (materialCostPerAction + ultraTeaCostPerAction) +
            (flow.totalActions - flow.mirrorCount) * blessedTeaCostPerNormalAction +
            flow.protectionCount * protectionPrice +
            flow.mirrorCount * philosopherMirrorPrice;
          if (!best || totalCost < best.totalCost) {
            best = {mode: 'philosopher', totalCost};
          }
        }
      }
    }
    if (!best) return null;
    return {status: 'complete', totalCost: best.totalCost + refinementCost};
  },

  // v26 isBackEquipment：按位置、披风命名与装备详情识别背部装备。
  _isBackEquipment(itemHrid, itemLocationHrid = '', clientData) {
    if (itemLocationHrid === '/item_locations/back') return true;
    if (/(?:^|_)cape(?:_refined)?$/.test(this.ctx.utils.substrLastSlash(itemHrid))) return true;
    const detail = clientData?.itemDetailMap?.[itemHrid];
    const equipment = detail?.equipmentDetail;
    return [
      detail?.itemLocationHrid, detail?.equipmentSlotHrid, detail?.slotHrid, equipment?.itemLocationHrid, equipment?.equipmentSlotHrid,
      equipment?.slotHrid, equipment?.equipmentTypeHrid, equipment?.typeHrid, equipment?.type
    ].some((value) => /(?:^|[/_])back(?:$|[/_])/.test(String(value ?? '')));
  }
};

// build-score-new-calculators（新版算法：MWITools 口径）
export const buildScoreNewCalculators = {
  // MWITools ensureAssetValuationMarketSnapshot：资产估值首次使用时冻结行情。
  // 房屋与技能仍使用实时 _fairValue，只有装备、代币和强化材料使用此快照。
  _ensureAssetValuationMarketSnapshot() {
    if (!this.assetValuationMarketSnapshot) {
      this.assetValuationMarketSnapshot = {
        marketData: this.marketService?.marketData || {},
        marketItemValues: Object.fromEntries(
          Object.entries(this.marketService?.marketItemValues || {}).map(
            ([
              itemHrid, levels
            ]) => [
              itemHrid, {...(levels || {})}
            ]
          )
        )
      };
    }
    return this.assetValuationMarketSnapshot;
  },

  _assetFairValue(itemHrid, enhancementLevel = 0) {
    if (itemHrid === '/items/coin') return 1;
    const snapshot = this._ensureAssetValuationMarketSnapshot();
    const itemValues = snapshot.marketItemValues?.[itemHrid];
    const serverValue = Number(itemValues?.[enhancementLevel] ?? itemValues?.[String(enhancementLevel)] ?? 0);
    if (Number.isFinite(serverValue) && serverValue > 0) return serverValue;
    const row =
      snapshot.marketData?.[itemHrid]?.[enhancementLevel] ??
      snapshot.marketData?.[itemHrid]?.[String(enhancementLevel)];
    const ask = Number(row?.a) > 0 ? Number(row.a) : 0;
    const bid = Number(row?.b) > 0 ? Number(row.b) : 0;
    if (ask > 0 && bid > 0) return (ask + bid) / 2;
    return ask || bid || 0;
  },

  // 公平价值与 MWITools 一致：官方市场价值（marketItemValues）优先，其次左右报价平均，最后单侧报价。
  _fairValue(itemHrid, enhancementLevel = 0) {
    if (itemHrid === '/items/coin') return 1;
    const serverValue = this.marketService.getMarketValue?.(itemHrid, enhancementLevel) || 0;
    if (serverValue > 0) return serverValue;
    const row = this.marketService.getMarketRow(itemHrid, enhancementLevel);
    const ask = Number(row?.a) > 0 ? Number(row.a) : 0;
    const bid = Number(row?.b) > 0 ? Number(row.b) : 0;
    if (ask > 0 && bid > 0) return (ask + bid) / 2;
    return ask || bid || 0;
  },

  _classifyEquippedItem(item, clientData) {
    const locationDetail = clientData.itemLocationDetailMap?.[item.itemLocationHrid];
    const equipmentDetail = clientData.itemDetailMap?.[item.itemHrid]?.equipmentDetail;
    const isTool = locationDetail?.isTool === true;
    const hasStats = (stats) => Boolean(stats && Object.keys(stats).length);
    return {
      isTool,
      isCombat:
        !isTool && (hasStats(equipmentDetail?.combatStats) || hasStats(equipmentDetail?.combatEnhancementBonuses)),
      isSkilling:
        isTool || hasStats(equipmentDetail?.noncombatStats) || hasStats(equipmentDetail?.noncombatEnhancementBonuses)
    };
  },

  // 单件装备估值：强化装备按 v26 强化计划成本，与公平价值偏差不超过 20% 时仍用公平价值；
  // 背部装备与 v26.4.28 getEnhancedEquipmentCost 一致：强制保护之镜但允许贤者之镜方案。
  _getItemValue(item, clientData, context = {cache: new Map(), visited: new Set()}) {
    const enhancementLevel = Number(item.enhancementLevel || 0);
    const fairValue = this._assetFairValue(item.itemHrid, enhancementLevel);
    const backEquipment = this._isBackEquipment(item.itemHrid, item.itemLocationHrid, clientData);
    if (enhancementLevel > 0 && clientData.itemDetailMap?.[item.itemHrid]?.equipmentDetail) {
      const plan = this._calculateV26EnhancementPlan(
        item.itemHrid,
        enhancementLevel,
        clientData,
        {
          forcedProtectionItemHrid: backEquipment ? '/items/mirror_of_protection' : null,
          allowPhilosopherMirror: true
        },
        context
      );
      const enhancementCost = plan?.status === 'complete' && plan.totalCost > 0 ? plan.totalCost : 0;
      if (enhancementCost > 0) {
        const deviation =
          fairValue > 0 ? Math.abs(fairValue - enhancementCost) / enhancementCost : Number.POSITIVE_INFINITY;
        return fairValue > 0 && deviation <= 0.2 ? fairValue : enhancementCost;
      }
      // 与 MWITools getAssetValueInternal 一致：强化计划不可用时，有直接公平价值就直接采用。
      if (fairValue > 0) return fairValue;
    }
    if (backEquipment && item.itemHrid.endsWith('_refined')) {
      return this._v26AcquisitionCostValue(item.itemHrid, enhancementLevel, clientData, context);
    }
    if (fairValue > 0) return fairValue;
    const fallbackValue = Math.max(
      backEquipment ? 0 : this._v26ShopAcquisitionValue(item.itemHrid, enhancementLevel, clientData, context),
      this._v26RefinedAcquisitionValue(item.itemHrid, enhancementLevel, clientData, context),
      this._v26OpenableValue(item.itemHrid, clientData, context)
    );
    return fallbackValue > 0 ? fallbackValue : Number(clientData.itemDetailMap?.[item.itemHrid]?.sellPrice) || 0;
  },

  // 装备分按战斗装备、生活工具、生活装备三类分别汇总，口径与 MWITools 一致。
  _calculateGearScores(cardData, clientData, context = {cache: new Map(), visited: new Set()}) {
    const scores = {combatEquipment: 0, skillingTools: 0, skillingEquipment: 0};
    const equipment = cardData.player?.equipment || cardData.player?.characterItems || [];
    for (const item of equipment) {
      if (item.itemLocationHrid === '/item_locations/inventory') continue;
      const classification = this._classifyEquippedItem(item, clientData);
      if (!classification.isTool && !classification.isCombat && !classification.isSkilling) continue;
      const value = Number(item.count ?? 1) * this._getItemValue(item, clientData, context);
      if (!(value > 0)) continue;
      if (classification.isCombat) scores.combatEquipment += value;
      if (classification.isTool) scores.skillingTools += value;
      else if (classification.isSkilling) scores.skillingEquipment += value;
    }
    for (const key of Object.keys(scores)) scores[key] /= 1_000_000;
    return scores;
  },

  // 单物品评分（着装评分口径）：装备/技能/房屋各自的分值（折算到 M），供名片物品悬浮提示使用。
  _calculateNewItemScores(cardData, clientData) {
    const context = {cache: new Map(), visited: new Set()};
    const items = {};
    const equipment = cardData.player?.equipment || cardData.player?.characterItems || [];
    for (const item of equipment) {
      if (item.itemLocationHrid === '/item_locations/inventory') continue;
      if (!item.itemHrid) continue;
      const value = Number(item.count ?? 1) * this._getItemValue(item, clientData, context);
      if (!(value > 0)) continue;
      items[`${item.itemHrid}::${Number(item.enhancementLevel || 0)}::${item.itemLocationHrid}`] = value / 1_000_000;
    }
    const abilities = {};
    this._getScoreAbilities(cardData).forEach((ability) => {
      if (!ability.abilityHrid) return;
      const cost = this._calculateV26AbilityCost(ability, clientData);
      if (!(cost > 0)) return;
      abilities[`${ability.abilityHrid}::${Number(ability.level || 0)}`] = cost / 1_000_000;
    });
    const houses = {};
    Object.entries(cardData.characterHouseRoomMap || cardData.houseRooms || {}).forEach(
      ([
        key, room
      ]) => {
        const houseRoomHrid = room?.houseRoomHrid || (key.startsWith('/house_rooms/') ? key : '');
        const level = Number(typeof room === 'object' ? room?.level : room) || 0;
        if (!houseRoomHrid || level <= 0) return;
        const cost = this._calculateV26HouseRoomCost(houseRoomHrid, level, clientData);
        if (!(cost > 0)) return;
        houses[houseRoomHrid] = cost / 1_000_000;
      }
    );
    return {items, abilities, houses};
  },

  // 房屋分按房间可用动作类型分为战斗/生活两类，造价逐级按公平价值累加，口径与 MWITools 一致。
  _calculateHouseScores(cardData, clientData) {
    let combat = 0;
    let skilling = 0;
    let all = 0;
    Object.entries(cardData.characterHouseRoomMap || cardData.houseRooms || {}).forEach(
      ([
        key, room
      ]) => {
        const houseRoomHrid = room?.houseRoomHrid || (key.startsWith('/house_rooms/') ? key : '');
        const level = Number(typeof room === 'object' ? room?.level : room) || 0;
        if (!houseRoomHrid || level <= 0) return;
        const houseDetail = clientData.houseRoomDetailMap[houseRoomHrid];
        if (!houseDetail) return;
        const usableInActionTypeMap = houseDetail.usableInActionTypeMap || {};
        const isCombat = Boolean(usableInActionTypeMap['/action_types/combat']);
        const isSkilling = Object.entries(usableInActionTypeMap).some(
          ([
            actionTypeHrid, isUsable
          ]) => actionTypeHrid !== '/action_types/combat' && Boolean(isUsable)
        );
        const value = this._calculateV26HouseRoomCost(houseRoomHrid, level, clientData) / 1_000_000;
        all += value;
        if (isCombat) combat += value;
        if (isSkilling) skilling += value;
      }
    );
    return {combat, skilling, all};
  },

  // 单个房间造价（着装评分口径）：逐级材料按公平价值累加。
  _calculateV26HouseRoomCost(houseRoomHrid, level, clientData) {
    const houseDetail = clientData.houseRoomDetailMap[houseRoomHrid];
    if (!houseDetail) return 0;
    let cost = 0;
    const upgradeCostsMap = houseDetail.upgradeCostsMap || {};
    for (let currentLevel = 1; currentLevel <= level; currentLevel++) {
      (upgradeCostsMap[currentLevel] || []).forEach((item) => {
        cost += Number(item.count || 0) * this._fairValue(item.itemHrid);
      });
    }
    return cost;
  },

  // 技能分按等级所需经验折算技能书数量（8 个基础技能每本 50 经验，其余 500），再按公平价值计价。
  _calculateNewAbilityScore(abilities, clientData) {
    let cost = 0;
    abilities.forEach((ability) => {
      cost += this._calculateV26AbilityCost(ability, clientData);
    });
    return cost / 1_000_000;
  },

  // 单个技能的技能书成本（着装评分口径）。
  _calculateV26AbilityCost(ability, clientData) {
    const basicAbilityIds = [
      'poke', 'scratch', 'smack', 'quick_shot', 'water_strike',
      'fireball', 'entangle', 'minor_heal'
    ];
    const targetLevel = Number(ability.level || 0);
    const experience = Number(clientData.levelExperienceTable[targetLevel] || 0);
    const experiencePerBook = basicAbilityIds.some((id) => ability.abilityHrid?.includes(id)) ? 50 : 500;
    const bookCount = Number((experience / experiencePerBook + 1).toFixed(1));
    const itemHrid = String(ability.abilityHrid || '').replace('/abilities/', '/items/');
    const fairValue = this._fairValue(itemHrid, 0);
    return fairValue > 0 ? bookCount * fairValue : 0;
  },

  // 公会 Buff 当前等级（MWITools getGuildBuffLevel）：支持数组或按 hrid 索引的对象。
  _v26GuildBuffLevel(guildBuffHrid, levels) {
    const record = Array.isArray(levels)
      ? levels.find((value) => (value?.guildBuffHrid ?? value?.hrid) === guildBuffHrid)
      : levels?.[guildBuffHrid];
    const level = Number(typeof record === 'object' ? (record?.level ?? record?.currentLevel) : record);
    return Number.isSafeInteger(level) && level > 0 ? level : 0;
  },

  // 单个公会神龛增益的分值（着装评分口径）：按角色已解锁增益等级逐级累加代币与信用成本。
  // valid 为 false 表示数据不可估值（与聚合口径一致，该组整体不计入）。
  _calculateV26GuildShrineBuffValue(detail, buffLevel, clientData) {
    let value = 0;
    const levelCosts = detail.levelCosts;
    if (!levelCosts) return {value, valid: false};
    for (let level = 1; level <= buffLevel; level++) {
      const cost = levelCosts[level] ?? levelCosts[String(level)];
      if (!cost) return {value, valid: false};
      const guildTokenCount = Number(cost.guildTokenCost);
      if (guildTokenCount) {
        const tokenValue = this._v26GuildTokenValue(clientData);
        if (!(tokenValue > 0)) return {value, valid: false};
        value += guildTokenCount * tokenValue;
      }
      for (const creditCost of cost.creditCosts ?? []) {
        const count = Number(creditCost?.count);
        if (!count) continue;
        const creditValue = this._v26GuildCreditValue(creditCost.itemHrid, clientData);
        if (!(creditValue > 0)) return {value, valid: false};
        value += count * creditValue;
      }
    }
    return {value, valid: true};
  },

  // 公会神龛逐项明细：每个已激活公会增益一行，按角色已解锁增益等级展示，
  // 供评分明细浮层展示。
  _calculateV26ShrineDetails(cardData, clientData, _context = {cache: new Map(), visited: new Set()}) {
    if (cardData.shrineAvailable === false) return {battle: [], skilling: []};
    const levels = cardData.characterGuildBuffMap;
    const details = Object.values(clientData.guildBuffDetailMap || {});
    if (!levels || typeof levels !== 'object' || !details.length) return {battle: [], skilling: []};
    const out = {battle: [], skilling: []};
    for (const detail of details) {
      const guildBuffHrid = detail?.guildBuffHrid ?? detail?.hrid;
      if (!guildBuffHrid) continue;
      const buffLevel = this._v26GuildBuffLevel(guildBuffHrid, levels);
      if (!buffLevel) continue;
      if (typeof detail?.isCombat !== 'boolean') continue;
      const result = this._calculateV26GuildShrineBuffValue(detail, buffLevel, clientData);
      if (!result.valid || !(result.value > 0)) continue;
      out[detail.isCombat ? 'battle' : 'skilling'].push({
        hrid: guildBuffHrid,
        // 官方 UI 用 guildShrineNames.<神龛hrid> 显示名称（游戏无独立公会增益名称键）。
        shrineHrid: detail.shrineHrid,
        level: buffLevel,
        value: result.value / 1_000_000
      });
    }
    return out;
  },

  // 公会神龛分数（MWITools v26.4.14 起计入着装评分）：按公会 Buff 等级累加每级
  // 代币与信用成本，战斗/生活按 Buff 类型分组；任一组数据不可估值时该组为 null 不计入。
  // MWITools v26.4.28 的 getGuildShrineValues 直接使用角色已解锁增益等级，
  // 不按 guildBuildingLevelMap 的神龛建筑等级截断。代币与信用按其完整折算链估值。
  _v26GuildShrineScores(cardData, clientData, _context = {cache: new Map(), visited: new Set()}) {
    if (cardData.shrineAvailable === false) return {battle: null, skilling: null};
    const levels = cardData.characterGuildBuffMap;
    if (!levels || typeof levels !== 'object') return {battle: null, skilling: null};
    const details = Object.values(clientData.guildBuffDetailMap || {});
    if (!details.length) return {battle: null, skilling: null};
    const values = {battle: 0, skilling: 0};
    const valid = {battle: true, skilling: true};
    for (const detail of details) {
      const guildBuffHrid = detail?.guildBuffHrid ?? detail?.hrid;
      if (!guildBuffHrid) continue;
      const buffLevel = this._v26GuildBuffLevel(guildBuffHrid, levels);
      if (!buffLevel) continue;
      if (typeof detail?.isCombat !== 'boolean') return {battle: null, skilling: null};
      const group = detail.isCombat ? 'battle' : 'skilling';
      if (!valid[group]) continue;
      const result = this._calculateV26GuildShrineBuffValue(detail, buffLevel, clientData);
      if (!result.valid) {
        valid[group] = false;
        continue;
      }
      values[group] += result.value;
    }
    return {
      battle: valid.battle ? values.battle / 1_000_000 : null,
      skilling: valid.skilling ? values.skilling / 1_000_000 : null
    };
  }
};
