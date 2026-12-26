'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {readVmSource} = require('./helpers/source.js');

const MST_ROOT = path.resolve(__dirname, '..');
const REFERENCES_ROOT = path.join(MST_ROOT, 'references');
const CLIENT_DATA_PATH = path.join(REFERENCES_ROOT, 'game-data', 'init_client_data.json');
const CHARACTER_DATA_PATH = path.join(REFERENCES_ROOT, 'game-data', 'init_character_data.json');
const MARKET_DATA_PATH = path.join(REFERENCES_ROOT, 'external-tools', 'mwi-tool', 'resources', 'marketData.json');

const clientData = JSON.parse(fs.readFileSync(CLIENT_DATA_PATH, 'utf8'));
const characterData = JSON.parse(fs.readFileSync(CHARACTER_DATA_PATH, 'utf8'));
const marketPayload = JSON.parse(fs.readFileSync(MARKET_DATA_PATH, 'utf8'));

function buildActionNameIndex(actionDetailMap) {
  const index = new Map();
  Object.values(actionDetailMap || {}).forEach((action) => {
    if (action?.name && action?.hrid && !index.has(action.name)) index.set(action.name, action.hrid);
  });
  return index;
}

function createTemplateRenderer() {
  return {
    empty: '',
    raw(value) {
      return value || '';
    },
    html(strings, ...values) {
      return strings.reduce((result, string, index) => result + string + (values[index] ?? ''), '');
    }
  };
}

// 测试直接执行当前源码入口中的类，避免测试副本与实际代码逐渐偏离。
const DataHub = {
  clientData: {
    raw: clientData,
    indexes: {
      actionDetailMap: clientData.actionDetailMap,
      actionNameToHrid: buildActionNameIndex(clientData.actionDetailMap)
    }
  },
  characterData: {raw: characterData, updatedAt: Date.now()},
  initClientDataFromCache() {
    return true;
  }
};
function loadBuildScoreService() {
  return vm.runInNewContext(
    `${readVmSource(
      'src/modules/character-card/build-score/legacy.js',
      'src/modules/character-card/build-score/v26.js',
      'src/modules/character-card/build-score/index.js'
    )}
        class BuildScoreServiceWithDataHub extends BuildScoreService {
          constructor(marketService) {
            super(
              {
                DataHub,
                i18n: {t(key) { return key; }},
                utils: {
                  substrLastSlash(value) {
                    return String(value).split('/').pop();
                  }
                }
              },
              marketService
            );
          }
        }
        BuildScoreServiceWithDataHub;`,
    {DataHub}
  );
}

const BuildScoreService = loadBuildScoreService();

function loadBuildLoadoutCardData(rawOverride = null) {
  const context = {
    DataHub: {characterData: {raw: rawOverride || characterData, updatedAt: Date.now()}},
    i18n: {
      t(key) {
        return key;
      }
    },
    utils: {
      substrLastSlash(value) {
        return String(value).split('/').pop();
      }
    }
  };
  return vm.runInNewContext(
    `${readVmSource('src/modules/character-card/data.js')}
        const CardDataAdapter = createCharacterCardDataAdapter({DataHub, i18n, utils});
        CardDataAdapter.fromLoadout.bind(CardDataAdapter);`,
    context
  );
}

const buildLoadoutCardData = loadBuildLoadoutCardData();

function loadCardDataAdapters(rawOverride = null) {
  const context = {
    DataHub: {
      characterData: {raw: rawOverride || characterData, updatedAt: Date.now()},
      getSharableCharacter() {
        return null;
      },
      getBattleUnit() {
        return null;
      }
    },
    i18n: {
      t(key) {
        return key;
      }
    },
    utils: {
      substrLastSlash(value) {
        return String(value).split('/').pop();
      }
    }
  };
  return vm.runInNewContext(
    `${readVmSource('src/modules/character-card/data.js')}
        const CardDataAdapter = createCharacterCardDataAdapter({DataHub, i18n, utils});
        ({
            fromCharacterData: CardDataAdapter.fromCharacterData.bind(CardDataAdapter),
            fromProfile: CardDataAdapter.fromProfile.bind(CardDataAdapter)
        });`,
    context
  );
}

test('配装名片勾选“使用最高强化等级”时取库存与已穿戴中的最高强化', () => {
  const raw = {
    character: {id: 42, name: 'tester'},
    characterItems: [
      {
        hash: '42::/item_locations/inventory::/items/sword::3',
        itemLocationHrid: '/item_locations/main_hand',
        itemHrid: '/items/sword',
        enhancementLevel: 3
      }, {
        hash: '42::/item_locations/inventory::/items/sword::7',
        itemLocationHrid: '/item_locations/inventory',
        itemHrid: '/items/sword',
        enhancementLevel: 7
      }, {
        hash: '42::/item_locations/inventory::/items/bow::0',
        itemLocationHrid: '/item_locations/inventory',
        itemHrid: '/items/bow',
        enhancementLevel: 0
      }
    ],
    characterSkills: [],
    characterAbilities: [],
    characterHouseRoomMap: {}
  };
  const loadBuildoutData = loadBuildLoadoutCardData(raw);
  const baseLoadout = {
    actionTypeHrid: '/action_types/combat',
    wearableMap: {'/item_locations/main_hand': '42::/item_locations/inventory::/items/sword::3'}
  };
  // 未勾选“使用精确强化等级”（即游戏“使用最高强化等级”）：取库存+已穿戴最高 +7。
  const highest = loadBuildoutData({...baseLoadout, useExactEnhancement: false});
  const highestItem = highest.player.equipment.find((item) => item.itemLocationHrid === '/item_locations/main_hand');
  assert.equal(highestItem.itemHrid, '/items/sword');
  assert.equal(highestItem.enhancementLevel, 7);
  // 勾选“使用精确强化等级”：保留配装 hash 指向的 +3。
  const exact = loadBuildoutData({...baseLoadout, useExactEnhancement: true});
  assert.equal(
    exact.player.equipment.find((item) => item.itemLocationHrid === '/item_locations/main_hand').enhancementLevel,
    3
  );
  // 字段缺失（旧数据/旧版配装）按未勾选精确强化处理：与官方 checked: !useExactEnhancement 一致。
  const missingField = loadBuildoutData({...baseLoadout});
  assert.equal(
    missingField.player.equipment.find((item) => item.itemLocationHrid === '/item_locations/main_hand')
      .enhancementLevel,
    7
  );
  // 配装 hash 已失效（物品不存在）且勾选最高强化：按同物品最高强化兜底。
  const staleHash = loadBuildoutData({
    ...baseLoadout,
    wearableMap: {'/item_locations/main_hand': '42::/item_locations/inventory::/items/sword::1'},
    useExactEnhancement: false
  });
  assert.equal(
    staleHash.player.equipment.find((item) => item.itemLocationHrid === '/item_locations/main_hand').enhancementLevel,
    7
  );
});

function loadLifeCardHelpers() {
  const context = {
    i18n: {
      languageKey: 'zh',
      t(key) {
        return key;
      },
      pick(entry) {
        return entry?.zh ?? entry?.en ?? '';
      }
    },
    TemplateRenderer: createTemplateRenderer(),
    DataHub: {
      clientData: {raw: clientData},
      getLocalizedGameName(group, hrid) {
        const detailMap =
          group === 'skillNames' ? clientData.skillDetailMap : group === 'itemNames' ? clientData.itemDetailMap : null;
        return detailMap?.[hrid]?.name || hrid.split('/').pop().replace(/_/g, ' ');
      },
      getGameI18nResources() {
        return null;
      }
    },
    utils: {
      substrLastSlash(value) {
        return String(value).split('/').pop();
      },
      escapeHtml(value) {
        return String(value);
      }
    },
    state: {
      cardContentMode: 'all',
      customSkills: {selectedSkills: [], maxSkills: 5},
      buildScore: {sequence: 0, sources: new Map()},
      svgTool: {
        isLoaded: true,
        createSVGIcon(itemId, options = {}) {
          const hrid = String(itemId).startsWith('house_')
            ? `/house_rooms/${String(itemId).replace(/^house_/, '')}`
            : `/${options.type || 'items'}/${itemId}`;
          return `<svg data-hrid="${hrid}"></svg>`;
        },
        createFallbackIcon(itemId) {
          return `<svg data-hrid="${itemId}"></svg>`;
        },
        getChatIconsSpritePath() {
          return '';
        }
      }
    },
    buildScoreService: {
      calculate() {
        return Promise.resolve({total: 0, house: 0, ability: 0, equipment: 0});
      }
    }
  };
  return vm.runInNewContext(
    `${readVmSource('src/modules/character-card/data.js', 'src/modules/character-card/renderer.js')}
        const CardDataAdapter = createCharacterCardDataAdapter({DataHub, i18n, utils});
        const renderer = createCharacterCardRenderer({
            ctx: {DataHub, TemplateRenderer, buildScoreService, i18n, utils},
            state,
            CardDataAdapter,
            getEffectiveLayoutMode: () => 'desktop'
        });
        ({
            getLifeProfessionDefinitions: renderer.getLifeProfessionDefinitions,
            generateLifeToolsPanel: renderer.generateLifeToolsPanel,
            generateLifeProgressionPanel: renderer.generateLifeProgressionPanel
        });`,
    context
  );
}

const lifeCardHelpers = loadLifeCardHelpers();

