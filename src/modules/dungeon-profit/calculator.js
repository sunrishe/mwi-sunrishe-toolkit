import {COWBELL_BAG_FALLBACK_PRICE, COWBELL_TAX_MULTIPLIER, MARKET_TAX_MULTIPLIER} from '../../common/constants.js';

// 官方宝箱数量公式：Chests = 5 ÷ Party Size × (1 + Combat Drop Quantity)。
// 战斗掉落数量固定按 29.5% 处理，5 人基准下每车普通宝箱期望为 5/5 × 1.295 = 1.295。
const DUNGEON_COMBAT_DROP_QUANTITY = 0.295;
const DUNGEON_NORMAL_CHEST_EXPECTATION = 5 * (1 + DUNGEON_COMBAT_DROP_QUANTITY);

// dungeon-profit-calculation-methods
const dungeonProfitCalculationMethods = {
  calculate({
    actionHrid,
    difficultyTier = 0,
    partySize = 5,
    clearMinutes,
    dailyConsumablesCost = 0,
    useArtisanTea = false,
    useGuzzlingPouch = true,
    guzzlingLevel = 0,
    excludeBackEquipmentValue = false,
    excludeCowbellValue = false,
    applyMarketTax = true,
    customMode = false,
    customKeySource = 'materials',
    customBuySide = 'ask',
    customSellSide = 'ask'
  }) {
    const {DataHub} = this.ctx;
    const action = DataHub.getClientDataMap('actionDetailMap')?.[actionHrid];
    const dungeonInfo = action?.combatZoneInfo?.dungeonInfo;
    const minutes = Number(clearMinutes);
    if (!dungeonInfo || !(minutes > 0)) return null;

    const tier = Math.max(0, Math.min(2, Math.trunc(Number(difficultyTier) || 0)));
    const rewardDropTable = dungeonInfo.rewardDropTable || [];
    // 从当前官方奖励表读取精炼宝箱掉落条目并按新版难度系数缩放，避免继续沿用旧版 T1 系数。
    const refinementReward = rewardDropTable.find((drop) => String(drop.itemHrid || '').endsWith('_refinement_chest'));
    const refinementRate = refinementReward ? this.getDropRate(refinementReward, tier) : 0;
    const size = Math.max(1, Math.min(5, Math.trunc(Number(partySize) || 5)));
    const clears = (24 * 60) / minutes;
    // 官方公式：每车普通宝箱 = 5 ÷ 队伍人数 × (1 + 战斗掉落数量)。
    const normalPerRun = DUNGEON_NORMAL_CHEST_EXPECTATION / size;
    const refinementPerRun = normalPerRun * refinementRate;
    const totalChestPerRun = normalPerRun + refinementPerRun;
    const normalQuantity = clears * normalPerRun;
    const refinementQuantity = clears * refinementPerRun;
    const totalChestQuantity = normalQuantity + refinementQuantity;
    // 官方 rewardDropTable 同时含宝箱和通关概率掉落；后者独立于宝箱数量、队伍人数与开箱钥匙。
    const chestRewards = rewardDropTable.filter((drop) => String(drop.itemHrid || '').endsWith('_chest'));
    const directRewardDefinitions = rewardDropTable.filter((drop) => !String(drop.itemHrid || '').endsWith('_chest'));
    const createChestRewards = (normalChestQuantity, refinementChestQuantity) =>
      chestRewards.map((drop) => {
        const isRefinement = String(drop.itemHrid || '').endsWith('_refinement_chest');
        return {
          ...drop,
          isRefinement,
          quantity: isRefinement ? refinementChestQuantity : normalChestQuantity
        };
      });
    const rewards = createChestRewards(normalQuantity, refinementQuantity);
    const rewardsPerRun = createChestRewards(normalPerRun, refinementPerRun);
    const expectation = this.calculateExpectedChestDrops(rewards);
    const expectationPerRun = this.calculateExpectedChestDrops(rewardsPerRun);
    const directRewards = directRewardDefinitions.flatMap((drop) => {
      const quantityPerRun = this.getExpectedCount(drop, tier);
      const quantity = clears * quantityPerRun;
      if (!(quantity > 0)) return [];
      return [
        {
          itemHrid: drop.itemHrid,
          dropRate: this.getDropRate(drop, tier),
          minCount: Number(drop.minCount || 0),
          maxCount: Number(drop.maxCount || 0),
          quantityPerRun,
          quantity
        }
      ];
    });
    const directRewardQuantity = directRewards.reduce((sum, drop) => sum + drop.quantity, 0);
    const directDrops = new Map();
    directRewards.forEach((drop) => {
      directDrops.set(drop.itemHrid, Number(directDrops.get(drop.itemHrid) || 0) + drop.quantity);
    });
    const ticketHrid = dungeonInfo.keyItemHrid;
    const materialSettings = this.getMaterialSettings(useArtisanTea, useGuzzlingPouch, guzzlingLevel);
    const missingPrices = new Set();
    const tokenValues = this.getTokenValues(applyMarketTax);
    const outputOptions = {excludeBackEquipmentValue, excludeCowbellValue};
    const normalOutput = this.valueExpectedDrops(
      expectation.normalDrops,
      tokenValues,
      applyMarketTax,
      missingPrices,
      outputOptions
    );
    const refinementOutput = this.valueExpectedDrops(
      expectation.refinementDrops,
      tokenValues,
      applyMarketTax,
      missingPrices,
      outputOptions
    );
    const directRewardOutput = this.valueExpectedDrops(
      directDrops,
      tokenValues,
      applyMarketTax,
      missingPrices,
      outputOptions
    );
    const allDrops = new Map(expectation.normalDrops);
    expectation.refinementDrops.forEach((quantity, itemHrid) => {
      allDrops.set(itemHrid, Number(allDrops.get(itemHrid) || 0) + quantity);
    });
    directDrops.forEach((quantity, itemHrid) => {
      allDrops.set(itemHrid, Number(allDrops.get(itemHrid) || 0) + quantity);
    });
    const totalOutput = this.valueExpectedDrops(allDrops, tokenValues, applyMarketTax, missingPrices, outputOptions);
    // 每日宝箱产出完全按市场 bid/ask 报价税前估值：不扣任何税（牛铃/牛铃袋也不扣），也不使用官方市场价值。
    const pretaxTokenValues = this.getTokenValues(undefined);
    const normalPretaxOutput = this.valueExpectedDrops(
      expectation.normalDrops,
      pretaxTokenValues,
      undefined,
      missingPrices,
      outputOptions
    );
    const refinementPretaxOutput = this.valueExpectedDrops(
      expectation.refinementDrops,
      pretaxTokenValues,
      undefined,
      missingPrices,
      outputOptions
    );
    const directRewardPretaxOutput = this.valueExpectedDrops(
      directDrops,
      pretaxTokenValues,
      undefined,
      missingPrices,
      outputOptions
    );
    // 宝箱掉落物表格：官方宝箱直接掉落条目，固定按税前报价估值，不递归展开嵌套宝箱。
    const dropTable = this.buildDropTable(
      expectation,
      allDrops,
      normalQuantity,
      refinementQuantity,
      pretaxTokenValues,
      missingPrices,
      {...outputOptions, directRewards, dailyRuns: clears}
    );
    const createOpeningKeyQuantities = (dailyKeys, perRunKeys) =>
      [
        ...new Set([
          ...dailyKeys.keys(), ...perRunKeys.keys()
        ])
      ].map((itemHrid) => ({
        itemHrid,
        quantity: dailyKeys.get(itemHrid) || 0,
        quantityPerRun: perRunKeys.get(itemHrid) || 0
      }));
    const openingKeyQuantities = createOpeningKeyQuantities(expectation.openingKeys, expectationPerRun.openingKeys);
    const normalOpeningKeyQuantities = createOpeningKeyQuantities(
      expectation.normalOpeningKeys,
      expectationPerRun.normalOpeningKeys
    );
    const refinementOpeningKeyQuantities = createOpeningKeyQuantities(
      expectation.refinementOpeningKeys,
      expectationPerRun.refinementOpeningKeys
    );

    const ticketQuantity = normalQuantity;
    const ticketQuantityPerRun = normalPerRun;
    const openingKeyQuantity = openingKeyQuantities.reduce((sum, key) => sum + key.quantity, 0);
    const openingKeyQuantityPerRun = openingKeyQuantities.reduce((sum, key) => sum + key.quantityPerRun, 0);
    const dailyConsumablesCostCoins = Math.max(0, Number(dailyConsumablesCost) || 0) * 1_000_000;
    const totalRevenueConservative = totalOutput.bidTotal;
    const totalRevenueOptimistic = totalOutput.askTotal;
    // 两种钥匙来源共享宝箱产出，分别计算制作成本和成品购买成本。
    const buildCostScenario = (costMode) => {
      const ticketPrices = {
        ask: this.getCostPrice(ticketHrid, 'ask', costMode, materialSettings.materialMultiplier),
        bid: this.getCostPrice(ticketHrid, 'bid', costMode, materialSettings.materialMultiplier)
      };
      this.collectMissingCostPrices(ticketHrid, costMode, missingPrices);
      const openingKeys = openingKeyQuantities.map((key) => {
        const ask = this.getCostPrice(key.itemHrid, 'ask', costMode, materialSettings.materialMultiplier);
        const bid = this.getCostPrice(key.itemHrid, 'bid', costMode, materialSettings.materialMultiplier);
        this.collectMissingCostPrices(key.itemHrid, costMode, missingPrices);
        return {...key, ask, bid};
      });
      const ticketCostConservative = ticketQuantity * ticketPrices.ask;
      const ticketCostOptimistic = ticketQuantity * ticketPrices.bid;
      const openingCostConservative = openingKeys.reduce((sum, key) => sum + key.quantity * key.ask, 0);
      const openingCostOptimistic = openingKeys.reduce((sum, key) => sum + key.quantity * key.bid, 0);
      // 普通宝箱和精炼宝箱分别归集开箱钥匙成本，避免两类宝箱互相分摊。
      const openingKeyPriceMap = new Map(
        openingKeys.map((key) => [
          key.itemHrid, key
        ])
      );
      const calculateOpeningCost = (keys, side) =>
        keys.reduce((sum, key) => sum + key.quantity * Number(openingKeyPriceMap.get(key.itemHrid)?.[side] || 0), 0);
      const normalOpeningCostConservative = calculateOpeningCost(normalOpeningKeyQuantities, 'ask');
      const normalOpeningCostOptimistic = calculateOpeningCost(normalOpeningKeyQuantities, 'bid');
      const refinementOpeningCostConservative = calculateOpeningCost(refinementOpeningKeyQuantities, 'ask');
      const refinementOpeningCostOptimistic = calculateOpeningCost(refinementOpeningKeyQuantities, 'bid');
      const totalCostConservative = ticketCostConservative + openingCostConservative + dailyConsumablesCostCoins;
      const totalCostOptimistic = ticketCostOptimistic + openingCostOptimistic + dailyConsumablesCostCoins;
      // 门票只归入普通宝箱成本；精炼宝箱仅扣除对应的开箱钥匙成本。
      const normalChestDailyProfitConservative =
        normalOutput.bidTotal - ticketCostConservative - normalOpeningCostConservative;
      const normalChestDailyProfitOptimistic =
        normalOutput.askTotal - ticketCostOptimistic - normalOpeningCostOptimistic;
      const refinementChestDailyProfitConservative = refinementOutput.bidTotal - refinementOpeningCostConservative;
      const refinementChestDailyProfitOptimistic = refinementOutput.askTotal - refinementOpeningCostOptimistic;
      const normalChestUnitProfitConservative =
        normalQuantity > 0 ? normalChestDailyProfitConservative / normalQuantity : 0;
      const normalChestUnitProfitOptimistic =
        normalQuantity > 0 ? normalChestDailyProfitOptimistic / normalQuantity : 0;
      const refinementChestUnitProfitConservative =
        refinementQuantity > 0 ? refinementChestDailyProfitConservative / refinementQuantity : 0;
      const refinementChestUnitProfitOptimistic =
        refinementQuantity > 0 ? refinementChestDailyProfitOptimistic / refinementQuantity : 0;
      const profitConservative =
        normalChestDailyProfitConservative +
        refinementChestDailyProfitConservative +
        directRewardOutput.bidTotal -
        dailyConsumablesCostCoins;
      const profitOptimistic =
        normalChestDailyProfitOptimistic +
        refinementChestDailyProfitOptimistic +
        directRewardOutput.askTotal -
        dailyConsumablesCostCoins;
      return {
        ticketPrices,
        openingKeys,
        ticketCostConservative,
        ticketCostOptimistic,
        openingCostConservative,
        openingCostOptimistic,
        normalOpeningCostConservative,
        normalOpeningCostOptimistic,
        refinementOpeningCostConservative,
        refinementOpeningCostOptimistic,
        totalCostConservative,
        totalCostOptimistic,
        normalChestUnitProfitConservative,
        normalChestUnitProfitOptimistic,
        refinementChestUnitProfitConservative,
        refinementChestUnitProfitOptimistic,
        profitConservative,
        profitOptimistic,
        profitPerRunConservative: clears > 0 ? profitConservative / clears : 0,
        profitPerRunOptimistic: clears > 0 ? profitOptimistic / clears : 0
      };
    };
    const costScenarios = {materials: buildCostScenario('materials'), market: buildCostScenario('market')};
    // 自定义模式复用已计算的制作/购买成本；买入和卖出档位独立组合，不重复计算宝箱产出。
    const keySource = customKeySource === 'market' ? 'market' : 'materials';
    const buySide = customBuySide === 'bid' ? 'bid' : 'ask';
    const sellSide = customSellSide === 'bid' ? 'bid' : 'ask';
    const selectedCosts = costScenarios[keySource];
    const isAskBuy = buySide === 'ask';
    const ticketCost = isAskBuy ? selectedCosts.ticketCostConservative : selectedCosts.ticketCostOptimistic;
    const openingCost = isAskBuy ? selectedCosts.openingCostConservative : selectedCosts.openingCostOptimistic;
    const normalOpeningCost = isAskBuy
      ? selectedCosts.normalOpeningCostConservative
      : selectedCosts.normalOpeningCostOptimistic;
    const refinementOpeningCost = isAskBuy
      ? selectedCosts.refinementOpeningCostConservative
      : selectedCosts.refinementOpeningCostOptimistic;
    const normalRevenue = sellSide === 'ask' ? normalOutput.askTotal : normalOutput.bidTotal;
    const refinementRevenue = sellSide === 'ask' ? refinementOutput.askTotal : refinementOutput.bidTotal;
    const directRewardRevenue = sellSide === 'ask' ? directRewardOutput.askTotal : directRewardOutput.bidTotal;
    const normalChestDailyProfit = normalRevenue - ticketCost - normalOpeningCost;
    const refinementChestDailyProfit = refinementRevenue - refinementOpeningCost;
    const profit =
      normalChestDailyProfit + refinementChestDailyProfit + directRewardRevenue - dailyConsumablesCostCoins;
    const customScenario = {
      keySource,
      buySide,
      sellSide,
      ticketPrice: selectedCosts.ticketPrices[buySide],
      openingKeyPrice: selectedCosts.openingKeys[0]?.[buySide] || 0,
      ticketCost,
      openingCost,
      totalCost: ticketCost + openingCost + dailyConsumablesCostCoins,
      normalChestUnitProfit: normalQuantity > 0 ? normalChestDailyProfit / normalQuantity : 0,
      refinementChestUnitProfit: refinementQuantity > 0 ? refinementChestDailyProfit / refinementQuantity : 0,
      profit,
      profitPerRun: clears > 0 ? profit / clears : 0
    };

    return {
      action,
      difficultyTier: tier,
      partySize: size,
      clears,
      ticketHrid,
      ticketQuantity,
      ticketQuantityPerRun,
      normalPerRun,
      refinementPerRun,
      totalChestPerRun,
      normalQuantity,
      refinementQuantity,
      totalChestQuantity,
      directRewards,
      directRewardQuantity,
      directRewardRevenueConservative: directRewardOutput.bidTotal,
      directRewardRevenueOptimistic: directRewardOutput.askTotal,
      openingKeys: openingKeyQuantities,
      openingKeyQuantity,
      openingKeyQuantityPerRun,
      expectedDrops: totalOutput.items,
      normalRevenueConservative: normalOutput.bidTotal,
      normalRevenueOptimistic: normalOutput.askTotal,
      refinementRevenueConservative: refinementOutput.bidTotal,
      refinementRevenueOptimistic: refinementOutput.askTotal,
      normalChestOutputConservative: normalPretaxOutput.bidTotal,
      normalChestOutputOptimistic: normalPretaxOutput.askTotal,
      refinementChestOutputConservative: refinementPretaxOutput.bidTotal,
      refinementChestOutputOptimistic: refinementPretaxOutput.askTotal,
      directRewardOutputConservative: directRewardPretaxOutput.bidTotal,
      directRewardOutputOptimistic: directRewardPretaxOutput.askTotal,
      totalRevenueConservative,
      totalRevenueOptimistic,
      dropTable,
      dailyConsumablesCost: dailyConsumablesCostCoins,
      costScenarios,
      customMode: Boolean(customMode),
      customScenario,
      ...materialSettings,
      missingPrices: [
        ...missingPrices
      ]
    };
  }
};

// dungeon-profit-data-methods
const dungeonProfitDataMethods = {
  getDungeons() {
    const {DataHub} = this.ctx;
    return Object.values(DataHub.getClientDataMap('actionDetailMap'))
      .filter((action) => action?.combatZoneInfo?.isDungeon && action?.combatZoneInfo?.dungeonInfo)
      .sort((left, right) => Number(left.sortIndex || 0) - Number(right.sortIndex || 0));
  },

  getDropRate(drop, difficultyTier = 0) {
    if (!drop) return 0;
    const tier = Math.max(0, Math.trunc(Number(difficultyTier) || 0));
    const scaledRate = Array.isArray(drop.dropRate)
      ? Number(drop.dropRate[tier] || 0)
      : (Number(drop.dropRate || 0) + Number(drop.dropRatePerDifficultyTier || 0) * tier) * (1 + 0.2 * tier);
    return Math.max(0, Math.min(1, scaledRate));
  },

  getExpectedCount(drop, difficultyTier = 0) {
    if (!drop) return 0;
    const averageCount = (Number(drop.minCount || 0) + Number(drop.maxCount || 0)) / 2;
    return this.getDropRate(drop, difficultyTier) * averageCount;
  }
};

// dungeon-profit-pricing-methods
const dungeonProfitPricingMethods = {
  getDirectPrice(itemHrid, side, applyMarketTax) {
    if (itemHrid === '/items/coin') return 1;
    const special = this.specialPriceSources[itemHrid];
    const marketHrid = special?.itemHrid || itemHrid;
    // 市场税率倍率：普通物品按 MARKET_TAX_MULTIPLIER，牛铃袋按 COWBELL_TAX_MULTIPLIER。
    // 挂单价缺失时按 bid 反推 ask 挂单价恒用该倍率还原，与“收益扣除市场税”选项无关。
    const marketTaxMultiplier =
      marketHrid === '/items/bag_of_10_cowbells' ? COWBELL_TAX_MULTIPLIER : MARKET_TAX_MULTIPLIER;
    // 开启市场税时普通物品按 4%、牛铃袋按 18% 分别扣税；
    // 未开启（或第三参缺省的成本/产出估值）时所有物品都按报价不扣税，牛铃袋也不例外。
    const taxMultiplier = applyMarketTax
      ? marketHrid === '/items/bag_of_10_cowbells'
        ? COWBELL_TAX_MULTIPLIER
        : MARKET_TAX_MULTIPLIER
      : 1;
    const row = this.marketService.getMarketRow(marketHrid, 0);
    const getPositivePrice = (rawValue) => {
      const value = Number(rawValue);
      return Number.isFinite(value) && value > 0 ? value : 0;
    };
    let value = getPositivePrice(side === 'ask' ? row?.a : row?.b);
    if (!value && side === 'ask') {
      const bid = getPositivePrice(row?.b);
      if (bid) value = Math.ceil(bid / marketTaxMultiplier);
    }
    if (!value) value = getPositivePrice(row?.p);
    // 牛铃袋连挂单与最近成交也缺失时按参考兜底价估值，牛铃经 divisor 同步继承，避免宝箱牛铃收益算成 0；
    // 其余物品不使用官方市场价值（marketItemValues），缺价按 0 处理并在界面提示。
    if (!value && marketHrid === '/items/bag_of_10_cowbells') {
      value = COWBELL_BAG_FALLBACK_PRICE;
    }
    if (value > 0 && taxMultiplier < 1) {
      value = Math.floor(value * taxMultiplier);
    }
    return value / (special?.divisor || 1);
  },

  getProductionRecipe(itemHrid) {
    const {DataHub} = this.ctx;
    const clientData = DataHub.getClientData() || {};
    if (this.recipeCache?.clientData !== clientData) {
      const recipes = new Map();
      Object.values(clientData.actionDetailMap || {}).forEach((action) => {
        if (!Array.isArray(action?.inputItems) || !Array.isArray(action?.outputItems)) return;
        action.outputItems.forEach((output) => {
          if (output?.itemHrid && Number(output.count) > 0 && !recipes.has(output.itemHrid)) {
            recipes.set(output.itemHrid, {action, outputCount: Number(output.count)});
          }
        });
      });
      this.recipeCache = {clientData, recipes};
    }
    return this.recipeCache.recipes.get(itemHrid) || null;
  },

  getMaterialSettings(useArtisanTea, useGuzzlingPouch = true, guzzlingLevel = 0) {
    const {DataHub} = this.ctx;
    if (!useArtisanTea) return {materialMultiplier: 1, artisan: 0, drinkConcentration: 0};
    const itemMap = DataHub.getClientDataMap('itemDetailMap');
    const artisanTea = itemMap?.['/items/artisan_tea'];
    const artisanBuff = artisanTea?.consumableDetail?.buffs?.find((buff) => buff.typeHrid === '/buff_types/artisan');
    const guzzlingPouch = itemMap?.['/items/guzzling_pouch']?.equipmentDetail;
    const level = Math.max(0, Math.min(20, Math.trunc(Number(guzzlingLevel) || 0)));
    const baseConcentration = Number(guzzlingPouch?.noncombatStats?.drinkConcentration || 0);
    const concentrationPerLevel = Number(guzzlingPouch?.noncombatEnhancementBonuses?.drinkConcentration || 0);
    const drinkConcentration = useGuzzlingPouch ? baseConcentration + level * concentrationPerLevel : 0;
    const artisan = Math.max(0, Math.min(1, Number(artisanBuff?.flatBoost || 0) * (1 + drinkConcentration)));
    return {materialMultiplier: 1 - artisan, artisan, drinkConcentration};
  },

  getCostPrice(itemHrid, side, costMode, materialMultiplier) {
    if (costMode !== 'materials') return this.getDirectPrice(itemHrid, side);
    const recipe = this.getProductionRecipe(itemHrid);
    if (!recipe) return 0;
    return recipe.action.inputItems.reduce((sum, input) => {
      const countPerItem = Number(input.count || 0) / recipe.outputCount;
      return sum + countPerItem * materialMultiplier * this.getDirectPrice(input.itemHrid, side);
    }, 0);
  },

  collectMissingCostPrices(itemHrid, costMode, missing) {
    if (costMode !== 'materials') {
      if (!this.getDirectPrice(itemHrid, 'ask') && !this.getDirectPrice(itemHrid, 'bid')) missing.add(itemHrid);
      return;
    }
    const recipe = this.getProductionRecipe(itemHrid);
    if (!recipe) {
      missing.add(itemHrid);
      return;
    }
    recipe.action.inputItems.forEach((input) => {
      if (input.itemHrid === '/items/coin') return;
      if (!this.getDirectPrice(input.itemHrid, 'ask') && !this.getDirectPrice(input.itemHrid, 'bid')) {
        missing.add(input.itemHrid);
      }
    });
  },

  isBackEquipment(itemHrid) {
    const {DataHub} = this.ctx;
    const item = DataHub.getClientDataMap('itemDetailMap')?.[itemHrid];
    return item?.equipmentDetail?.type === '/equipment_types/back';
  },

  // 牛铃不可交易，价格由牛铃袋市场价折算（÷10）；牛铃袋本身就是 10 个牛铃，两者同属牛铃收益，
  // “牛铃不计算收益”勾选后一并按 0 估值，避免只排除牛铃而牛铃袋仍计收益的口径分裂。
  isCowbellItem(itemHrid) {
    return itemHrid === '/items/cowbell' || itemHrid === '/items/bag_of_10_cowbells';
  }
};