function createMarketService({withoutPhiMirror = false} = {}, marketValues = {}) {
  const marketData = withoutPhiMirror
    ? {...marketPayload.marketData, '/items/philosophers_mirror': undefined}
    : marketPayload.marketData;
  const marketItemValues = withoutPhiMirror ? {...marketValues, '/items/philosophers_mirror': undefined} : marketValues;
  return {
    marketData,
    marketItemValues,
    marketTimestamp: marketPayload.timestamp,
    load() {
      return Promise.resolve(marketPayload);
    },
    getMarketRow(itemHrid, level = 0) {
      return this.marketData?.[itemHrid]?.[String(level)] || null;
    },
    getMarketValue(itemHrid, level = 0) {
      const value = Number(
        this.marketItemValues?.[itemHrid]?.[level] ?? this.marketItemValues?.[itemHrid]?.[String(level)] ?? 0
      );
      return Number.isFinite(value) && value > 0 ? value : 0;
    }
  };
}

const equippedItems = characterData.characterItems.filter(
  (item) => item.itemLocationHrid !== '/item_locations/inventory'
);

function loadBuildScoreDetailRenderer() {
  const context = {
    i18n: {
      languageKey: 'zh',
      t(key) {
        return key;
      },
      pick(entry) {
        return entry?.zh ?? entry?.en ?? '';
      }
    },
    TemplateRenderer: createTemplateRenderer(),
    DataHub: {
      clientData: {raw: clientData},
      getLocalizedGameName(group, hrid) {
        const detailMap = group === 'itemNames' ? clientData.itemDetailMap : null;
        return detailMap?.[hrid]?.name || hrid.split('/').pop().replace(/_/g, ' ');
      },
      getGameI18nResources() {
        return null;
      }
    },
    buildScoreService: {
      // 分类桩：工具槽按工具处理，其余按战斗装备处理。
      _classifyEquippedItem(item) {
        const location = String(item.itemLocationHrid || '');
        if (location.endsWith('_tool')) return {isTool: true, isCombat: false, isSkilling: true};
        return {isTool: false, isCombat: true, isSkilling: false};
      },
      _getScoreAbilities(cardData) {
        const allAbilities = Array.isArray(cardData?.abilities) ? cardData.abilities : [];
        if (Array.isArray(cardData?.equippedAbilities)) return cardData.equippedAbilities;
        const slotted = allAbilities.filter((ability) => Number(ability.slotNumber) > 0);
        return slotted.length ? slotted : allAbilities;
      }
    },
    getAbilityDisplayNames(abilityHrid) {
      return {zh: abilityHrid, en: abilityHrid};
    },
    utils: {
      substrLastSlash(value) {
        return String(value).split('/').pop();
      },
      escapeHtml(value) {
        return String(value);
      }
    },
    state: {
      cardContentMode: 'all',
      customSkills: {selectedSkills: [], maxSkills: 5},
      buildScore: {sequence: 0, sources: new Map(), results: new Map()},
      svgTool: {
        isLoaded: true,
        createSVGIcon() {
          return '<svg></svg>';
        },
        createFallbackIcon() {
          return '<svg></svg>';
        },
        getChatIconsSpritePath() {
          return '';
        }
      }
    }
  };
  return vm.runInNewContext(
    `${readVmSource('src/modules/character-card/data.js', 'src/modules/character-card/renderer.js')}
        new CharacterCardBuildScoreRenderer({
            ctx: {DataHub, buildScoreService, i18n, utils},
            state,
            getAbilityDisplayNames
        });`,
    context
  );
}

test('评分明细浮层按战斗/生活分组列明房屋、技能、装备与神龛', () => {
  const renderer = loadBuildScoreDetailRenderer();
  const itemScores = {
    items: {
      '/items/sword::5::/item_locations/main_hand': 100,
      '/items/holy_brush::5::/item_locations/milking_tool': 10
    },
    abilities: {'/abilities/fireball::4': 2},
    houses: {'/house_rooms/dojo': 30, '/house_rooms/brewery': 5},
    shrines: {
      battle: [
        {
          hrid: '/guild_buffs/force_combat',
          shrineHrid: '/guild_shrines/force',
          level: 2,
          value: 21
        }
      ],
      skilling: []
    }
  };
  const cardData = {
    player: {
      equipment: [
        {
          itemHrid: '/items/sword',
          itemLocationHrid: '/item_locations/main_hand',
          enhancementLevel: 5
        }, {itemHrid: '/items/holy_brush', itemLocationHrid: '/item_locations/milking_tool', enhancementLevel: 5}
      ]
    },
    abilities: [
      {abilityHrid: '/abilities/fireball', level: 4, slotNumber: 1}
    ],
    characterHouseRoomMap: {'/house_rooms/dojo': 3, '/house_rooms/brewery': 2}
  };
  const score = {
    battle: {total: 132, house: 30, abilities: 2, equipment: 100, shrine: 21},
    skilling: {total: 15, house: 5, tools: 10, equipment: 0, shrine: 0, available: true},
    equipmentHidden: false,
    newVersion: true
  };
  const groups = renderer.buildScoreDetailGroups({cardData, score, itemScores, useNewBuildScore: true});
  assert.equal(groups.length, 2, '着装评分应分战斗/生活两组');
  assert.match(groups[0].title, /battleGearScore/);
  // 战斗组：战斗房屋（dojo）+ 技能 + 战斗装备（剑 +5）+ 战斗神龛；分组合计分数右对齐（独立 value 节点）。
  assert.match(groups[0].html, /mst-score-detail-group-value">30\.0</);
  assert.match(groups[0].html, /mst-score-detail-group-value">2\.0</);
  assert.match(groups[0].html, /mst-score-detail-group-value">100\.0</);
  assert.match(groups[0].html, /mst-score-detail-divider/);
  assert.match(groups[0].html, /house_rooms\/dojo/);
  assert.match(groups[0].html, /sword \+5/);
  assert.match(groups[0].html, /\/abilities\/fireball Lv\.4/);
  assert.match(groups[0].html, /battleShrineScore/);
  // 神龛组：每个已激活公会增益一行（官方按神龛名称显示 + 生效等级）并带组合计。
  assert.match(groups[0].html, /force Lv\.2/);
  assert.match(groups[0].html, /mst-score-detail-group-value">21\.0</);
  assert.ok(!groups[0].html.includes('holy brush'), '战斗组不应包含生活工具');
  // 生活组：生活房屋（brewery）+ 工具（刷子），分组标题带合计分数；无生活神龛增益时不显示神龛组。
  assert.match(groups[1].html, /mst-score-detail-group-value">5\.0</);
  assert.match(groups[1].html, /mst-score-detail-group-value">10\.0</);
  assert.match(groups[1].html, /house_rooms\/brewery/);
  assert.match(groups[1].html, /Holy Brush \+5/);
  assert.ok(!groups[1].html.includes('skillingShrineScore'), '无生活神龛增益时不显示神龛分组');
  assert.ok(!groups[1].html.includes('sword'), '生活组不应包含战斗装备');
  // 数值保留一位小数。
  assert.match(groups[0].html, /100\.0/);
});

test('评分明细按固定顺序排列：装备按位置、技能按槽位、神龛按官方神龛顺序', () => {
  const renderer = loadBuildScoreDetailRenderer();
  const itemScores = {
    items: {
      '/items/mst_sword::5::/item_locations/main_hand': 100,
      '/items/mst_helmet::0::/item_locations/head': 20,
      '/items/mst_boots::0::/item_locations/feet': 5,
      '/items/mst_belt::0::/item_locations/belt': 3,
      '/items/holy_brush::5::/item_locations/milking_tool': 10,
      '/items/mst_hammer::0::/item_locations/cheesesmithing_tool': 8
    },
    abilities: {'/abilities/fireball::4': 2, '/abilities/icebolt::3': 3},
    houses: {'/house_rooms/dojo': 30, '/house_rooms/brewery': 5},
    shrines: {
      battle: [
        {
          hrid: '/guild_buffs/rarity_combat',
          shrineHrid: '/guild_shrines/rarity',
          level: 1,
          value: 7
        }, {hrid: '/guild_buffs/force_combat', shrineHrid: '/guild_shrines/force', level: 2, value: 21}
      ],
      skilling: []
    }
  };
  // 输入顺序故意打乱：装备（脚→头→手）、技能（2 槽→1 槽）、神龛（rarity→force）、
  // 工具（奶酪锻造锤→挤奶刷，与官方技能顺序相反）。
  const cardData = {
    player: {
      equipment: [
        {
          itemHrid: '/items/mst_boots',
          itemLocationHrid: '/item_locations/feet',
          enhancementLevel: 0
        }, {itemHrid: '/items/mst_sword', itemLocationHrid: '/item_locations/main_hand', enhancementLevel: 5}, {
          itemHrid: '/items/mst_helmet',
          itemLocationHrid: '/item_locations/head',
          enhancementLevel: 0
        }, {
          itemHrid: '/items/mst_belt',
          itemLocationHrid: '/item_locations/belt',
          enhancementLevel: 0
        }, {
          itemHrid: '/items/mst_hammer',
          itemLocationHrid: '/item_locations/cheesesmithing_tool',
          enhancementLevel: 0
        },
        {itemHrid: '/items/holy_brush', itemLocationHrid: '/item_locations/milking_tool', enhancementLevel: 5}
      ]
    },
    abilities: [
      {
        abilityHrid: '/abilities/fireball',
        level: 4,
        slotNumber: 2
      }, {abilityHrid: '/abilities/icebolt', level: 3, slotNumber: 1}
    ],
    characterHouseRoomMap: {'/house_rooms/dojo': 3, '/house_rooms/brewery': 2}
  };
  const score = {
    battle: {total: 138, house: 30, abilities: 5, equipment: 125, shrine: 28},
    skilling: {total: 15, house: 5, tools: 10, equipment: 0, shrine: 0, available: true},
    equipmentHidden: false,
    newVersion: true
  };
  const groups = renderer.buildScoreDetailGroups({cardData, score, itemScores, useNewBuildScore: true});
  const battleHtml = groups[0].html;
  // 装备行按固定位置顺序：主手 → 头部 → 脚部（主手、副手、头、身体、腿、手、脚…）。
  const swordIndex = battleHtml.indexOf('mst sword +5');
  const headIndex = battleHtml.indexOf('mst helmet');
  const bootsIndex = battleHtml.indexOf('mst boots');
  const beltIndex = battleHtml.indexOf('mst belt');
  assert.ok(swordIndex >= 0, '战斗组应包含主手装备行');
  assert.ok(headIndex > swordIndex, '头部装备应排在主手装备之后');
  assert.ok(bootsIndex > headIndex, '脚部装备应排在头部装备之后');
  assert.ok(beltIndex > bootsIndex, '腰带装备应排在脚部装备之后');
  // 技能行按槽位顺序：1 槽（icebolt）在 2 槽（fireball）之前。
  const iceboltIndex = battleHtml.indexOf('/abilities/icebolt Lv.3');
  const fireballIndex = battleHtml.indexOf('/abilities/fireball Lv.4');
  assert.ok(iceboltIndex >= 0 && fireballIndex > iceboltIndex, '技能应按槽位顺序排列');
  // 神龛行按官方神龛顺序（sortIndex）：force（1）在 rarity（2）之前。
  const forceIndex = battleHtml.indexOf('force Lv.2');
  const rarityIndex = battleHtml.indexOf('rarity Lv.1');
  assert.ok(forceIndex >= 0 && rarityIndex > forceIndex, '神龛应按官方神龛顺序排列');
  // 工具组仍归生活组。
  assert.ok(!battleHtml.includes('holy brush'), '战斗组不应包含生活工具');
  // 工具行按官方技能顺序（skillDetailMap sortIndex）：挤奶（2）在奶酪锻造（5）之前。
  const skillingHtml = groups[1].html;
  const brushIndex = skillingHtml.indexOf('Holy Brush +5');
  const hammerIndex = skillingHtml.indexOf('mst hammer');
  assert.ok(brushIndex >= 0 && hammerIndex > brushIndex, '工具应按官方技能顺序排列');
});

test('复制明细文本中名称与分数在同一行', () => {
  const renderer = loadBuildScoreDetailRenderer();
  const itemScores = {
    items: {
      '/items/sword::5::/item_locations/main_hand': 100,
      '/items/holy_brush::5::/item_locations/milking_tool': 10
    },
    abilities: {'/abilities/fireball::4': 2},
    houses: {'/house_rooms/dojo': 30, '/house_rooms/brewery': 5},
    shrines: {
      battle: [
        {
          hrid: '/guild_buffs/force_combat',
          shrineHrid: '/guild_shrines/force',
          level: 2,
          value: 21
        }
      ],
      skilling: []
    }
  };
  const cardData = {
    player: {
      equipment: [
        {
          itemHrid: '/items/sword',
          itemLocationHrid: '/item_locations/main_hand',
          enhancementLevel: 5
        }, {itemHrid: '/items/holy_brush', itemLocationHrid: '/item_locations/milking_tool', enhancementLevel: 5}
      ]
    },
    abilities: [
      {abilityHrid: '/abilities/fireball', level: 4, slotNumber: 1}
    ],
    characterHouseRoomMap: {'/house_rooms/dojo': 3, '/house_rooms/brewery': 2}
  };
  const score = {
    battle: {total: 132, house: 30, abilities: 2, equipment: 100, shrine: 21},
    skilling: {total: 15, house: 5, tools: 10, equipment: 0, shrine: 0, available: true},
    equipmentHidden: false,
    newVersion: true
  };
  const text = renderer.buildScoreDetailText({cardData, score, itemScores, useNewBuildScore: true});
  const lines = text.split('\n');
  assert.equal(lines[0], 'scoreDetailTitle', '首行应为明细标题');
  const titleLine = lines.find((line) => line.startsWith('battleGearScore'));
  assert.ok(titleLine, '应包含战斗着装评分标题行');
  const swordLine = lines.find((line) => line.includes('sword +5'));
  assert.ok(swordLine, '文本应包含装备行');
  assert.match(swordLine, /sword \+5\s+100\.0$/, '装备名称与分数应在同一行');
  const shrineLine = lines.find((line) => line.includes('force Lv.2'));
  assert.ok(shrineLine, '文本应包含神龛行');
  assert.match(shrineLine, /force Lv\.2\s+21\.0$/, '神龛名称与分数应在同一行');
  assert.ok(
    lines.some((line) => line.includes('battleShrineScore')),
    '应包含战斗神龛分组合计行'
  );
  const legacyScore = {total: 132, house: 30, ability: 2, equipment: 100, equipmentHidden: false, newVersion: false};
  const legacyText = renderer.buildScoreDetailText({
    cardData,
    score: legacyScore,
    itemScores,
    useNewBuildScore: false
  });
  assert.ok(
    legacyText.split('\n').some((line) => line.includes('buildScore')),
    '战力打造分口径应有总分标题行'
  );
});

test('评分悬浮提示首行提示点击可查看明细', () => {
  const renderer = loadBuildScoreDetailRenderer();
  const legacyTip = renderer.buildScoreTooltip({
    total: 1,
    house: 1,
    ability: 1,
    equipment: 1,
    equipmentHidden: false,
    newVersion: false
  });
  assert.ok(legacyTip.startsWith('scoreDetailHint'), '旧版提示首行应为点击查看明细');
  const newTip = renderer.buildScoreTooltip({
    battle: {total: 1, house: 1, abilities: 1, equipment: 1, shrine: null},
    skilling: {total: 1, house: 1, tools: 1, equipment: 1, shrine: null, available: true},
    equipmentHidden: false,
    newVersion: true
  });
  assert.ok(newTip.startsWith('scoreDetailHint'), '新版提示首行应为点击查看明细');
});

test('评分明细浮层在战力打造分口径下列明房屋、技能与全部装备', () => {
  const renderer = loadBuildScoreDetailRenderer();
  const itemScores = {
    items: {
      '/items/sword::5::/item_locations/main_hand': 100,
      '/items/holy_brush::5::/item_locations/milking_tool': 10
    },
    abilities: {'/abilities/fireball::4': 2},
    houses: {'/house_rooms/dojo': 30}
  };
  const cardData = {
    player: {
      equipment: [
        {
          itemHrid: '/items/sword',
          itemLocationHrid: '/item_locations/main_hand',
          enhancementLevel: 5
        }, {itemHrid: '/items/holy_brush', itemLocationHrid: '/item_locations/milking_tool', enhancementLevel: 5}
      ]
    },
    abilities: [
      {abilityHrid: '/abilities/fireball', level: 4, slotNumber: 1}
    ],
    characterHouseRoomMap: {'/house_rooms/dojo': 3, '/house_rooms/brewery': 2}
  };
  const score = {total: 132, house: 30, ability: 2, equipment: 100, equipmentHidden: false, newVersion: false};
  const groups = renderer.buildScoreDetailGroups({cardData, score, itemScores, useNewBuildScore: false});
  assert.equal(groups.length, 1, '战力打造分只有单组');
  assert.match(groups[0].title, /buildScore/);
  assert.match(groups[0].html, /mst-score-detail-group-value">30\.0</);
  assert.match(groups[0].html, /mst-score-detail-group-value">2\.0</);
  assert.match(groups[0].html, /mst-score-detail-group-value">110\.0</);
  assert.match(groups[0].html, /house_rooms\/dojo/);
  assert.ok(!groups[0].html.includes('brewery'), '战力打造分房屋不含生活房间（分值为 0 不列出）');
  assert.match(groups[0].html, /sword \+5/);
  assert.match(groups[0].html, /Holy Brush \+5/);
  assert.match(groups[0].html, /\/abilities\/fireball Lv\.4/);
});

function createCardData(mode = 'actual') {
  const equipment = equippedItems.map((item) => ({
    ...item,
    enhancementLevel: mode === 'max' ? 20 : mode === 'plain' ? 0 : item.enhancementLevel
  }));
  const abilities = characterData.characterAbilities.map((ability) => ({
    abilityHrid: ability.abilityHrid,
    level: ability.level || 0,
    slotNumber: ability.slotNumber || 0
  }));
  return {
    player: {equipment, characterItems: equipment},
    abilities,
    characterHouseRoomMap: characterData.characterHouseRoomMap
  };
}

function assertScoreStructure(score, label) {
  // 新版着装评分按 MWITools 口径返回战斗/生活两套分。
  assert.equal(typeof score.battle.total, 'number', label + ' 缺少 battle.total');
  assert.equal(typeof score.battle.house, 'number', label + ' 缺少 battle.house');
  assert.equal(typeof score.battle.abilities, 'number', label + ' 缺少 battle.abilities');
  assert.equal(typeof score.battle.equipment, 'number', label + ' 缺少 battle.equipment');
  assert.equal(typeof score.skilling.total, 'number', label + ' 缺少 skilling.total');
  assert.equal(typeof score.skilling.house, 'number', label + ' 缺少 skilling.house');
  assert.equal(typeof score.skilling.tools, 'number', label + ' 缺少 skilling.tools');
  assert.equal(typeof score.skilling.equipment, 'number', label + ' 缺少 skilling.equipment');
  assert.equal(score.newVersion, true, label + ' 应标记新版算法');
  const battleShrine = Number.isFinite(score.battle.shrine) ? score.battle.shrine : 0;
  const skillingShrine = Number.isFinite(score.skilling.shrine) ? score.skilling.shrine : 0;
  assert.ok(
    Math.abs(
      score.battle.total - (score.battle.house + score.battle.abilities + score.battle.equipment + battleShrine)
    ) < 1e-9,
    label + ' 战斗总分不等于分项之和'
  );
  assert.ok(
    Math.abs(
      score.skilling.total - (score.skilling.house + score.skilling.tools + score.skilling.equipment + skillingShrine)
    ) < 1e-9,
    label + ' 生活总分不等于分项之和'
  );
}

test('单物品评分输出装备/技能/房屋分值并随算法口径切换', () => {
  const cardData = createCardData('actual');
  const service = new BuildScoreService(createMarketService());
  const newScores = service.calculateItemScores(cardData, true);
  assert.ok(newScores, '着装评分口径应返回单物品评分');
  // 装备键 = itemHrid::强化等级；无市场价值的物品（估值 0）不输出，与聚合口径一致。
  assert.ok(Object.keys(newScores.items).length > 0, '缺少装备评分');
  Object.entries(newScores.items).forEach(
    ([
      key, value
    ]) => {
      assert.ok(typeof value === 'number' && value >= 0, `装备评分非法 ${key}`);
    }
  );
  assert.ok(Object.keys(newScores.abilities).length > 0, '缺少技能评分');
  assert.ok(Object.keys(newScores.houses).length > 0, '缺少房屋评分');
  // 与聚合口径一致：按分类重建各汇总（战斗/生活双分类物品在聚合中同时计入两列）。
  const gearScores = service._calculateGearScores(cardData, clientData);
  let combatSum = 0;
  let toolsSum = 0;
  let skillingEquipSum = 0;
  cardData.player.equipment.forEach((item) => {
    if (item.itemLocationHrid === '/item_locations/inventory') return;
    const classification = service._classifyEquippedItem(item, clientData);
    const value = (Number(item.count ?? 1) * service._getItemValue(item, clientData)) / 1_000_000;
    if (classification.isCombat) combatSum += value;
    if (classification.isTool) toolsSum += value;
    else if (classification.isSkilling) skillingEquipSum += value;
  });
  assert.ok(Math.abs(combatSum - gearScores.combatEquipment) < 1e-9, '战斗装备分与逐项之和不一致');
  assert.ok(Math.abs(toolsSum - gearScores.skillingTools) < 1e-9, '生活工具分与逐项之和不一致');
  assert.ok(Math.abs(skillingEquipSum - gearScores.skillingEquipment) < 1e-9, '生活装备分与逐项之和不一致');
  const houseSum = Object.values(newScores.houses).reduce((sum, value) => sum + value, 0);
  const houseScores = service._calculateHouseScores(cardData, clientData);
  assert.ok(Math.abs(houseSum - houseScores.all) < 1e-9, '房屋单物品之和应等于房屋总分');
  // 未勾选着装评分时用战力打造分口径，同样输出三类。
  const legacyScores = service.calculateItemScores(cardData, false);
  assert.ok(legacyScores, '战力打造分口径应返回单物品评分');
  assert.ok(Object.keys(legacyScores.items).length > 0, '缺少装备评分');
  assert.ok(Object.keys(legacyScores.abilities).length > 0, '缺少技能评分');
  assert.ok(Object.keys(legacyScores.houses).length > 0, '缺少房屋评分');
});

test('战斗配装名片使用当前穿戴的全部工具计算装备分', () => {
  const combatLoadout = Object.values(characterData.characterLoadoutMap).find(
    (loadout) => loadout.actionTypeHrid === '/action_types/combat'
  );
  assert.ok(combatLoadout, '测试角色缺少战斗配装');

  const cardData = buildLoadoutCardData(combatLoadout);
  const expectedTools = characterData.characterItems.filter((item) => item.itemLocationHrid.endsWith('_tool'));
  const actualTools = cardData.player.equipment.filter((item) => item.itemLocationHrid.endsWith('_tool'));

  assert.equal(expectedTools.length, 10, '测试角色应包含 10 个当前穿戴工具');
  assert.equal(actualTools.length, expectedTools.length);
  expectedTools.forEach((expected) => {
    const actual = actualTools.find((item) => item.itemLocationHrid === expected.itemLocationHrid);
    assert.ok(actual, `配装名片缺少工具位 ${expected.itemLocationHrid}`);
    assert.equal(actual.itemHrid, expected.itemHrid);
    assert.equal(actual.enhancementLevel, expected.enhancementLevel);
  });
});

test('生活名片按官方顺序分开展示 10 个工具位、生活等级和生活房屋', () => {
  const definitions = lifeCardHelpers.getLifeProfessionDefinitions();
  assert.equal(definitions.length, 10);
  assert.deepEqual(
    Array.from(definitions, (definition) => definition.skillHrid),
    [
      '/skills/milking', '/skills/foraging', '/skills/woodcutting', '/skills/cheesesmithing', '/skills/crafting',
      '/skills/tailoring', '/skills/cooking', '/skills/brewing', '/skills/alchemy', '/skills/enhancing'
    ]
  );
  definitions.forEach((definition) => {
    const skillID = definition.skillHrid.split('/').pop();
    assert.equal(definition.toolLocationHrid, `/item_locations/${skillID}_tool`);
  });

  const cardData = {
    characterSkills: characterData.characterSkills,
    characterHouseRoomMap: characterData.characterHouseRoomMap
  };
  const player = {
    equipment: characterData.characterItems.filter((item) => item.itemLocationHrid !== '/item_locations/inventory')
  };
  const toolsHTML = lifeCardHelpers.generateLifeToolsPanel(cardData, player);
  const toolsWithEmptySlotHTML = lifeCardHelpers.generateLifeToolsPanel(cardData, {
    equipment: player.equipment.filter((item) => item.itemLocationHrid !== '/item_locations/milking_tool')
  });
  const progressionHTML = lifeCardHelpers.generateLifeProgressionPanel(cardData, player);
  const milkingLevel = characterData.characterSkills.find((skill) => skill.skillHrid === '/skills/milking')?.level;
  assert.ok(milkingLevel > 0, '测试角色应有挤奶等级');
  assert.equal((toolsHTML.match(/class="mst-life-tool-slot"/g) || []).length, 10);
  assert.match(toolsHTML, /Item_itemContainer__x7kH1/);
  assert.match(toolsHTML, /Item_item__2De2O/);
  assert.doesNotMatch(toolsHTML, /mst-life-tool-skill-level/);
  assert.doesNotMatch(toolsHTML, new RegExp(`Lv\\.${milkingLevel}`));
  assert.doesNotMatch(toolsWithEmptySlotHTML, /ItemSelector_empty__2GVYD/);
  assert.doesNotMatch(toolsWithEmptySlotHTML, /ItemSelector_emptySlot__1ns6h/);
  assert.match(toolsWithEmptySlotHTML, /Item_name__2C42x/);
  assert.match(toolsWithEmptySlotHTML, /opacity:0\.3/);
  assert.doesNotMatch(toolsWithEmptySlotHTML, />空</);
  assert.equal((progressionHTML.match(/class="mst-life-level-row"/g) || []).length, 10);
  assert.equal((progressionHTML.match(/class="mst-life-house-row"/g) || []).length, 10);
  assert.match(progressionHTML, new RegExp(`Lv\\.${milkingLevel}`));
  assert.match(progressionHTML, /\/house_rooms\/dairy_barn/);
});

test('生活配装名片使用配装工具并保留角色当前已配置技能', () => {
  const lifeLoadout = Object.values(characterData.characterLoadoutMap).find(
    (loadout) => loadout.actionTypeHrid !== '/action_types/combat'
  );
  assert.ok(lifeLoadout, '测试角色缺少生活配装');

  const cardData = buildLoadoutCardData(lifeLoadout);
  const expectedAbilities = characterData.characterAbilities
    .filter((ability) => ability.slotNumber > 0)
    .map((ability) => ability.abilityHrid)
    .sort();
  const actualAbilities = cardData.abilities
    .filter((ability) => ability.slotNumber > 0)
    .map((ability) => ability.abilityHrid)
    .sort();
  assert.deepEqual(Array.from(actualAbilities), expectedAbilities);

  Object.entries(lifeLoadout.wearableMap)
    .filter(
      ([
        location, hash
      ]) => location.endsWith('_tool') && hash
    )
    .forEach(
      ([
        location, hash
      ]) => {
        const storedItem = characterData.characterItems.find((item) => item.hash === hash);
        const hashParts = String(hash).split('::');
        const expectedItemHrid = storedItem?.itemHrid || hashParts.find((part) => part.startsWith('/items/'));
        const expectedEnhancementLevel = storedItem?.enhancementLevel || Number(hashParts.at(-1) || 0);
        const actual = cardData.player.equipment.find((item) => item.itemLocationHrid === location);
        assert.ok(actual, `生活配装名片缺少工具位 ${location}`);
        assert.equal(actual.itemHrid, expectedItemHrid);
        assert.equal(actual.enhancementLevel, expectedEnhancementLevel);
      }
    );
});

test('新旧版战力分可切换且新版按 MWITools 口径返回战斗/生活两套分', async () => {
  for (const mode of [
    'plain', 'actual'
  ]) {
    const cardData = createCardData(mode);
    const service = new BuildScoreService(createMarketService());
    const score = await service.calculate(cardData, true);
    assertScoreStructure(score, mode);
    assert.equal(score.equipmentHidden, false, mode + ' 不应隐藏装备');
    assert.ok(score.battle.total > 0, mode + ' 战斗总分应大于 0');
    assert.ok(score.skilling.total > 0, mode + ' 生活总分应大于 0');
    const legacy = await service.calculate(cardData, false);
    assert.equal(legacy.newVersion, false, mode + ' 旧版不应标记新版');
    assert.equal(typeof legacy.total, 'number', mode + ' 旧版缺少 total');
  }

  const hiddenCard = {...createCardData('actual'), hideWearableItems: true};
  const hidden = await new BuildScoreService(createMarketService()).calculate(hiddenCard, true);
  assertScoreStructure(hidden, 'hidden');
  assert.equal(hidden.equipmentHidden, true, '隐藏装备应标记 equipmentHidden');
  // 与 v26 getBuildScoreByProfile 一致：装备隐藏时技能分与装备分归零，房屋与神龛仍计入。
  assert.equal(hidden.battle.equipment, 0, '隐藏装备时战斗装备分为 0');
  assert.equal(hidden.skilling.tools, 0, '隐藏装备时生活工具分为 0');
  assert.equal(hidden.skilling.equipment, 0, '隐藏装备时生活装备分为 0');
  assert.equal(hidden.battle.abilities, 0, '隐藏装备时技能分应为 0');
  assert.equal(hidden.skilling.available, false, '隐藏装备时生活分不可用');
  const hiddenBattleShrine = Number.isFinite(hidden.battle.shrine) ? hidden.battle.shrine : 0;
  assert.ok(
    Math.abs(hidden.battle.total - (hidden.battle.house + hiddenBattleShrine)) < 1e-9,
    '隐藏装备时战斗总分应等于房屋加神龛'
  );
});

test('自身名片评分只使用已装备技能，未装备时不回退全部已学技能', () => {
  const raw = {
    ...characterData,
    combatUnit: {...characterData.combatUnit, combatAbilities: []}
  };
  const cardData = loadCardDataAdapters(raw).fromCharacterData(raw);
  assert.ok(cardData.abilities.length > 0, '技能选择数据仍应保留全部已学技能');
  assert.deepEqual(Array.from(cardData.equippedAbilities), [], '评分输入不应包含未装备技能');

  const score = new BuildScoreService(createMarketService())._calculateNew(
    {
      ...cardData,
      player: {equipment: []},
      characterHouseRoomMap: {},
      characterGuildBuffMap: {},
      shrineAvailable: false
    },
    clientData,
    false
  );
  assert.equal(score.battle.abilities, 0, '没有已装备技能时技能分应为 0');
  const service = new BuildScoreService(createMarketService());
  const cardWithoutEquipped = {
    ...cardData,
    player: {equipment: []},
    characterHouseRoomMap: {},
    characterGuildBuffMap: {},
    shrineAvailable: false
  };
  assert.deepEqual(
    Object.keys(service._calculateNewItemScores(cardWithoutEquipped, clientData).abilities),
    [],
    '没有已装备技能时单物品技能评分不应包含已学技能'
  );
});

test('没有已装备技能时评分明细不列已学技能', () => {
  const renderer = loadBuildScoreDetailRenderer();
  const cardData = {
    player: {equipment: []},
    abilities: [
      {abilityHrid: '/abilities/fireball', level: 4, slotNumber: 2}
    ],
    equippedAbilities: [],
    characterHouseRoomMap: {}
  };
  const groups = renderer.buildScoreDetailGroups({
    cardData,
    score: {
      battle: {total: 0, house: 0, abilities: 0, equipment: 0, shrine: null},
      skilling: {total: 0, house: 0, tools: 0, equipment: 0, shrine: null, available: true},
      equipmentHidden: false,
      newVersion: true
    },
    itemScores: {
      items: {},
      abilities: {'/abilities/fireball::4': 2},
      houses: {},
      shrines: {battle: [], skilling: []}
    },
    useNewBuildScore: true
  });
  assert.ok(groups.every((group) => !group.html.includes('/abilities/fireball Lv.4')));
});

test('资料名片没有 guildId 时不计算公会神龛，即使存在增益等级数据', () => {
  const profile = {
    characterName: 'tester',
    timestamp: 1,
    profile: {
      equippedAbilities: [],
      wearableItemMap: {},
      characterHouseRoomMap: {},
      guildBuffLevelMap: characterData.characterGuildBuffMap
    }
  };
  const cardData = loadCardDataAdapters().fromProfile(profile);
  assert.equal(cardData.shrineAvailable, false);
  const service = new BuildScoreService(createMarketService());
  const scores = service._v26GuildShrineScores(cardData, clientData);
  assert.equal(scores.battle, null);
  assert.equal(scores.skilling, null);
  const details = service._calculateV26ShrineDetails(cardData, clientData);
  assert.equal(details.battle.length, 0);
  assert.equal(details.skilling.length, 0);
});

test('装备估值冻结首次资产行情，房屋与技能仍读取实时公平价值', () => {
  const service = new BuildScoreService(
    createMarketService({}, {'/items/acrobatic_hood': {0: 888888}, '/items/fireball': {0: 1000}})
  );
  const item = {
    itemHrid: '/items/acrobatic_hood',
    itemLocationHrid: '/item_locations/head',
    enhancementLevel: 0,
    count: 1
  };
  assert.equal(service._getItemValue(item, clientData), 888888);
  service.marketService.marketItemValues = {
    '/items/acrobatic_hood': {0: 999999},
    '/items/fireball': {0: 2000}
  };
  assert.equal(service._getItemValue(item, clientData), 888888, '装备应继续使用首次资产快照');
  assert.equal(service._fairValue('/items/acrobatic_hood'), 999999, '实时公平价值应读取更新后的行情');
  assert.equal(
    service._calculateV26AbilityCost({abilityHrid: '/abilities/fireball', level: 1}, clientData),
    2000,
    '技能评分应读取更新后的实时行情'
  );
});

test('评分缓存只在当前输入版本内复用，失效后同一名片数据也会重新计算', async () => {
  const service = new BuildScoreService(createMarketService());
  const data = createCardData('actual');
  const first = service.calculate(data, true);
  const reused = service.calculate(data, true);
  assert.equal(first, reused, '输入未变化时应复用同一次计算');
  await first;

  service.invalidateScoreCache();
  const refreshed = service.calculate(data, true);
  assert.notEqual(first, refreshed, '行动增益、任务或行情变化后必须重新计算');
  await refreshed;
  assert.equal(service.isScoreInputField('equipmentTaskActionBuffs'), true);
  assert.equal(service.isScoreInputField('characterQuests'), true);
  assert.equal(service.isScoreInputField('characterGuildBuffMap'), true);
  for (const field of [
    'mooPassActionTypeBuffsMap', 'communityActionTypeBuffsMap', 'houseActionTypeBuffsMap', 'guildActionTypeBuffsMap', 'achievementActionTypeBuffsMap',
    'consumableActionTypeBuffsMap', 'equipmentActionTypeBuffsMap', 'personalActionTypeBuffsMap'
  ]) {
    assert.equal(service.isScoreInputField(field), true, `${field} 应使评分缓存失效`);
  }
});

test('实际样例装备分与 MWITools v26.4.28 一致', () => {
  const service = new BuildScoreService(createMarketService());
  const scores = service._calculateGearScores(createCardData('actual'), clientData);
  // 基准值由 MWITools v26.4.28 的 calculateGearScores 使用同一份角色与行情数据计算。
  assert.equal(service.v26EnhancementProfile.playerLevel, 148);
  assert.equal(service.v26EnhancementProfile.tool.enhancementLevel, 18);
  assert.equal(scores.combatEquipment, 23261.91703129555);
  assert.equal(scores.skillingTools, 30.3521318209748);
  assert.equal(scores.skillingEquipment, 5875.001);
});

test('精炼与 charm 估值按当前茶槽投影工匠减料和茶消耗', () => {
  const service = new BuildScoreService(createMarketService());
  const tailoringProjection = service._v26ProjectProductionAction(
    '/actions/tailoring/magicians_hat_refined',
    clientData
  );
  assert.ok(tailoringProjection, '裁缝精炼应能生成生产投影');
  assert.ok(
    Math.abs(tailoringProjection.inputs[0].effectiveCount - 100 * (1 - 0.110058)) < 1e-9,
    '工匠茶与暴饮之囊应按当前茶槽把 100 个精炼碎片减到 88.9942 个'
  );
  assert.equal(tailoringProjection.teaInputs.length, 3, '三格饮料都应计入精炼茶消耗');

  const richRaw = structuredClone(characterData);
  richRaw.consumableActionTypeBuffsMap = {
    '/action_types/tailoring': [
      {
        typeHrid: '/buff_types/artisan',
        flatBoost: 0.2,
        ratioBoost: 0
      }
    ]
  };
  service.ctx = {
    ...service.ctx,
    DataHub: {characterData: {raw: richRaw}}
  };
  const authoritativeProjection = service._v26ProjectProductionAction(
    '/actions/tailoring/magicians_hat_refined',
    clientData
  );
  assert.ok(
    Math.abs(authoritativeProjection.inputs[0].effectiveCount - 80) < 1e-9,
    '已有官方行动增益时应使用权威工匠减料 20%，不能再叠加茶面值'
  );
});

test('任务装备增益只对进行中的随机行动任务生效', () => {
  const service = new BuildScoreService(createMarketService());
  const detail = clientData.actionDetailMap['/actions/tailoring/magicians_hat_refined'];
  const taskBuff = {typeHrid: '/buff_types/artisan', flatBoost: 0.2};
  const activeTask = {
    category: '/quest_category/random_task',
    type: '/quest_type/action',
    actionHrid: detail.hrid,
    status: '/quest_status/in_progress'
  };
  const raw = (quest) => ({
    characterQuests: [
      quest
    ],
    equipmentTaskActionBuffs: [
      taskBuff
    ]
  });

  assert.equal(service._v26ActionBuffs(detail, raw(activeTask)).length, 1);
  for (const quest of [
    {
      ...activeTask,
      status: '/quest_status/claimed'
    }, {...activeTask, status: '/quest_status/completed'}, {
      ...activeTask,
      status: '/quest_status/discarded'
    }, {...activeTask, status: '/quest_status/new'}, {
      ...activeTask,
      category: '/quest_category/tutorial'
    },
    {
      ...activeTask,
      type: '/quest_type/monster'
    }
  ]) {
    assert.equal(service._v26ActionBuffs(detail, raw(quest)).length, 0);
  }
  assert.equal(
    service._v26ActionBuffs(detail, raw({...activeTask, actionHrid: '/actions/tailoring/dragon_belt'})).length,
    0
  );
});

test('公平价值按 MWITools 口径：官方市场价值优先，其次左右报价平均', () => {
  const service = new BuildScoreService(createMarketService({}, {'/items/acrobatic_hood': {0: 888888}}));
  // 官方市场价值优先
  assert.equal(service._fairValue('/items/acrobatic_hood'), 888888);
  // 无官方价值时取左右报价平均
  assert.equal(service._fairValue('/items/abyssal_essence'), (220 + 215) / 2);
  assert.equal(service._fairValue('/items/coin'), 1);
});

test('装备按工具/战斗/生活分类分别计入战力分', () => {
  const service = new BuildScoreService(createMarketService({}, {}));
  const toolItem = {
    itemHrid: '/items/abyssal_essence',
    itemLocationHrid: '/item_locations/foraging_tool',
    enhancementLevel: 0,
    count: 1
  };
  const combatItem = {
    itemHrid: '/items/acrobatic_hood',
    itemLocationHrid: '/item_locations/head',
    enhancementLevel: 0,
    count: 1
  };
  const skillingItem = {
    itemHrid: '/items/advanced_alchemy_charm',
    itemLocationHrid: '/item_locations/necklace',
    enhancementLevel: 0,
    count: 1
  };

  const toolClass = service._classifyEquippedItem(toolItem, clientData);
  const combatClass = service._classifyEquippedItem(combatItem, clientData);
  const skillingClass = service._classifyEquippedItem(skillingItem, clientData);

  assert.equal(toolClass.isTool, true);
  assert.equal(toolClass.isCombat, false);
  assert.equal(toolClass.isSkilling, true);
  assert.equal(combatClass.isCombat, true);
  assert.equal(combatClass.isTool, false);
  assert.equal(skillingClass.isSkilling, true);
  assert.equal(skillingClass.isCombat, false);

  const gearScores = service._calculateGearScores(
    {
      player: {equipment: [
          toolItem, combatItem, skillingItem
        ], characterItems: [
          toolItem, combatItem, skillingItem
        ]}
    },
    clientData
  );
  assert.ok(gearScores.combatEquipment > 0, '战斗装备应计入战斗装备分');
  assert.ok(gearScores.skillingTools > 0, '工具应计入生活工具分');
  assert.ok(gearScores.skillingEquipment > 0, '生活装备应计入生活装备分');
  // 库存位置物品不参与战力分
  const inventoryItem = {...combatItem, itemLocationHrid: '/item_locations/inventory'};
  const inventoryScores = service._calculateGearScores(
    {player: {equipment: [
          inventoryItem
        ]}},
    clientData
  );
  assert.equal(inventoryScores.combatEquipment, 0, '库存物品不计入战力分');
});

test('房屋按战斗/生活可用类型分类计入战力分', () => {
  const service = new BuildScoreService(createMarketService({}, {}));
  const houseScores = service._calculateHouseScores(
    {characterHouseRoomMap: {'/house_rooms/archery_range': 1, '/house_rooms/brewery': 1}},
    clientData
  );
  assert.ok(houseScores.combat > 0, '战斗房屋应计入战斗房屋分');
  assert.ok(houseScores.skilling > 0, '生活房屋应计入生活房屋分');
  assert.ok(Math.abs(houseScores.all - (houseScores.combat + houseScores.skilling)) < 1e-9, '总房屋分等于战斗加生活');
});

test('强化装备估值按 MWITools v26 口径：与公平价值偏差不超过 20% 时用公平价值，否则用强化计划成本', () => {
  const service = new BuildScoreService(createMarketService({}, {}));
  const boots = {
    itemHrid: '/items/pathseeker_boots_refined',
    itemLocationHrid: '/item_locations/feet',
    enhancementLevel: 12,
    count: 1
  };
  // +12 真实数据：公平价值 2.725B（左 2.75B / 右 2.7B 平均），v26 强化计划成本约 1.518B，偏差大于 20% → 取强化成本。
  const fairValue = service._fairValue(boots.itemHrid, 12);
  assert.equal(fairValue, (2750000000 + 2700000000) / 2);
  const plan = service._calculateV26EnhancementPlan(boots.itemHrid, 12, clientData, {});
  assert.equal(plan.status, 'complete');
  const enhancementCost = plan.totalCost;
  const deviation = Math.abs(fairValue - enhancementCost) / enhancementCost;
  assert.ok(deviation > 0.2, '该装备偏差应大于 20%');
  assert.equal(service._getItemValue(boots, clientData), enhancementCost);

  // 官方市场价值与强化成本一致时偏差为 0 ≤ 20% → 用公平价值（官方市场价值）。
  const marketValueService = new BuildScoreService(
    createMarketService({}, {'/items/pathseeker_boots_refined': {12: enhancementCost}})
  );
  assert.equal(marketValueService._getItemValue(boots, clientData), enhancementCost);

  // 未强化装备不参与强化成本估值，直接按公平价值。
  const plainBoots = {...boots, enhancementLevel: 0};
  assert.equal(service._getItemValue(plainBoots, clientData), service._fairValue(boots.itemHrid, 0));
});

test('地下城商店代币与无市场价装备按 MWITools v26.4.28 兜底', () => {
  const service = new BuildScoreService(createMarketService());
  const context = {cache: new Map(), visited: new Set()};
  // Enchanted Token 按兑换 Bishops Scroll 的收益折算：7.9M / 2000 = 3950。
  assert.equal(service._v26ShopCurrencyValue('/items/enchanted_token', clientData), 3950);
  // 星座神殿新增的 Constellation Token 也按官方商店兑换链估值，不能因硬编码代币清单漏掉。
  const constellationClientData = {
    ...clientData,
    shopItemDetailMap: {
      '/shop_items/taurus_horn': clientData.shopItemDetailMap['/shop_items/taurus_horn']
    },
    taskShopItemDetailMap: {},
    labyrinthShopItemDetailMap: {}
  };
  const constellationService = new BuildScoreService(createMarketService({}, {'/items/taurus_horn': {0: 30_000_000}}));
  assert.equal(
    constellationService._v26ShopCurrencyValue('/items/constellation_token', constellationClientData),
    10_000
  );
  assert.equal(
    constellationService._v26AssetValue('/items/constellation_token', 0, constellationClientData, {
      cache: new Map(),
      visited: new Set()
    }),
    10_000
  );
  // Enchanted Cloak 商店成本 = 27000 × 3950；+2 强化计划在该底子上继续计算。
  assert.equal(service._v26AcquisitionCostValue('/items/enchanted_cloak', 0, clientData, context), 106650000);
  assert.equal(
    service._getItemValue(
      {
        itemHrid: '/items/enchanted_cloak',
        itemLocationHrid: '/item_locations/back',
        enhancementLevel: 2,
        count: 1
      },
      clientData
    ),
    111085775.29865241
  );
  // 无市场价且无其他获取路径时，与 MWITools getAssetValue 一样回退官方出售价。
  assert.equal(
    service._getItemValue(
      {
        itemHrid: '/items/expert_task_badge',
        itemLocationHrid: '/item_locations/trinket',
        enhancementLevel: 0,
        count: 1
      },
      clientData
    ),
    1000
  );
});

test('强化成功率表与官方数据一致（防止硬编码漂移）', () => {
  const service = new BuildScoreService(createMarketService({}, {}));
  const official = clientData.enhancementLevelSuccessRateTable;
  assert.ok(Array.isArray(official) && official.length > 0, '官方成功率表应存在');
  assert.equal(service.enhancementSuccessRates.length, official.length, '成功率表长度应一致');
  service.enhancementSuccessRates.forEach((rate, index) => {
    assert.equal(rate, Math.round(official[index] * 100), `第 ${index} 级成功率不一致`);
  });
});

test('背部装备（披风）强化估值与 MWITools v26.4.28 一致：强制保护之镜且允许贤者之镜', () => {
  // 真实市场无披风报价，用官方市场价值构造有价场景验证逻辑（0 级提供底子价、12 级提供强化价）；
  // 同时给贤者之镜足够低的报价，确保测试能覆盖“强制保护之镜仍允许贤者之镜方案”的分支。
  const capeMarket = {
    '/items/enchanted_cloak': {0: 50000000, 12: 3000000000},
    '/items/philosophers_mirror': {0: 1000000}
  };
  const withPhiMirror = new BuildScoreService(createMarketService({}, capeMarket));
  const withoutPhiMirror = new BuildScoreService(createMarketService({withoutPhiMirror: true}, capeMarket));
  const cape = {
    itemHrid: '/items/enchanted_cloak',
    itemLocationHrid: '/item_locations/back',
    enhancementLevel: 12,
    count: 1
  };
  const withValue = withPhiMirror._getItemValue(cape, clientData);
  const withoutValue = withoutPhiMirror._getItemValue(cape, clientData);
  // 与 v26.4.28 getEnhancedEquipmentCost 一致：背部装备 allowPhilosopherMirror: true，
  // 有贤者之镜价格时可采用更便宜的贤者之镜方案，估值随镜价变化。
  assert.ok(withValue > 0 && withoutValue > 0, '有市场价值时披风估值应大于 0');
  assert.ok(withValue < withoutValue, '有镜价时应能采用更便宜的贤者之镜方案');
  // 无镜价时贤者之镜方案不可用，估值与禁用等价。
  assert.equal(withoutPhiMirror._getItemValue(cape, clientData), withoutValue);
  // 背部装备计划强制使用保护之镜（forcedProtectionItemHrid），仍可完成。
  const plan = withPhiMirror._calculateV26EnhancementPlan(cape.itemHrid, 12, clientData, {
    forcedProtectionItemHrid: '/items/mirror_of_protection',
    allowPhilosopherMirror: true
  });
  assert.equal(plan.status, 'complete');
  assert.ok(plan.totalCost > 0, '披风强化计划成本应大于 0');
  // 无市场价的披风与 v26 acquisitionCostValue 一致：底子按制作/精炼获取成本链估值，
  // 强化计划仍可完成，估值大于 0。
  const noPriceCape = new BuildScoreService(createMarketService({}, {}));
  assert.ok(noPriceCape._getItemValue(cape, clientData) > 0, '无市场价时披风应按获取成本链估值');
  const noPricePlan = noPriceCape._calculateV26EnhancementPlan(cape.itemHrid, 12, clientData, {
    forcedProtectionItemHrid: '/items/mirror_of_protection',
    allowPhilosopherMirror: true
  });
  assert.equal(noPricePlan.status, 'complete');
  // 背部装备识别：位置、命名与装备详情任一命中。
  assert.equal(withPhiMirror._isBackEquipment('/items/enchanted_cloak', '/item_locations/back', clientData), true);
  assert.equal(withPhiMirror._isBackEquipment('/items/sinister_cape_refined', '', clientData), true);
  assert.equal(
    withPhiMirror._isBackEquipment('/items/pathseeker_boots_refined', '/item_locations/feet', clientData),
    false
  );
});

test('战力打造分（旧版）保持 v2.7.20 算法：强化等级大于 1 按强化成本、否则按市场价加权', () => {
  const service = new BuildScoreService(createMarketService({}, {}));
  const enhanced = {
    itemHrid: '/items/pathseeker_boots_refined',
    itemLocationHrid: '/item_locations/feet',
    enhancementLevel: 12,
    count: 1
  };
  const plain = {
    itemHrid: '/items/pathseeker_boots_refined',
    itemLocationHrid: '/item_locations/feet',
    enhancementLevel: 0,
    count: 1
  };
  const enhancedScore = service._calculateEquipmentScore(
    {player: {equipment: [
          enhanced
        ]}},
    clientData
  );
  const best = service._findBestEnhanceStrategyWithPhiMirror(enhanced.itemHrid, 12, clientData);
  assert.equal(enhancedScore, Math.round(best.totalCost) / 1_000_000, '旧版强化装备应按强化成本估值');
  const plainScore = service._calculateEquipmentScore(
    {player: {equipment: [
          plain
        ]}},
    clientData
  );
  assert.equal(plainScore, (300000000 * 0.5) / 1_000_000, '旧版未强化装备应按市场价 0.5/0.5 加权');
});

test('旧版战力分市场单侧缺价（报价填 0 或 -1）时不漏算有效报价', () => {
  const service = new BuildScoreService(createMarketService({}, {}));
  // 0 与 -1 都按缺价处理：单侧有效时直接取该侧，不再把有效报价按比例打折成 0。
  service.marketService.marketData = {
    '/items/test_ask_missing': {0: {a: 0, b: 100}},
    '/items/test_bid_missing': {0: {a: 60, b: -1}},
    '/items/test_both_valid': {0: {a: 80, b: 40}},
    '/items/test_both_missing': {0: {a: 0, b: -1}}
  };
  assert.equal(service._getItemMarketPrice('/items/test_ask_missing'), 100);
  assert.equal(service._getItemMarketPrice('/items/test_bid_missing'), 60);
  assert.equal(service._getItemMarketPrice('/items/test_both_valid'), 80);
  assert.equal(service._getItemMarketPrice('/items/test_both_missing'), 0);
  // 加权取值同样把 0 当缺价：单侧有效时按该侧完整计价，不再打五折。
  assert.equal(service._getWeightedMarketPrice('/items/test_ask_missing', 0.5), 100);
  assert.equal(service._getWeightedMarketPrice('/items/test_both_valid', 0.5), 60);
});

test('公会神龛分与 MWITools v26.4.28 对齐：代币与信用按完整转换链估值，数据缺失时为 null', async () => {
  const baseCard = createCardData('plain');
  const guildBuffs = characterData.characterGuildBuffMap;
  assert.ok(guildBuffs && Object.keys(guildBuffs).length > 0, '测试角色应有公会 Buff 数据');

  // 无公会数据：神龛两组都为 null，总分不含神龛。
  const noGuildCard = {...baseCard};
  delete noGuildCard.characterGuildBuffMap;
  const noGuildScore = await new BuildScoreService(createMarketService()).calculate(noGuildCard, true);
  assert.equal(noGuildScore.battle.shrine, null);
  assert.equal(noGuildScore.skilling.shrine, null);

  // 有公会数据（真实数据）：代币与信用按完整转换链估值（可转换来源物市场价折算），
  // 战斗神龛 = 622.14（基准值随测试市场数据更新而重新生成）；生活组无生活 Buff 时为 0。
  const expectedBattleShrine = 622.14;
  const realCard = {...baseCard, characterGuildBuffMap: guildBuffs};
  const realScore = await new BuildScoreService(createMarketService()).calculate(realCard, true);
  assert.equal(realScore.battle.shrine, expectedBattleShrine);
  assert.equal(realScore.skilling.shrine, 0);
  assert.ok(
    Math.abs(
      realScore.battle.total -
        (realScore.battle.house + realScore.battle.abilities + realScore.battle.equipment + expectedBattleShrine)
    ) < 1e-9,
    '战斗总分应包含战斗神龛'
  );

  // 信用价值按可转换来源物市场价折算（min）：注入来源物价格后 blue 信用不高于 5:1 折算价。
  const conversionService = new BuildScoreService(createMarketService({}, {'/items/abyssal_essence': {0: 1000}}));
  const blueCredit = conversionService._v26GuildCreditValue('/items/blue_guild_credit', clientData);
  assert.ok(blueCredit > 0, '真实数据下 blue 信用应有来源物可折算');
  assert.ok(blueCredit <= 1000 * 5, 'blue 信用应按来源物折算且不高于注入折算价');
  // 代币价值按可兑换信用的最大折算：1 个 guild_token 可兑 10 个 blue 信用（真实客户端数据）。
  const tokenValue = conversionService._v26GuildTokenValue(clientData);
  assert.ok(tokenValue >= blueCredit * 10, '代币应不低于可兑换信用的折算价');

  // 装备隐藏时神龛仍计入（与 v26.4.28 一致）：战斗总分 = 战斗房屋 + 神龛。
  const hiddenCard = {...realCard, hideWearableItems: true};
  const hiddenScore = await new BuildScoreService(createMarketService()).calculate(hiddenCard, true);
  assert.equal(hiddenScore.battle.equipment, 0);
  assert.equal(hiddenScore.battle.abilities, 0);
  assert.ok(
    Math.abs(hiddenScore.battle.total - (hiddenScore.battle.house + expectedBattleShrine)) < 1e-9,
    '隐藏装备时战斗总分应含房屋与神龛'
  );
});

test('公会神龛评分按 MWITools v26.4.28 使用个人增益等级，不受公会神龛建筑等级截断', () => {
  const service = new BuildScoreService(createMarketService());
  // 只保留 force_combat 并提升到 3 级；公会 force 神龛 2 级。
  const guildBuffs = {
    '/guild_buffs/force_combat': {guildBuffHrid: '/guild_buffs/force_combat', level: 3}
  };
  const baseCard = {player: {}, abilities: [], characterHouseRoomMap: {}, characterGuildBuffMap: guildBuffs};
  // 基准值由测试市场数据 + 转换链估值确定：force 神龛 1/2/3 级成本
  // 分别为 4.24M / 10.12M / 25.315M，两级合计 14.36、三级合计 39.675。

  // MWITools 的 getGuildShrineValues 直接使用个人增益等级，不读取 guildBuildingLevelMap。
  const withShrine = service._v26GuildShrineScores(
    {...baseCard, guildBuildingLevelMap: {'/guild_shrines/force': 2}},
    clientData
  );
  assert.equal(withShrine.battle, 39.675);
  assert.equal(withShrine.skilling, 0);

  // 无公会建筑数据时同样累加个人三级。
  const withoutShrine = service._v26GuildShrineScores(baseCard, clientData);
  assert.equal(withoutShrine.battle, 39.675);

  // 逐项明细与聚合口径一致：单增益行合计等于该组总分，行带生效等级。
  const detail = service._calculateV26ShrineDetails(
    {...baseCard, guildBuildingLevelMap: {'/guild_shrines/force': 2}},
    clientData
  );
  assert.equal(detail.battle.length, 1);
  assert.equal(detail.battle[0].hrid, '/guild_buffs/force_combat');
  // 官方 UI 按 guildShrineNames.<神龛hrid> 显示名称，明细行需携带神龛 hrid 供取名。
  assert.equal(detail.battle[0].shrineHrid, '/guild_shrines/force');
  assert.equal(detail.battle[0].level, 3, '评分明细应显示个人增益等级');
  assert.equal(detail.battle[0].value, 39.675);
  assert.equal(detail.skilling.length, 0);
});

// 名片图标角标值（与 MWITools v26.4.18 起“护符等装备显示真正的需求等级”一致）。
function loadCardItemRenderers() {
  const context = {
    i18n: {
      languageKey: 'zh',
      t(key) {
        return key;
      },
      pick(entry) {
        return entry?.zh ?? entry?.en ?? '';
      }
    },
    TemplateRenderer: createTemplateRenderer(),
    DataHub: {
      clientData: {raw: clientData},
      getLocalizedGameName(group, hrid) {
        const detailMap =
          group === 'skillNames' ? clientData.skillDetailMap : group === 'itemNames' ? clientData.itemDetailMap : null;
        return detailMap?.[hrid]?.name || hrid.split('/').pop().replace(/_/g, ' ');
      },
      getGameI18nResources() {
        return null;
      }
    },
    utils: {
      substrLastSlash(value) {
        return String(value).split('/').pop();
      },
      escapeHtml(value) {
        return String(value);
      }
    },
    state: {cardContentMode: 'all'}
  };
  return vm.runInNewContext(
    `${readVmSource('src/modules/character-card/data.js', 'src/modules/character-card/renderer.js')}
        const createSvgIcon = (itemId, type) => '<svg data-type="' + (type || 'items') + '" data-hrid="' + itemId + '"></svg>';
        const equipmentRenderer = new CharacterCardEquipmentRenderer({ctx: {DataHub, i18n, utils}, createSvgIcon});
        const lifeRenderer = new CharacterCardLifeRenderer({ctx: {DataHub, i18n, utils}, createSvgIcon});
        ({
            getCardItemLevel,
            generateEquipmentPanel: equipmentRenderer.generateEquipmentPanel.bind(equipmentRenderer),
            generateLifeToolsPanel: lifeRenderer.generateLifeToolsPanel.bind(lifeRenderer)
        });`,
    context
  );
}

// 图标块按 data-card-item-hrid 切分，逐块取自己的角标；没有角标记为 null。
function collectCardItemBadges(html) {
  const badges = {};
  html
    .split('data-card-item-hrid="')
    .slice(1)
    .forEach((block) => {
      const itemHrid = block.slice(0, block.indexOf('"'));
      const matched = block.match(/class="mst-item-level">(\d+)</);
      badges[itemHrid] = matched ? Number(matched[1]) : null;
    });
  return badges;
}

test('装备图标角标按官方需求等级显示，无需求等级的装备回落到官方物品等级', () => {
  const renderers = loadCardItemRenderers();
  const rawClientData = {raw: clientData};

  // 全量核对 init_client 数据：有需求等级的装备取最高需求（精炼装备、护符、袋子按总等级），
  // 官方没有需求等级的装备（项链、戒指、耳环、任务徽章）回落到官方物品等级。
  Object.entries(clientData.itemDetailMap).forEach(
    ([
      itemHrid, detail
    ]) => {
      if (!detail.equipmentDetail) return;
      const requirements = (detail.equipmentDetail.levelRequirements || []).map(
        (requirement) => Number(requirement.level) || 0
      );
      const expected = requirements.length ? Math.max(...requirements) : Number(detail.itemLevel || 0);
      assert.equal(
        renderers.getCardItemLevel(rawClientData, itemHrid),
        expected,
        `${itemHrid} 角标等级与官方数据不一致`
      );
    }
  );

  // 关键样本锁定口径（数据更新后这些值若变化，需要重新核对官方数据）。
  assert.equal(renderers.getCardItemLevel(rawClientData, '/items/acrobatic_hood_refined'), 110);
  assert.equal(renderers.getCardItemLevel(rawClientData, '/items/master_alchemy_charm'), 100);
  assert.equal(renderers.getCardItemLevel(rawClientData, '/items/guzzling_pouch'), 1250);
  assert.equal(renderers.getCardItemLevel(rawClientData, '/items/philosophers_ring'), 90);
  assert.equal(renderers.getCardItemLevel(rawClientData, '/items/advanced_task_badge'), 30);
  assert.equal(renderers.getCardItemLevel(rawClientData, '/items/not_an_item'), 0);
});

test('名片装备与生活工具图标渲染的角标与官方需求等级一致', () => {
  const renderers = loadCardItemRenderers();
  const rawClientData = {raw: clientData};
  const wornItems = characterData.characterItems.filter(
    (item) => item.itemLocationHrid !== '/item_locations/inventory'
  );

  const equipmentBadges = collectCardItemBadges(renderers.generateEquipmentPanel({characterItems: wornItems}));
  const combatBadges = Object.fromEntries(
    Object.entries(equipmentBadges).filter(
      ([
        itemHrid
      ]) => !itemHrid.includes('_tool')
    )
  );
  assert.equal(Object.keys(combatBadges).length, 14, '战斗装备面板应渲染角色当前穿戴的 14 件装备图标');
  // 当前角色：精炼装备与护符按需求等级（110 / 100），袋子按总等级（1250），
  // 项链戒指耳环与任务徽章官方没有需求等级，沿用官方物品等级 90 / 60。
  assert.equal(equipmentBadges['/items/magicians_hat_refined'], 110);
  assert.equal(equipmentBadges['/items/blooming_trident_refined'], 110);
  assert.equal(equipmentBadges['/items/master_attack_charm'], 100);
  assert.equal(equipmentBadges['/items/guzzling_pouch'], 1250);
  assert.equal(equipmentBadges['/items/philosophers_necklace'], 90);
  assert.equal(equipmentBadges['/items/expert_task_badge'], 60);
  Object.entries(equipmentBadges).forEach(
    ([
      itemHrid, badge
    ]) => {
      assert.equal(badge, renderers.getCardItemLevel(rawClientData, itemHrid), `${itemHrid} 渲染角标与官方等级不一致`);
    }
  );

  const toolsHTML = renderers.generateLifeToolsPanel(
    {characterSkills: characterData.characterSkills},
    {equipment: wornItems}
  );
  const toolBadges = collectCardItemBadges(toolsHTML);
  assert.equal(Object.keys(toolBadges).length, 10, '生活工具面板应渲染 10 个工具位');
  Object.entries(toolBadges).forEach(
    ([
      itemHrid, badge
    ]) => {
      assert.equal(badge, renderers.getCardItemLevel(rawClientData, itemHrid), `${itemHrid} 工具角标与官方等级不一致`);
    }
  );
});

test('名片装备面板包含腰带槽位', () => {
  const renderers = loadCardItemRenderers();
  const html = renderers.generateEquipmentPanel({
    characterItems: [
      {
        itemHrid: '/items/dragon_belt',
        itemLocationHrid: '/item_locations/belt',
        enhancementLevel: 3,
        count: 1
      }
    ]
  });
  assert.match(html, /data-card-item-hrid="\/items\/dragon_belt"/);
  assert.match(html, /data-card-item-location="\/item_locations\/belt"/);
  assert.match(html, /data-card-item-level="3"/);
});

// 评分块的 DOM 桩：只提供 renderBuildScore 用到的方法（行查询、classList、hidden）。
function createScoreElementStub() {
  const createRow = () => ({
    hidden: false,
    classList: {toggle() {}},
    querySelector: () => ({textContent: ''})
  });
  const rows = {battle: createRow(), skilling: createRow()};
  return {
    rows,
    querySelector(selector) {
      const matched = /data-score-row="(battle|skilling)"/.exec(String(selector));
      return matched ? rows[matched[1]] : null;
    },
    querySelectorAll: () => []
  };
}

test('评分行随名片内容模式显示：战斗只看战斗分、生活只看生活分、全部两个都看', () => {
  const renderer = loadBuildScoreDetailRenderer();
  const newVersionScore = {
    battle: {total: 12.3},
    skilling: {total: 4.5, available: true},
    equipmentHidden: false,
    newVersion: true
  };

  renderer.state.cardContentMode = 'combat';
  let element = createScoreElementStub();
  renderer.renderBuildScore(element, newVersionScore);
  assert.equal(element.rows.battle.hidden, false, '战斗布局应显示战斗分');
  assert.equal(element.rows.skilling.hidden, true, '战斗布局不应显示生活分');

  renderer.state.cardContentMode = 'life';
  element = createScoreElementStub();
  renderer.renderBuildScore(element, newVersionScore);
  assert.equal(element.rows.battle.hidden, true, '生活布局不应显示战斗分');
  assert.equal(element.rows.skilling.hidden, false, '生活布局应显示生活分');

  renderer.state.cardContentMode = 'all';
  element = createScoreElementStub();
  renderer.renderBuildScore(element, newVersionScore);
  assert.equal(element.rows.battle.hidden, false, '全部布局应显示战斗分');
  assert.equal(element.rows.skilling.hidden, false, '全部布局应显示生活分');

  // 计算中/错误提示只留在当前内容模式显示的那一行，不重复显示。
  renderer.state.cardContentMode = 'life';
  element = createScoreElementStub();
  renderer.renderBuildScore(element, 'calculating');
  assert.equal(element.rows.battle.hidden, true);
  assert.equal(element.rows.skilling.hidden, false);

  // 生活分不可用（资料页缺少工具数据）时仍按内容模式隐藏，只在生活布局显示“-”。
  renderer.state.cardContentMode = 'all';
  element = createScoreElementStub();
  renderer.renderBuildScore(element, {...newVersionScore, skilling: {available: false}});
  assert.equal(element.rows.skilling.hidden, false);
});

test('战力打造分只有一个分数，任何内容模式下都显示战斗行', () => {
  const renderer = loadBuildScoreDetailRenderer();
  const legacyScore = {total: 8.8, equipmentHidden: false, newVersion: false};

  [
    'combat', 'life', 'all'
  ].forEach((mode) => {
    renderer.state.cardContentMode = mode;
    const element = createScoreElementStub();
    renderer.renderBuildScore(element, legacyScore);
    assert.equal(element.rows.battle.hidden, false, `${mode} 布局应显示战力打造分`);
    assert.equal(element.rows.skilling.hidden, true, `${mode} 布局不应显示生活分`);
  });
});