// dungeon-profit-expectation-methods
const dungeonProfitExpectationMethods = {
  calculateExpectedChestDrops(rewards) {
    const {DataHub} = this.ctx;
    const clientData = DataHub.getClientData() || {};
    const lootMap = clientData.openableLootDropMap || {};
    const itemMap = clientData.itemDetailMap || {};
    const normalDrops = new Map();
    const refinementDrops = new Map();
    const normalEntryTriggers = new Map();
    const refinementEntryTriggers = new Map();
    const openingKeys = new Map();
    const normalOpeningKeys = new Map();
    const refinementOpeningKeys = new Map();
    const addDrop = (target, itemHrid, quantity) => {
      target.set(itemHrid, Number(target.get(itemHrid) || 0) + quantity);
    };
    // 掉落物表格按官方宝箱的掉落物列表直接展示，不递归展开：普通/精炼宝箱各自列出直接掉落条目
    // （条目键 = 物品 + 生效掉率 + 数量区间，同一物品多条掉落分别成行），每条目记录期望触发次数。
    // 递归展开（含嵌套宝箱）仍用于收益计算，与掉落表展示是两套口径。
    const collectDirectEntries = (itemHrid, quantity, target) => {
      const drops = itemHrid === '/items/bag_of_10_cowbells' ? null : lootMap[itemHrid];
      if (!Array.isArray(drops)) {
        addDrop(target, `${itemHrid}\u0000${1}\u0000${1}\u0000${1}`, quantity);
        return;
      }
      drops.forEach((drop) => {
        const dropRate = this.getDropRate(drop);
        const triggers = quantity * dropRate;
        if (triggers <= 0) return;
        const dropKey = `${drop.itemHrid}\u0000${dropRate}\u0000${drop.minCount}\u0000${drop.maxCount}`;
        addDrop(target, dropKey, triggers);
      });
    };
    // 递归展开宝箱内容（嵌套宝箱继续展开）用于收益估值：按最终物品合并，牛铃袋不展开成牛铃。
    const expandChest = (itemHrid, quantity, target, targetOpeningKeys, stack = new Set()) => {
      if (!(quantity > 0)) return;
      const drops = itemHrid === '/items/bag_of_10_cowbells' ? null : lootMap[itemHrid];
      if (!Array.isArray(drops)) {
        addDrop(target, itemHrid, quantity);
        return;
      }
      const keyHrid = itemMap[itemHrid]?.openKeyItemHrid;
      if (keyHrid) {
        addDrop(openingKeys, keyHrid, quantity);
        addDrop(targetOpeningKeys, keyHrid, quantity);
      }
      if (stack.has(itemHrid)) {
        addDrop(target, itemHrid, quantity);
        return;
      }
      stack.add(itemHrid);
      drops.forEach((drop) => {
        const dropRate = this.getDropRate(drop);
        const expectedQuantity = quantity * dropRate * ((Number(drop.minCount || 0) + Number(drop.maxCount || 0)) / 2);
        if (expectedQuantity > 0) {
          expandChest(drop.itemHrid, expectedQuantity, target, targetOpeningKeys, stack);
        }
      });
      stack.delete(itemHrid);
    };

    rewards.forEach((reward) => {
      const target = reward.isRefinement ? refinementDrops : normalDrops;
      const targetOpeningKeys = reward.isRefinement ? refinementOpeningKeys : normalOpeningKeys;
      const entryTarget = reward.isRefinement ? refinementEntryTriggers : normalEntryTriggers;
      collectDirectEntries(reward.itemHrid, reward.quantity, entryTarget);
      expandChest(reward.itemHrid, reward.quantity, target, targetOpeningKeys);
    });

    return {
      normalDrops,
      refinementDrops,
      normalEntryTriggers,
      refinementEntryTriggers,
      openingKeys,
      normalOpeningKeys,
      refinementOpeningKeys
    };
  },

  expandChestItems(itemHrid, quantity) {
    // 递归展开宝箱内容（嵌套宝箱继续展开）用于掉落表宝箱行估值，牛铃袋不展开成牛铃。
    const {DataHub} = this.ctx;
    const clientData = DataHub.getClientData() || {};
    const lootMap = clientData.openableLootDropMap || {};
    const target = new Map();
    const addDrop = (map, key, count) => {
      map.set(key, Number(map.get(key) || 0) + count);
    };
    const expand = (chestHrid, count, stack = new Set()) => {
      if (!(count > 0)) return;
      const drops = chestHrid === '/items/bag_of_10_cowbells' ? null : lootMap[chestHrid];
      if (!Array.isArray(drops)) {
        addDrop(target, chestHrid, count);
        return;
      }
      if (stack.has(chestHrid)) {
        addDrop(target, chestHrid, count);
        return;
      }
      stack.add(chestHrid);
      drops.forEach((drop) => {
        const dropRate = this.getDropRate(drop);
        const expectedCount = count * dropRate * ((Number(drop.minCount || 0) + Number(drop.maxCount || 0)) / 2);
        if (expectedCount > 0) {
          expand(drop.itemHrid, expectedCount, stack);
        }
      });
      stack.delete(chestHrid);
    };
    expand(itemHrid, quantity);
    return target;
  },

  getTokenValues(applyMarketTax) {
    const {DataHub} = this.ctx;
    const clientData = DataHub.getClientData() || {};
    const marketData = this.marketService.marketData;
    if (
      this.valuationCache?.clientData === clientData &&
      this.valuationCache?.marketData === marketData &&
      this.valuationCache?.applyMarketTax === applyMarketTax
    ) {
      return this.valuationCache.tokenValues;
    }
    const tokenValues = {ask: new Map(), bid: new Map()};
    for (let iteration = 0; iteration < 20; iteration++) {
      Object.values(clientData.shopItemDetailMap || {}).forEach((shopItem) => {
        const costs = Array.isArray(shopItem?.costs) ? shopItem.costs : [];
        if (!costs.length) return;
        [
          'ask', 'bid'
        ].forEach((side) => {
          const outputValue =
            tokenValues[side].get(shopItem.itemHrid) || this.getDirectPrice(shopItem.itemHrid, side, applyMarketTax);
          costs.forEach((cost) => {
            if (!cost?.itemHrid || cost.itemHrid === '/items/coin' || Number(cost.count) <= 0) return;
            const value = outputValue / (costs.length * Number(cost.count));
            if (value > Number(tokenValues[side].get(cost.itemHrid) || 0)) {
              tokenValues[side].set(cost.itemHrid, value);
            }
          });
        });
      });
    }
    this.valuationCache = {clientData, marketData, applyMarketTax, tokenValues};
    return tokenValues;
  },

  buildDropTable(expectation, allDrops, normalQuantity, refinementQuantity, tokenValues, missing, options = {}) {
    // 单价完全按市场报价税前估值，不扣任何税，也不随“收益扣除市场税”选项变化。
    const output = this.valueExpectedDrops(allDrops, tokenValues, undefined, missing, options);
    // 先按物品合并估值，取出每种物品的税前单价，再按官方宝箱直接掉落条目分别成行。
    const itemPriceMap = new Map(
      output.items.map((item) => [
        item.itemHrid, item
      ])
    );
    const {DataHub} = this.ctx;
    const clientData = DataHub.getClientData() || {};
    const lootMap = clientData.openableLootDropMap || {};
    // 宝箱行（本身仍出现在开箱掉落物列表中的物品）按展开后的最终物品税前估值，避免显示 0。
    const chestValueCache = new Map();
    const getChestUnitValue = (itemHrid) => {
      if (!chestValueCache.has(itemHrid)) {
        const expanded = this.expandChestItems(itemHrid, 1);
        const valued = expanded.size
          ? this.valueExpectedDrops(expanded, tokenValues, undefined, missing, options)
          : {askTotal: 0, bidTotal: 0};
        chestValueCache.set(itemHrid, {ask: valued.askTotal, bid: valued.bidTotal});
      }
      return chestValueCache.get(itemHrid);
    };
    // 掉率显示官方生效掉率（打开该宝箱的掉率），期望数量 = 期望触发次数 × 平均掉落数量。
    const buildRows = (entryTriggers, chestType) =>
      [
        ...entryTriggers.entries()
      ].map(
        ([
          dropKey, triggers
        ]) => {
          const parts = dropKey.split('\u0000');
          const itemHrid = parts[0];
          const dropRate = Number(parts[1] || 0);
          const minCount = Number(parts[2] || 0);
          const maxCount = Number(parts[3] || 0);
          const quantity = triggers * ((minCount + maxCount) / 2);
          const price = itemPriceMap.get(itemHrid) || {ask: 0, bid: 0};
          const isNestedChest =
            itemHrid !== '/items/bag_of_10_cowbells' &&
            Array.isArray(lootMap[itemHrid]) &&
            lootMap[itemHrid].length > 0;
          const chestValue = isNestedChest ? getChestUnitValue(itemHrid) : null;
          const ask = chestValue ? chestValue.ask : price.ask;
          const bid = chestValue ? chestValue.bid : price.bid;
          return {
            chestType,
            itemHrid,
            dropRate,
            minCount,
            maxCount,
            quantity,
            ask,
            bid,
            askValue: quantity * ask,
            bidValue: quantity * bid
          };
        }
      );
    const rows = [
      ...buildRows(
        expectation.normalEntryTriggers,
        'normal'
      ), ...buildRows(expectation.refinementEntryTriggers, 'refinement')
    ];
    // 通关概率掉落直接取自 rewardDropTable，不与宝箱数量相乘；期望数量仍按每日轮次 × 生效掉率 × 数量区间计算。
    const directRewards = Array.isArray(options.directRewards) ? options.directRewards : [];
    const directRows = directRewards.flatMap((reward) => {
      const quantity = Number(reward?.quantity) || 0;
      if (!(quantity > 0)) return [];
      const itemHrid = reward.itemHrid;
      const price = itemPriceMap.get(itemHrid) || {ask: 0, bid: 0};
      return [
        {
          chestType: 'direct',
          itemHrid,
          dropRate: Number(reward.dropRate) || 0,
          minCount: Number(reward.minCount) || 0,
          maxCount: Number(reward.maxCount) || 0,
          quantity,
          ask: price.ask,
          bid: price.bid,
          askValue: quantity * price.ask,
          bidValue: quantity * price.bid
        }
      ];
    });
    rows.push(...directRows);
    // 合计与小计为该掉落列表的折算价值之和；宝箱行按展开内容估值。
    const quantityTotal = rows.reduce((sum, row) => sum + row.quantity, 0);
    const askTotal = rows.reduce((sum, row) => sum + row.askValue, 0);
    const bidTotal = rows.reduce((sum, row) => sum + row.bidValue, 0);
    const subtotalOf = (chestType, key) =>
      rows.filter((row) => row.chestType === chestType).reduce((sum, row) => sum + row[key], 0);
    return {
      rows,
      dailyRuns: Number(options.dailyRuns) || 0,
      directRewardsCount: directRows.length,
      normalQuantity,
      refinementQuantity,
      normalAskSubtotal: subtotalOf('normal', 'askValue'),
      normalBidSubtotal: subtotalOf('normal', 'bidValue'),
      refinementAskSubtotal: subtotalOf('refinement', 'askValue'),
      refinementBidSubtotal: subtotalOf('refinement', 'bidValue'),
      directAskSubtotal: subtotalOf('direct', 'askValue'),
      directBidSubtotal: subtotalOf('direct', 'bidValue'),
      quantityTotal,
      askTotal,
      bidTotal
    };
  },

  valueExpectedDrops(drops, tokenValues, applyMarketTax, missing, options = {}) {
    let askTotal = 0;
    let bidTotal = 0;
    // 披风与牛铃按选项排除估值：出现在计算路径中的单价直接按 0 计，也不记为缺价。
    const isExcludedValue = (itemHrid) =>
      Boolean(options.excludeBackEquipmentValue && this.isBackEquipment(itemHrid)) ||
      Boolean(options.excludeCowbellValue && this.isCowbellItem(itemHrid));
    const items = [
      ...drops.entries()
    ].map(
      ([
        itemHrid, quantity
      ]) => {
        const isExcluded = isExcludedValue(itemHrid);
        const ask = isExcluded
          ? 0
          : Number(tokenValues.ask.get(itemHrid) || this.getDirectPrice(itemHrid, 'ask', applyMarketTax));
        const bid = isExcluded
          ? 0
          : Number(tokenValues.bid.get(itemHrid) || this.getDirectPrice(itemHrid, 'bid', applyMarketTax));
        if (!isExcluded && itemHrid !== '/items/coin' && ask <= 0 && bid <= 0) missing.add(itemHrid);
        const askValue = quantity * ask;
        const bidValue = quantity * bid;
        askTotal += askValue;
        bidTotal += bidValue;
        return {itemHrid, quantity, ask, bid, askValue, bidValue};
      }
    );
    return {items, askTotal, bidTotal};
  }
};

// dungeon-profit-calculator-service
export class DungeonProfitCalculatorService {
  constructor(ctx, marketService) {
    this.ctx = ctx;
    this.marketService = marketService;
    this.valuationCache = null;
    this.recipeCache = null;
    this.specialPriceSources = Object.freeze({
      '/items/cowbell': {itemHrid: '/items/bag_of_10_cowbells', divisor: 10},
      '/items/chimerical_quiver': {itemHrid: '/items/mirror_of_protection', divisor: 1},
      '/items/sinister_cape': {itemHrid: '/items/mirror_of_protection', divisor: 1},
      '/items/enchanted_cloak': {itemHrid: '/items/mirror_of_protection', divisor: 1},
      '/items/gatherer_cape': {itemHrid: '/items/mirror_of_protection', divisor: 1},
      '/items/artificer_cape': {itemHrid: '/items/mirror_of_protection', divisor: 1},
      '/items/culinary_cape': {itemHrid: '/items/mirror_of_protection', divisor: 1},
      '/items/chance_cape': {itemHrid: '/items/mirror_of_protection', divisor: 1}
    });

    Object.assign(
      this,
      dungeonProfitDataMethods,
      dungeonProfitPricingMethods,
      dungeonProfitExpectationMethods,
      dungeonProfitCalculationMethods
    );
  }
}
