'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {readRuntimeSource, readSourceFile, readVmSource} = require('./helpers/source.js');

const i18nMessagesPath = path.resolve(__dirname, '..', 'src', 'common', 'messages.js');
const i18nMessageFiles = [
  'src/common/messages.js'
];
const source = readRuntimeSource();
const i18nMessagesSource = fs.readFileSync(i18nMessagesPath, 'utf8');
const headerSource = fs.readFileSync(path.resolve(__dirname, '..', 'userscript-header.txt'), 'utf8');
const originalEdsPath = path.resolve(__dirname, '..', 'references', 'legacy-scripts', 'eds', 'eds.script.user.js');
const originalEdsSource = fs.readFileSync(originalEdsPath, 'utf8');
const clientDataPath = path.resolve(__dirname, '..', 'references', 'game-data', 'init_client_data.json');
const clientData = JSON.parse(fs.readFileSync(clientDataPath, 'utf8'));
const characterDataPath = path.resolve(__dirname, '..', 'references', 'game-data', 'init_character_data.json');
const characterDataFixture = JSON.parse(fs.readFileSync(characterDataPath, 'utf8'));

function findSourceMarker(marker, fromIndex = 0) {
  if (typeof marker === 'string') return source.indexOf(marker, fromIndex);

  const match = source.slice(fromIndex).match(marker);
  return match?.index == null ? -1 : fromIndex + match.index;
}

function extractBetween(startMarker, endMarker) {
  const start = findSourceMarker(startMarker);
  const end = findSourceMarker(endMarker, start);
  assert.ok(start >= 0 && end > start, `无法提取 ${startMarker}`);
  return source.slice(start, end);
}

function loadI18nMessageGroups() {
  const moduleSource = readVmSource(...i18nMessageFiles);
  return vm.runInNewContext(`${moduleSource}\nI18N_MESSAGE_GROUPS;`);
}

function loadHouseCalculator() {
  const i18n = {
    t(key, ...args) {
      return `${key}:${args.join(',')}`;
    }
  };
  return vm.runInNewContext(
    `${readVmSource('src/modules/house-calculator/calculator.js')}
        HouseCalculator;`,
    {i18n}
  );
}

function loadClipboardParser() {
  const context = {
    CONFIG: {},
    DataHub: {},
    CharacterDataService: {},
    MarketMateBridge: {},
    MutationObserver: class {},
    Notifier: {},
    i18n: {},
    utils: {},
    window: {}
  };
  const ClipboardCartImportFeature = vm.runInNewContext(
    `${readVmSource('src/common/ui.js')}
        class ClipboardCartImportFeatureWithContext extends ClipboardCartImportFeature {
          constructor() {
            super({
            CONFIG,
            DataHub,
            CharacterDataService,
            MarketMateBridge,
            LanguageEvents: {subscribe() {}},
            i18n,
            utils
          }, Notifier);
          }
        }
        ClipboardCartImportFeatureWithContext;`,
    context
  );
  return new ClipboardCartImportFeature();
}

function loadProfileStore(now) {
  const localStorage = {
    values: new Map(),
    getItem(key) {
      return this.values.get(key) ?? null;
    },
    setItem(key, value) {
      this.values.set(key, String(value));
    }
  };
  const context = {
    CONFIG: {PROFILE_CACHE_TTL: 1000, PROFILE_CACHE_LIMIT: 2, PROFILE_CACHE_MAX_BYTES: 1024 * 1024},
    STORAGE_KEYS: {PROFILE_CACHE: 'MST_CC_profiles'},
    CustomEvent: class {
      constructor(type, options) {
        this.type = type;
        this.detail = options?.detail;
      }
    },
    Date: class extends Date {
      static now() {
        return now.value;
      }
    },
    console,
    localStorage,
    window: {dispatchEvent() {}}
  };
  const methods = vm.runInNewContext(
    `${readVmSource('src/common/data.js')}
        createDataHub({CONFIG, i18n: {}, pageWindow: window}, STORAGE_KEYS);`,
    context
  );
  methods.characterData.profiles = {};
  return Object.assign(methods, {localStorage});
}

function loadCardDataAdapter() {
  return vm.runInNewContext(
    `${readVmSource('src/modules/character-card/data.js')}
        createCharacterCardDataAdapter({DataHub: {}, i18n: {t(key) { return key; }}, utils});`,
    {
      utils: {
        substrLastSlash(value) {
          return String(value).split('/').pop();
        }
      }
    }
  );
}

function loadLanguageEvents() {
  const events = [];
  const service = vm.runInNewContext(`${readVmSource('src/common/i18n.js')}\ncreateLanguageEvents();`, {
    CustomEvent: class {
      constructor(type, options) {
        this.type = type;
        this.detail = options?.detail;
      }
    },
    console,
    window: {dispatchEvent: (event) => events.push(event)}
  });
  return {service, events};
}

function loadClientDataCacheMethods({pageWindow = {}, localStorage}) {
  const result = vm.runInNewContext(
    `${readVmSource('src/common/data.js')}
        createDataHub({CONFIG: {}, i18n: {}, pageWindow}, STORAGE_KEYS);`,
    {
      console,
      localStorage,
      pageWindow,
      CustomEvent: class {
        constructor(type, options) {
          this.type = type;
          this.detail = options?.detail;
        }
      },
      window: {dispatchEvent() {}}
    }
  );
  return Object.assign({clientDataCacheSource: ''}, result);
}

function loadUtils() {
  return Function(
    `${readVmSource('src/common/runtime.js')}
        return createRuntimeUtils({
            DataHub: {
                resolveItemName(value) { return value; },
                getHouseDetail() { return null; },
                clientData: {indexes: {}}
            },
            i18n: {languageKey: 'zh', locale: 'zh-CN', t(key) { return key; }}
        }, {
            SpriteService: {getUseHref() {}, get() {}, markDomChanged() {}},
            DomObserverService: {subscribe() {}}
        });`
  )();
}

function loadDataHub(runtime = {}) {
  const listeners = new Map();
  const bridgeWindow = runtime.window || {
    i18next: {store: {data: null}},
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      listeners.set(
        type,
        (listeners.get(type) || []).filter((item) => item !== listener)
      );
    },
    dispatchEvent(event) {
      (listeners.get(event.type) || []).forEach((listener) => listener(event));
    }
  };
  const bridgeDocument = runtime.document || {
    createElement() {
      return {textContent: '', remove() {}};
    },
    querySelectorAll() {
      return [];
    },
    documentElement: {
      appendChild(script) {
        Function('window', 'document', 'CustomEvent', script.textContent)(bridgeWindow, bridgeDocument, CustomEvent);
      }
    }
  };
  const pageBridgeService = {
    installed: new Set(),
    install({key, source}) {
      this.installed.add(key);
      Function('window', 'document', 'CustomEvent', source)(bridgeWindow, bridgeDocument, CustomEvent);
      return true;
    },
    getError() {
      return '';
    },
    request({requestEvent, responseEvent, idPrefix = 'test', payload = {}}) {
      const id = idPrefix + '-1';
      let result = null;
      const handleResponse = (event) => {
        const detail = JSON.parse(String(event.detail || '{}'));
        if (detail.id === id) result = detail;
      };
      bridgeWindow.addEventListener(responseEvent, handleResponse);
      bridgeWindow.dispatchEvent(new CustomEvent(requestEvent, {detail: JSON.stringify({id, ...payload})}));
      bridgeWindow.removeEventListener(responseEvent, handleResponse);
      return result;
    }
  };
  return vm.runInNewContext(
    `${readVmSource('src/common/data.js')}
        createDataHub({CONFIG, i18n, PageBridgeService, pageWindow: window, utils}, STORAGE_KEYS);`,
    {
      console,
      CustomEvent: class {
        constructor(type, options) {
          this.type = type;
          this.detail = options?.detail;
        }
      },
      localStorage: {
        getItem() {
          return null;
        },
        setItem() {},
        removeItem() {}
      },
      window: {dispatchEvent() {}},
      CONFIG: {PROFILE_CACHE_TTL: 1000, PROFILE_CACHE_LIMIT: 50},
      i18n: {languageKey: 'zh'},
      PageBridgeService: pageBridgeService,
      utils: {
        normalizeItemHrid(value) {
          const itemId = String(value || '')
            .replace(/^#/, '')
            .replace(/^\/items\//, '');
          return itemId ? '/items/' + itemId : '';
        },
        substrLastSlash(value) {
          return String(value || '')
            .split('/')
            .pop();
        }
      },
      ...runtime
    }
  );
}

function loadMstEdsFeature({raw = {}, itemMap = {}, reactData = {}, runtime = {}} = {}) {
  const context = {
    hostname: 'milkonomy.pages.dev',
    CONFIG: {characterId: '100003', isGameSite: true, isMilkonomySite: false},
    STORAGE_KEYS: {MILKONOMY_PRESET: 'MST_EDS_preset'},
    DataHub: {
      characterData: {raw},
      getClientDataMap(key) {
        return key === 'itemDetailMap' ? itemMap : {};
      }
    },
    GameUiAdapter: {
      query() {
        return {};
      }
    },
    utils: {
      substrLastSlash(value) {
        return String(value || '')
          .split('/')
          .pop();
      },
      getReactComponentProps() {
        return reactData;
      },
      getCollectionValues(collection) {
        if (Array.isArray(collection)) return collection;
        if (collection instanceof Map) return [
            ...collection.values()
          ];
        if (collection && typeof collection === 'object') return Object.values(collection);
        return [];
      },
      getTextBetween() {
        return '';
      }
    },
    GmApi: {
      getValue() {},
      setValue() {},
      addValueChangeListener() {}
    },
    Notifier: {},
    LanguageEvents: {subscribe() {}},
    TemplateRenderer: {},
    CombatSimulatorConverter: {},
    document: {},
    window: {dispatchEvent() {}},
    CustomEvent: class {},
    i18n: {
      syncPageLanguage() {},
      t(key) {
        return key;
      }
    },
    localStorage: {
      getItem() {
        return null;
      },
      setItem() {}
    },
    setTimeout() {},
    ...runtime
  };
  const Feature = vm.runInNewContext(
    `${readVmSource(
      'src/modules/combat-sim-import/export-builder.js',
      'src/modules/eds-milkonomy/converter.js',
      'src/modules/eds-milkonomy/index.js'
    )}
        CombatSimulatorConverter.configure({utils});
        EdsMilkonomyFeature.configure({
            CONFIG,
            DataHub,
            GameUiAdapter,
            LanguageEvents,
            STORAGE_KEYS,
            GmApi,
            hostname,
            Notifier,
            i18n,
            utils
        }, CombatSimulatorConverter);
        EdsMilkonomyFeature;`,
    context
  );
  return new Feature();
}

function loadI18n({isMilkonomySite = false, values = {}, documentLang = ''} = {}) {
  return vm.runInNewContext(
    `${readVmSource('src/common/i18n.js')}
        const i18n = createI18nService({CONFIG, messageGroups: I18N_MESSAGE_GROUPS});
        i18n.buildMessageIndex();
        i18n.loadLangPref();
        i18n;`,
    {
      CONFIG: {isMilkonomySite},
      I18N_MESSAGE_GROUPS: loadI18nMessageGroups(),
      localStorage: {
        getItem(key) {
          return values[key] ?? null;
        }
      },
      document: {documentElement: {lang: documentLang}}
    }
  );
}

function createMemoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    }
  };
}

function loadOriginalEdsConverter() {
  const start = originalEdsSource.indexOf('    class MilkonomyPresetConverter {');
  const end = originalEdsSource.indexOf('\n    // ==================== 初始化', start);
  assert.ok(start >= 0 && end > start, '无法提取原 EDS 转换器');
  const classSource = originalEdsSource.slice(start, end);
  return vm.runInNewContext(`${classSource}\nMilkonomyPresetConverter;`, {
    CONFIG: {characterId: '100003', hostname: 'milkonomy.pages.dev'},
    utils: {
      substrLastSlash(value) {
        return String(value || '')
          .split('/')
          .pop();
      },
      getItemTypeSuffix(type) {
        const suffix = String(type || '')
          .split('/')
          .pop();
        if (suffix.endsWith('_tool')) return 'tool';
        if (suffix.endsWith('_charm')) return 'charm';
        return suffix;
      }
    },
    GM_setValue() {}
  });
}

function loadMstCombatConverter() {
  return vm.runInNewContext(
    `${readVmSource('src/modules/combat-sim-import/export-builder.js', 'src/modules/eds-milkonomy/converter.js')}
        CombatSimulatorConverter.configure({utils});
        CombatSimulatorConverter;`,
    {
      utils: {
        getItemByHash(hash) {
          const parts = String(hash || '').split('::');
          if (parts.length !== 4) return null;
          return {itemHrid: parts[2], enhancementLevel: Number(parts[3]) || 0};
        }
      }
    }
  );
}

function loadOriginalEdsCombatConverter() {
  const start = originalEdsSource.indexOf('    class CombatSimulatorConverter {');
  const end = originalEdsSource.indexOf('\n    // ==================== Milkonomy', start);
  assert.ok(start >= 0 && end > start, '无法提取原 EDS 战斗配装转换器');
  const classSource = originalEdsSource.slice(start, end);
  return vm.runInNewContext(`${classSource}\nCombatSimulatorConverter;`, {
    utils: {
      getItemByHash(hash) {
        const parts = String(hash || '').split('::');
        if (parts.length !== 4) return null;
        return {itemHrid: parts[2], enhancementLevel: Number(parts[3]) || 0};
      }
    }
  });
}

test('房屋材料按升级区间逐级累加且不混入区间外材料', () => {
  const HouseCalculator = loadHouseCalculator();
  const calculator = new HouseCalculator(
    {
      i18n: {
        t(key) {
          return key;
        }
      }
    },
    {
      '/house_rooms/test': {
        upgradeCostsMap: {
          2: [
            {itemHrid: '/items/log', count: 10}
          ],
          3: [
            {itemHrid: '/items/log', count: 20}, {itemHrid: '/items/stone', count: 5}
          ],
          4: [
            {itemHrid: '/items/coin', count: 100}
          ]
        }
      }
    }
  );

  assert.deepEqual(
    {...calculator.calculateUpgradeMaterials('/house_rooms/test', 1, 3)},
    {'/items/log': 30, '/items/stone': 5}
  );
  assert.throws(() => calculator.calculateUpgradeMaterials('/house_rooms/test', 3, 3), /invalidLevel/);
  assert.throws(() => calculator.calculateUpgradeMaterials('/house_rooms/missing', 1, 2), /houseNotFound/);
});

test('房屋起始等级可选 0（未建造），目标等级下限随起始等级为 1 级', () => {
  const utils = loadUtils();
  const HouseCalculatorUI = vm.runInNewContext(
    `${readVmSource('src/common/constants.js', 'src/modules/house-calculator/index.js')}
        HouseCalculatorUI.configure({
            CONFIG: {
              MIN_FROM_LEVEL: HOUSE_MIN_FROM_LEVEL,
              MAX_FROM_LEVEL: HOUSE_MAX_FROM_LEVEL,
              MAX_TO_LEVEL: HOUSE_MAX_TO_LEVEL
            },
            DataHub: {},
            CharacterDataService: {},
            MarketMateBridge: {isReady: () => false},
            TemplateRenderer: {
              html(strings, ...values) {
                return strings.reduce((result, string, index) => result + string + (values[index] ?? ''), '');
              }
            },
            i18n: {t: (key) => key},
            utils
        }, {});
        HouseCalculatorUI;`,
    {utils}
  );
  const houseDetails = {
    '/house_rooms/test': {
      hrid: '/house_rooms/test',
      name: 'Test Room',
      sortIndex: 1,
      // 官方升级配置从 1 级（建造）开始，没有 0 级成本。
      upgradeCostsMap: {
        1: [
          {itemHrid: '/items/log', count: 5}
        ],
        2: [
          {itemHrid: '/items/log', count: 10}
        ]
      }
    }
  };

  // 房间未建造（没有读到等级）时起始等级取 0，目标等级从 1 级起。
  const unbuilt = new HouseCalculatorUI(houseDetails, {}, {});
  assert.equal(Object.keys(unbuilt.currentRoomLevels).length, 0, '未读到房间等级时不应有当前等级');
  const unbuiltRooms = unbuilt.renderRooms();
  assert.match(unbuiltRooms, /data-type="from">[\s\S]*<option value="0" selected>0<\/option>/);
  assert.match(unbuiltRooms, /<option value="7">7<\/option>/);
  const unbuiltTo = unbuiltRooms.match(/data-type="to">([\s\S]*?)<\/select>/)[1];
  assert.match(unbuiltTo, /<option value="1" selected>1<\/option>/);
  assert.doesNotMatch(unbuiltTo, /value="0"/);

  // 已建造房间（记录等级）起始等级仍可回退到 0，目标等级从当前等级 +1 起。
  const built = new HouseCalculatorUI(houseDetails, {}, {});
  built.currentRoomLevels = {'/house_rooms/test': 5};
  const builtRooms = built.renderRooms();
  assert.match(builtRooms, /data-type="from">[\s\S]*<option value="0">0<\/option>/);
  assert.match(builtRooms, /<option value="5" selected>5<\/option>/);
  assert.match(builtRooms.match(/data-type="to">([\s\S]*?)<\/select>/)[1], /<option value="6" selected>6<\/option>/);

  // 顶部批量起始等级从 0 起、批量目标等级从 1 级起。
  const toolbar = unbuilt.render();
  const batchFrom = toolbar.match(/id="mst-hccp-batch-from-level"[^>]*>([\s\S]*?)<\/select>/)[1];
  assert.match(batchFrom, /<option value="0" selected>0<\/option>/);
  assert.match(batchFrom, /<option value="7">7<\/option>/);
  const batchTo = toolbar.match(/id="mst-hccp-batch-to-level"[^>]*>([\s\S]*?)<\/select>/)[1];
  assert.match(batchTo, /<option value="1">1<\/option>/);

  // 从 0 级起算时按官方配置累加 1 级（建造）成本。
  const HouseCalculator = loadHouseCalculator();
  const calculator = new HouseCalculator({i18n: {t: (key) => key}}, houseDetails);
  assert.deepEqual({...calculator.calculateUpgradeMaterials('/house_rooms/test', 0, 2)}, {'/items/log': 15});
});

test('房屋物品显示格式切换以当前勾选状态为准', () => {
  const classSource = readSourceFile('src', 'modules', 'house-calculator', 'index.js');
  const HouseCalculatorUI = vm.runInNewContext(
    `${readVmSource('src/modules/house-calculator/index.js')}
        HouseCalculatorUI.configure({
            CONFIG: {},
            DataHub: {},
            CharacterDataService: {},
            MarketMateBridge: {},
            TemplateRenderer: {},
            i18n: {},
            utils: {}
        }, {});
        HouseCalculatorUI;`
  );
  const ui = new HouseCalculatorUI({}, {}, {});
  const container = {};
  let cleared = false;
  let calculatedWith = null;

  ui.lastResult = {materials: {'/items/coin': 1}, roomDetails: [
      {hrid: '/house_rooms/test'}
    ]};
  ui.clearPendingCalculate = () => {
    cleared = true;
  };
  ui.calculateSelectedRooms = (value) => {
    calculatedWith = value;
  };
  ui.refreshResultDisplay(container);

  assert.equal(cleared, true);
  assert.equal(calculatedWith, container);
  assert.match(classSource, /create\(\)\s*\{[\s\S]*?this\.clearPendingCalculate\(\);\s*this\.lastResult = null;/);
});

test('剪贴板解析兼容前后数量、强化等级、每小时和补充天数', () => {
  const feature = loadClipboardParser();
  const result = feature.parseClipboardCartText(
    [
      '补充2.5天', '3/h Magic Log+12', '魔法原木+8 2', '+4 咖啡'
    ].join('\n')
  );

  assert.equal(result.replenish.open, true);
  assert.equal(result.replenish.hour, 60);
  const parsedItems = result.items.map((item) => ({
    name: item.name,
    enhancementLevel: item.enhancementLevel,
    count: item.count,
    quantity: item.quantity,
    isHour: item.isHour,
    isLimit: item.isLimit
  }));
  assert.deepEqual(JSON.parse(JSON.stringify(parsedItems)), [
    {
      name: 'Magic Log',
      enhancementLevel: 12,
      count: 3,
      quantity: 180,
      isHour: true,
      isLimit: false
    }, {name: '魔法原木', enhancementLevel: 8, count: 2, quantity: 120, isHour: true, isLimit: false}, {
      name: '咖啡',
      enhancementLevel: 0,
      count: 4,
      quantity: 240,
      isHour: true,
      isLimit: false
    }
  ]);
});

test('剪贴板解析分别识别数量前置、数量后置、限量和每小时格式', () => {
  const feature = loadClipboardParser();
  const result = feature.parseClipboardCartText(
    [
      '5 Magic Log', 'Magic Log 6', '+7 Magic Log', 'Magic Log +8', '9/H Magic Log+12',
      'Magic Log+10 2/h'
    ].join('\n')
  );

  assert.deepEqual(JSON.parse(JSON.stringify(result.items)), [
    {
      match: '5 Magic Log',
      name: 'Magic Log',
      enhancementLevel: 0,
      count: 5,
      isLimit: false,
      isHour: false,
      quantity: 5
    }, {
      match: 'Magic Log 6',
      name: 'Magic Log',
      enhancementLevel: 0,
      count: 6,
      isLimit: false,
      isHour: false,
      quantity: 6
    }, {
      match: '+7 Magic Log',
      name: 'Magic Log',
      enhancementLevel: 0,
      count: 7,
      isLimit: true,
      isHour: false,
      quantity: 7
    }, {
      match: 'Magic Log +8',
      name: 'Magic Log',
      enhancementLevel: 0,
      count: 8,
      isLimit: true,
      isHour: false,
      quantity: 8
    }, {
      match: '9/H Magic Log+12',
      name: 'Magic Log',
      enhancementLevel: 12,
      count: 9,
      isLimit: false,
      isHour: true,
      quantity: 216
    },
    {
      match: 'Magic Log+10 2/h',
      name: 'Magic Log',
      enhancementLevel: 10,
      count: 2,
      isLimit: false,
      isHour: true,
      quantity: 48
    }
  ]);
});

test('剪贴板解析支持物品名与数量分行', () => {
  const feature = loadClipboardParser();
  const result = feature.parseClipboardCartText('5\r\n\r\nMagic Log+12\r\nCoffee\r\n+6\r\n7/H\r\nCedar Log');

  assert.deepEqual(JSON.parse(JSON.stringify(result.items)), [
    {
      match: '5\r\n\r\nMagic Log+12',
      name: 'Magic Log',
      enhancementLevel: 12,
      count: 5,
      isLimit: false,
      isHour: false,
      quantity: 5
    }, {
      match: 'Coffee\r\n+6',
      name: 'Coffee',
      enhancementLevel: 0,
      count: 6,
      isLimit: true,
      isHour: false,
      quantity: 6
    }, {
      match: '7/H\r\nCedar Log',
      name: 'Cedar Log',
      enhancementLevel: 0,
      count: 7,
      isLimit: false,
      isHour: true,
      quantity: 168
    }
  ]);

  const replenish = feature.parseClipboardCartText('补充2天\n5/H\nMagic Log+12');
  assert.deepEqual(JSON.parse(JSON.stringify(replenish.replenish)), {
    open: true,
    hour: 48,
    match: '补充2天'
  });
  assert.equal(replenish.items[0].name, 'Magic Log');
  assert.equal(replenish.items[0].enhancementLevel, 12);
  assert.equal(replenish.items[0].quantity, 240);
});

test('剪贴板文本导入保留强化等级并扣减对应等级库存', async () => {
  const addedItems = [];
  const toasts = [];
  const feature = new (vm.runInNewContext(
    `${readVmSource('src/common/ui.js')}
        ClipboardCartImportFeature;`,
    {}
  ))(
    {
      CONFIG: {},
      DataHub: {
        initClientDataFromCache() {},
        refreshI18nIndexes() {},
        getItemDetail() {
          return null;
        },
        ensureItemHrid(value) {
          return value.toLowerCase() === 'magic log' ? '/items/magic_log' : null;
        },
        resolveItemName() {
          return 'Magic Log';
        }
      },
      CharacterDataService: {
        getInventoryCount(itemHrid, level) {
          assert.equal(itemHrid, '/items/magic_log');
          assert.equal(level, 12);
          return 3;
        }
      },
      MarketMateBridge: {
        isReady() {
          return true;
        },
        addToCart(items) {
          addedItems.push(...items);
          return {ok: true, added: items.length, skipped: 0};
        }
      },
      i18n: {
        locale: 'zh-CN',
        t(key, ...args) {
          return [
            key, ...args
          ].join(':');
        }
      },
      utils: {
        async readClipboard() {
          return '+5\nMagic Log+12';
        },
        normalizeItemHrid(value) {
          return value;
        }
      }
    },
    {
      toast(message, type) {
        toasts.push({message, type});
      }
    }
  );

  await feature.importFromClipboard();
  assert.deepEqual(JSON.parse(JSON.stringify(addedItems)), [
    {
      itemId: '/items/magic_log',
      name: 'Magic Log',
      iconRef: '/items/magic_log',
      enhancementLevel: 12,
      quantity: 2,
      source: 'mst_clipboard'
    }
  ]);
  assert.equal(toasts.at(-1).type, 'success');
});

test('公共集合转换统一兼容数组、Map、普通对象和空值', () => {
  const utils = loadUtils();
  const array = [
    {id: 1}
  ];
  assert.equal(utils.getCollectionValues(array), array);
  assert.deepEqual(
    Array.from(
      utils.getCollectionValues(
        new Map([
          [
            'a', 1
          ], [
            'b', 2
          ]
        ])
      )
    ),
    [
      1, 2
    ]
  );
  assert.deepEqual(
    Array.from(utils.getCollectionValues({a: 1, b: 2})),
    [
      1, 2
    ]
  );
  assert.deepEqual(Array.from(utils.getCollectionValues(null)), []);
});

test('基础数据优先通过游戏官方 localStorageUtil 读取并保留缓存降级路径', () => {
  const officialData = {itemDetailMap: {official: true}};
  let rawReadCount = 0;
  const officialMethods = loadClientDataCacheMethods({
    pageWindow: {
      localStorageUtil: {
        getInitClientData() {
          return officialData;
        }
      }
    },
    localStorage: {
      getItem() {
        rawReadCount += 1;
        return null;
      }
    }
  });

  assert.equal(officialMethods.readClientDataFromCache(), officialData);
  assert.equal(officialMethods.clientDataCacheSource, 'localStorageUtil');
  assert.equal(rawReadCount, 0);

  const fallbackData = {actionDetailMap: {fallback: true}};
  const fallbackMethods = loadClientDataCacheMethods({
    localStorage: {
      getItem(key) {
        return key === 'initClientData' ? JSON.stringify(fallbackData) : null;
      }
    }
  });
  assert.deepEqual(JSON.parse(JSON.stringify(fallbackMethods.readClientDataFromCache())), fallbackData);
  assert.equal(fallbackMethods.clientDataCacheSource, 'localStorage(plain-json)');
});

test('profile_shared 归一化后按 characterID 存储并保留接收时间', () => {
  const now = {value: 1_800_000_000_000};
  const store = loadProfileStore(now);
  const saved = store.addProfileShared({
    characterName: 'Tester',
    profile: {sharableCharacter: {id: 100002, name: 'Tester'}, characterSkills: []}
  });

  assert.equal(saved.characterID, 100002);
  assert.equal(saved.timestamp, now.value);
  assert.equal(store.characterData.profiles['100002'].characterName, 'Tester');
  assert.match(store.localStorage.getItem('MST_CC_profiles'), /"100002"/);
});

test('profile_shared 缓存会淘汰过期资料并限制数量', () => {
  const now = {value: 10_000};
  const store = loadProfileStore(now);
  store.characterData.profiles = {
    expired: {characterID: 'expired', timestamp: 8_999},
    old: {characterID: 'old', timestamp: 9_100},
    middle: {characterID: 'middle', timestamp: 9_500},
    newest: {characterID: 'newest', timestamp: 9_900}
  };

  store.pruneProfiles();
  assert.deepEqual(Object.keys(store.characterData.profiles), [
    'newest', 'middle'
  ]);
  assert.equal(store.getProfile('expired'), null);

  now.value = 11_000;
  assert.equal(store.getProfile('middle'), null);
});

test('profile_shared 持久化时裁剪为最小字段集', () => {
  const now = {value: 1_800_000_000_000};
  const store = loadProfileStore(now);
  // 客户端字典就位后才能分辨战斗/生活技能：经验只保留战斗技能。
  store.clientData.raw = {
    skillDetailMap: {
      '/skills/attack': {hrid: '/skills/attack', isCombat: true},
      '/skills/milking': {hrid: '/skills/milking', isCombat: false},
      '/skills/total_level': {hrid: '/skills/total_level', isCombat: false}
    }
  };
  store.addProfileShared({
    characterName: 'Tester',
    profile: {
      combatLevel: 88,
      hideWearableItems: false,
      sharableCharacter: {
        id: 100002,
        name: 'Tester',
        specialChatIconHrid: '/chat_icons/special',
        chatIconHrid: '/chat_icons/normal',
        nameColorHrid: '/name_colors/rainbow',
        gameMode: 'standard',
        avatarHrid: '/avatars/lucky_koi',
        isDeleted: false
      },
      wearableItemMap: {
        w1: {
          itemLocationHrid: '/item_locations/head',
          itemHrid: '/items/cowboy_hat',
          enhancementLevel: 5,
          count: 1,
          characterID: 100002,
          name: 'Cowboy Hat',
          description: 'long description',
          craftRequirements: []
        },
        w2: {
          itemLocationHrid: '/item_locations/main_hand',
          itemHrid: '/items/wooden_sword',
          enhancementLevel: 0,
          count: 1,
          extraJunk: 'junk'
        }
      },
      characterSkills: [
        {
          skillHrid: '/skills/attack',
          level: 77,
          experience: 12345,
          characterID: 100002
        }, {skillHrid: '/skills/milking', level: 100, experience: 999999, characterID: 100002}, {
          skillHrid: '/skills/total_level',
          level: 1890,
          experience: 888888,
          characterID: 100002
        }
      ],
      equippedAbilities: [
        {abilityHrid: '/abilities/slash', level: 3, slotNumber: 1, characterID: 100002, junk: true}
      ],
      characterHouseRoomMap: {
        '/house_rooms/dining_room': {
          houseRoomHrid: '/house_rooms/dining_room',
          level: 4,
          characterID: 100002,
          junk: true
        }
      },
      guildBuffLevelMap: {
        '/guild_buffs/force_combat': {
          characterID: 100002,
          guildBuffHrid: '/guild_buffs/force_combat',
          level: 3,
          createdAt: '2026-08-07T13:08:29Z',
          updatedAt: '2026-08-07T13:08:29Z'
        },
        '/guild_buffs/scholar_combat': {
          guildBuffHrid: '/guild_buffs/scholar_combat',
          level: 1,
          junk: true
        },
        // profile_shared 实际下发数字形态（官方名片神龛页签按数字渲染），不得丢弃。
        '/guild_buffs/tempo_combat': 2,
        '/guild_buffs/rarity_combat': 0
      },
      characterAchievements: [
        {achievementHrid: '/achievements/first_blood'}
      ]
    }
  });
  const compact = JSON.parse(store.localStorage.getItem('MST_CC_profiles'))['100002'].profile;
  assert.deepEqual(compact.wearableItemMap.w1, {
    itemLocationHrid: '/item_locations/head',
    itemHrid: '/items/cowboy_hat',
    enhancementLevel: 5,
    count: 1
  });
  assert.deepEqual(compact.wearableItemMap.w2, {
    itemLocationHrid: '/item_locations/main_hand',
    itemHrid: '/items/wooden_sword',
    enhancementLevel: 0,
    count: 1
  });
  // 技能经验只留战斗技能（计算器只在战斗专业上用得到）；生活技能与总等级只留等级。
  assert.deepEqual(compact.characterSkills, [
    {
      skillHrid: '/skills/attack',
      level: 77,
      experience: 12345
    }, {skillHrid: '/skills/milking', level: 100}, {skillHrid: '/skills/total_level', level: 1890}
  ]);
  assert.deepEqual(compact.equippedAbilities, [
    {abilityHrid: '/abilities/slash', level: 3, slotNumber: 1}
  ]);
  assert.deepEqual(compact.characterHouseRoomMap, {'/house_rooms/dining_room': 4});
  // 公会增益等级两种官方形态都保留：对象去掉无关字段，数字按原样保留（0 视为无增益丢弃）。
  assert.deepEqual(compact.guildBuffLevelMap, {
    '/guild_buffs/force_combat': {guildBuffHrid: '/guild_buffs/force_combat', level: 3},
    '/guild_buffs/scholar_combat': {guildBuffHrid: '/guild_buffs/scholar_combat', level: 1},
    '/guild_buffs/tempo_combat': 2
  });
  assert.deepEqual(compact.sharableCharacter, {
    name: 'Tester',
    specialChatIconHrid: '/chat_icons/special',
    chatIconHrid: '/chat_icons/normal',
    nameColorHrid: '/name_colors/rainbow',
    gameMode: 'standard'
  });
  assert.equal(compact.combatLevel, 88);
  // 成就压缩成 hrid → isCompleted 映射，供战斗模拟导出复用；isCompleted 缺失按 false 处理。
  assert.deepEqual(compact.characterAchievements, {'/achievements/first_blood': false});
  assert.deepEqual(compact.abilityCombatTriggersMap, {});
  assert.deepEqual(compact.consumableCombatTriggersMap, {});
  assert.equal(compact.sharableCharacter.avatarHrid, undefined);
});

test('名片缓存超过容量上限时按最旧资料淘汰', () => {
  const now = {value: 10_000};
  const store = loadProfileStore(now);
  // 上限需覆盖单条压缩资料（含成就/触发器空映射）的最坏体积。
  store.ctx.CONFIG.PROFILE_CACHE_MAX_BYTES = 800;
  const bigProfile = (char) => ({wearableItemMap: {a: {itemHrid: char.repeat(200)}}});
  store.characterData.profiles = {
    oldest: {characterID: 'oldest', timestamp: 1_000, profile: bigProfile('o')},
    middle: {characterID: 'middle', timestamp: 5_000, profile: bigProfile('m')},
    newest: {characterID: 'newest', timestamp: 9_000, profile: bigProfile('n')}
  };

  store.persistProfiles();
  const maxBytes = store.ctx.CONFIG.PROFILE_CACHE_MAX_BYTES;
  assert.ok(store.localStorage.getItem('MST_CC_profiles').length <= maxBytes);
  const stored = JSON.parse(store.localStorage.getItem('MST_CC_profiles'));
  assert.equal(stored.oldest, undefined);
  assert.equal(stored.middle, undefined);
  assert.ok(stored.newest);
});

test('localStorage 写入失败时逐条淘汰后重试', () => {
  const now = {value: 10_000};
  const store = loadProfileStore(now);
  let failCount = 1;
  const originalSetItem = store.localStorage.setItem.bind(store.localStorage);
  store.localStorage.setItem = (key, value) => {
    if (failCount-- > 0) throw new Error('QuotaExceededError');
    originalSetItem(key, value);
  };
  store.characterData.profiles = {
    oldest: {characterID: 'oldest', timestamp: 1_000, profile: {wearableItemMap: {}}},
    newest: {characterID: 'newest', timestamp: 9_000, profile: {wearableItemMap: {}}}
  };

  store.persistProfiles();
  assert.equal(store.characterData.profiles.oldest, undefined);
  assert.ok(store.characterData.profiles.newest);
  const stored = JSON.parse(store.localStorage.getItem('MST_CC_profiles'));
  assert.equal(stored.oldest, undefined);
  assert.ok(stored.newest);
});

test('读取旧版未裁剪缓存后自动重写为紧凑格式', () => {
  const now = {value: 10_000};
  const store = loadProfileStore(now);
  store.localStorage.setItem(
    'MST_CC_profiles',
    JSON.stringify({
      1: {
        type: 'profile_shared',
        characterID: '1',
        characterName: 'A',
        timestamp: 5_000,
        profile: {
          wearableItemMap: {
            a: {itemHrid: '/items/x', characterID: 1, junk: 'big'}
          },
          characterAchievements: [
            {}
          ]
        }
      }
    })
  );

  store.loadStoredProfiles();
  const stored = JSON.parse(store.localStorage.getItem('MST_CC_profiles'));
  assert.deepEqual(stored['1'].profile.wearableItemMap.a, {itemHrid: '/items/x'});
  // 成就裁剪为 hrid → isCompleted 映射，无效条目丢弃。
  assert.deepEqual(stored['1'].profile.characterAchievements, {});
});

test('技能经验只保留战斗技能，生活技能的经验在读取重写时被裁掉', () => {
  const now = {value: 10_000};
  const store = loadProfileStore(now);
  store.clientData.raw = {
    skillDetailMap: {
      '/skills/attack': {hrid: '/skills/attack', isCombat: true},
      '/skills/milking': {hrid: '/skills/milking', isCombat: false}
    }
  };
  store.localStorage.setItem(
    'MST_CC_profiles',
    JSON.stringify({
      1: {
        type: 'profile_shared',
        characterID: '1',
        characterName: 'A',
        timestamp: 5_000,
        profile: {
          characterSkills: [
            {
              skillHrid: '/skills/attack',
              level: 133,
              experience: 12345
            }, {skillHrid: '/skills/milking', level: 100, experience: 999999}
          ]
        }
      }
    })
  );

  store.loadStoredProfiles();
  const stored = JSON.parse(store.localStorage.getItem('MST_CC_profiles'));
  assert.deepEqual(stored['1'].profile.characterSkills, [
    {skillHrid: '/skills/attack', level: 133, experience: 12345}, {skillHrid: '/skills/milking', level: 100}
  ]);
});

test('客户端字典未就绪时技能经验整份保留（不丢计算器要用的数据）', () => {
  const now = {value: 10_000};
  const store = loadProfileStore(now);
  // 加载期字典还没就位：判定不了战斗/生活，一律保留。
  assert.equal(store.keepsSkillExperience('/skills/milking'), true);
  assert.equal(store.keepsSkillExperience('/skills/attack'), true);

  store.clientData.raw = {
    skillDetailMap: {
      '/skills/attack': {isCombat: true},
      '/skills/milking': {isCombat: false},
      '/skills/total_level': {isCombat: false}
    }
  };
  assert.equal(store.keepsSkillExperience('/skills/attack'), true);
  assert.equal(store.keepsSkillExperience('/skills/milking'), false);
  assert.equal(store.keepsSkillExperience('/skills/total_level'), false);
  // 字典里没有的技能（版本不匹配等）按非战斗处理：计算器本来也用不到。
  assert.equal(store.keepsSkillExperience('/skills/unknown'), false);
});

test('DataHub 初始化先加载客户端字典再读取名片缓存（裁剪要按 isCombat 判定）', () => {
  const source = readSourceFile('src', 'common', 'data.js');
  assert.match(source, /initClientDataFromCache\(\);\s*\n\s*this\.loadStoredProfiles\(\);/);
  assert.doesNotMatch(source, /loadStoredProfiles\(\);\s*\n\s*this\.initClientDataFromCache\(\);/);
  assert.match(source, /keepsSkillExperience\(skillHrid\)/);
  assert.match(source, /skillDetailMap\[skillHrid\]\?\.isCombat/);
});

test('名片技能数据统一兼容直接等级、官方技能数组和旧 power 字段', () => {
  const adapter = loadCardDataAdapter();
  assert.equal(adapter.getSkillLevel({magicLevel: 88}, 'magic'), 88);
  assert.equal(
    adapter.getSkillLevel(
      {characterSkills: [
          {skillHrid: '/skills/ranged', level: 77}
        ]},
      '/skills/ranged'
    ),
    77
  );
  assert.equal(
    adapter.getSkillLevel(
      {characterSkills: [
          {skillHrid: '/skills/power', level: 66}
        ]},
      'melee',
      {allowLegacyPower: true}
    ),
    66
  );
  assert.equal(adapter.getSkillLevel({}, '/skills/cooking', {missingValue: null}), null);
});

test('其他角色名片不再调用第三方导出按钮或读取剪贴板', () => {
  const cardSource = readSourceFile('src', 'modules', 'character-card', 'index.js');
  assert.doesNotMatch(cardSource, /autoClickExportButton|readClipboardData|导出人物到剪贴板/);
  assert.match(cardSource, /DataHub\.findProfileByName\(visibleProfileName\)/);
});

test('语言服务统一通知内部订阅者并保留兼容事件', () => {
  const {service, events} = loadLanguageEvents();
  const received = [];
  const unsubscribe = service.subscribe((detail) => received.push(detail.lang));
  service.emit('zh');
  unsubscribe();
  service.emit('en');

  assert.deepEqual(received, [
    'zh'
  ]);
  assert.equal(events.length, 2);
  assert.equal(events[0].type, 'hccp-lang-changed');
  assert.equal(events[0].detail.lang, 'zh');
});

test('国际化文案与语言状态只通过统一服务管理', () => {
  assert.doesNotMatch(source, /\bisZH\b/);
  assert.match(source, /import \{\s*I18N_MESSAGE_GROUPS\s*\} from ['"]\.\.\/common\/messages\.js['"];/);
  assert.match(i18nMessagesSource, /export const I18N_MESSAGE_GROUPS = \{/);

  const businessSource = source.replace(readSourceFile('src', 'common', 'i18n.js'), '');
  assert.doesNotMatch(businessSource, /i18n\.currentLang/);
  assert.doesNotMatch(businessSource, /localStorage\.getItem\(['"](?:i18nextLng|lang-storage-key)['"]\)/);

  const i18n = loadI18n();
  assert.equal(i18n.messageIndex.askPriceAndTotal.zh, '左一 / 总价');
  assert.equal(i18n.messageIndex.bidPriceAndTotal.zh, '右一 / 总价');
  assert.equal(i18n.messageIndex.askPriceAndTotal.en, 'Best Ask Price / Total');
  assert.equal(i18n.messageIndex.bidPriceAndTotal.en, 'Best Bid Price / Total');
  for (const [
    moduleName, messages
  ] of Object.entries(i18n.messageGroups)) {
    for (const [
      key, message
    ] of Object.entries(messages)) {
      assert.equal(typeof message.zh, 'string', `${moduleName}.${key} 缺少中文文案`);
      assert.equal(typeof message.en, 'string', `${moduleName}.${key} 缺少英文文案`);
      assert.ok(message.zh.trim(), `${moduleName}.${key} 中文文案为空`);
      assert.ok(message.en.trim(), `${moduleName}.${key} 英文文案为空`);
    }
  }

  const literalKeys = [
    ...source.matchAll(/\bi18n\.t\(\s*['"]([^'"]+)['"]/g)
  ].map((match) => match[1]);
  const missingKeys = [
    ...new Set(literalKeys.filter((key) => !i18n.messageIndex[key]))
  ];
  assert.deepEqual(missingKeys, [], `i18n.t 引用了未定义文案：${missingKeys.join(', ')}`);

  assert.equal(i18n.setLanguage('zh-CN'), true);
  assert.equal(i18n.languageKey, 'zh');
  assert.equal(i18n.locale, 'zh-CN');
  assert.equal(i18n.t('characterCard'), '角色名片');
  assert.equal(i18n.setLanguage('en-US'), true);
  assert.equal(i18n.languageKey, 'en');
  assert.equal(i18n.locale, 'en-US');
  assert.equal(i18n.t('characterCard'), 'Character Card');

  assert.doesNotMatch(
    source,
    /new Error\(['"](?:战斗模拟超时|战斗模拟失败|Invalid character card data|initClientData is not ready|Failed to encode character card|html-to-image is not available)['"]\)/
  );
});

test('中文术语保留官方 House Room 译名和已确认的市场方向简称', () => {
  const i18n = loadI18n();
  const {messageIndex} = i18n;

  assert.equal(messageIndex.title.zh, '房屋升级材料计算器');
  assert.match(messageIndex.houseCalculatorHelp.zh, /勾选需要升级的房屋/);
  assert.match(messageIndex.houseCalculatorHelp.zh, /每个房屋按官方升级配置/);
  assert.match(messageIndex.houseCalculatorHelp.zh, /房屋数据、库存和市场价格/);
  assert.doesNotMatch(
    messageIndex.houseCalculatorHelp.zh,
    /勾选需要升级的房间|每个房间按官方升级配置|房间数据、库存和市场价格/
  );
  assert.equal(messageIndex.csvUpgradeHouses.zh, '升级房屋信息');
  assert.equal(messageIndex.selectHouseFirst.zh, '请至少选择一个房屋');
  assert.equal(messageIndex.roomIcon.zh, '房屋图标');
  assert.equal(messageIndex.upgradedHouses.zh, '[升级房屋]');
  assert.equal(messageIndex.initFailed.zh, '加载房屋数据失败，请检查控制台');
  assert.equal(messageIndex.houseNotFound.zh, '找不到房屋 {0} 的信息');
  assert.equal(messageIndex.upgradeNotFound.zh, '找不到房屋 {0} 等级 {1} 的升级信息');
  assert.equal(messageIndex.equipmentComparison.zh, '装备提升计算器');
  assert.equal(messageIndex.equipmentComparisonTitle.zh, '装备提升计算器');
  assert.match(messageIndex.equipmentComparisonHelp.zh, /战斗等级和房屋等级使用当前角色数据/);
  assert.match(messageIndex.equipmentComparisonHelp.zh, /不计入角色成就增益/);
  assert.match(messageIndex.equipmentComparisonHelp.zh, /对比列表不展示护符、Trinket 和生活工具/);
  assert.match(messageIndex.equipmentComparisonHelp.zh, /腰带可参与价格与属性对比.*不模拟符石/);
  assert.match(messageIndex.equipmentComparisonHelp.en, /Belts can be selected.*talismans are not simulated/);
  assert.doesNotMatch(messageIndex.equipmentComparisonHelp.zh, /战斗等级、房间等级/);
  assert.doesNotMatch(messageIndex.equipmentComparisonHelp.zh, /对比列表不展示饰品和生活工具/);

  assert.equal(messageIndex.askPriceAndTotal.zh, '左一 / 总价');
  assert.equal(messageIndex.bidPriceAndTotal.zh, '右一 / 总价');
  assert.equal(messageIndex.askPriceAndTotal.en, 'Best Ask Price / Total');
  assert.equal(messageIndex.bidPriceAndTotal.en, 'Best Bid Price / Total');
  assert.equal(messageIndex.leftBuy.zh, '左买');
  assert.equal(messageIndex.rightBuy.zh, '右买');
  assert.equal(messageIndex.leftSell.zh, '左卖');
  assert.equal(messageIndex.rightSell.zh, '右卖');
  assert.equal(messageIndex.leftBuy.en, 'Ask Buy');
  assert.equal(messageIndex.rightBuy.en, 'Bid Buy');
  assert.equal(messageIndex.leftSell.en, 'Ask Sell');
  assert.equal(messageIndex.rightSell.en, 'Bid Sell');
});

test('语言控制器不覆盖原生 localStorage.setItem', () => {
  const controllerSource = readSourceFile('src', 'app', 'app-controller.js');
  assert.doesNotMatch(controllerSource, /localStorage\.setItem\s*=/);
  assert.doesNotMatch(controllerSource, /localStorage\.getItem\(/);
  assert.doesNotMatch(controllerSource, /patchLocalStorageEvent|hccp-local-storage-changed/);
  assert.match(
    controllerSource,
    /localStorage\.setItem\('i18nextLng', nextLang\);\s*this\.applyGameSetting\(nextLang\);/
  );
  assert.match(controllerSource, /i18n\.readPageLanguage\(\)/);
});

test('利润网语言读取页面自己的语言缓存', () => {
  assert.equal(loadI18n({isMilkonomySite: true, values: {'lang-storage-key': 'zhCn'}}).currentLang, 'zh');
  assert.equal(loadI18n({isMilkonomySite: true, values: {'lang-storage-key': 'zhTw'}}).currentLang, 'zh');
  assert.equal(loadI18n({isMilkonomySite: true, values: {'lang-storage-key': 'en'}}).currentLang, 'en');
  assert.equal(loadI18n({isMilkonomySite: true, documentLang: 'zh-CN'}).currentLang, 'zh');
});

test('游戏站语言仍读取 i18nextLng，不受利润网缓存影响', () => {
  const i18n = loadI18n({values: {i18nextLng: 'en', 'lang-storage-key': 'zhCn'}, documentLang: 'zh-CN'});
  assert.equal(i18n.currentLang, 'en');
});

test('Firefox 下游戏名词可通过页面语言资源桥读取中文', () => {
  const listeners = new Map();
  const resources = {
    en: {translation: {itemNames: {'/items/cheese': 'Cheese'}}},
    zh: {
      translation: {
        itemNames: {'/items/cheese': '奶酪'},
        skillNames: {'/skills/milking': '挤奶'},
        houseRoomNames: {'/house_rooms/kitchen': '厨房'},
        combatStats: {magicAccuracy: '魔法精准度', natureAmplify: '自然系增幅'},
        damageTypeNames: {'/damage_types/nature': '自然系'},
        equipmentTypeNames: {'/equipment_types/main_hand': '主手'}
      }
    }
  };
  const fakeWindow = {
    i18next: {store: {data: resources}},
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      listeners.set(
        type,
        (listeners.get(type) || []).filter((item) => item !== listener)
      );
    },
    dispatchEvent(event) {
      (listeners.get(event.type) || []).forEach((listener) => listener(event));
    }
  };
  const fakeDocument = {
    createElement() {
      return {textContent: '', remove() {}};
    },
    querySelectorAll() {
      return [];
    },
    documentElement: {
      appendChild(script) {
        Function('window', 'document', 'CustomEvent', script.textContent)(fakeWindow, fakeDocument, CustomEvent);
      }
    }
  };
  const hub = loadDataHub({window: fakeWindow, document: fakeDocument});
  hub.initClientData({itemDetailMap: {'/items/cheese': {hrid: '/items/cheese', name: 'Cheese'}}}, 'test');

  assert.equal(hub.resolveItemName('/items/cheese'), '奶酪');
  assert.equal(hub.getLocalizedGameName('skillNames', '/skills/milking', 'zh'), '挤奶');
  assert.equal(hub.getLocalizedGameName('combatStats', 'magicAccuracy', 'zh'), '魔法精准度');
  assert.equal(hub.getLocalizedGameName('combatStats', 'natureAmplify', 'zh'), '自然系增幅');
  assert.equal(hub.getLocalizedGameName('damageTypeNames', '/damage_types/nature', 'zh'), '自然系');
  assert.equal(hub.getLocalizedGameName('equipmentTypeNames', '/equipment_types/main_hand', 'zh'), '主手');
});

test('游戏 store.data 中懒加载的语言包会并入名词索引', () => {
  const hub = loadDataHub();
  // 模拟英文启动会话：options/store 只有 en，zh 由 i18next 后端懒加载进 store.data。
  hub.clientData.gameI18n = {
    store: {
      data: {
        en: {translation: {itemNames: {'/items/cheese': 'Cheese'}}},
        zh: {translation: {itemNames: {'/items/cheese': '奶酪'}}}
      }
    }
  };
  hub.initClientData({itemDetailMap: {'/items/cheese': {hrid: '/items/cheese', name: 'Cheese'}}}, 'test');
  assert.equal(hub.resolveItemName('/items/cheese'), '奶酪');
  assert.equal(hub.getLocalizedGameName('itemNames', '/items/cheese', 'en'), 'Cheese');
});

test('英文启动会话切中文时通过游戏 i18next 实例补拉语言包', async () => {
  const events = [];
  const listeners = new Map();
  const hub = loadDataHub({
    window: {
      addEventListener(type, listener) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(listener);
      },
      removeEventListener(type, listener) {
        listeners.set(
          type,
          (listeners.get(type) || []).filter((item) => item !== listener)
        );
      },
      dispatchEvent(event) {
        events.push(event.type);
        (listeners.get(event.type) || []).forEach((listener) => listener(event));
      }
    }
  });
  hub.ctx.CONFIG.isGameSite = true;
  const loadedLangs = [];
  const resources = {en: {translation: {itemNames: {'/items/cheese': 'Cheese'}}}};
  const storeData = {en: {translation: {itemNames: {'/items/cheese': 'Cheese'}}}};
  hub.clientData.gameI18n = {
    options: {resources},
    store: {data: storeData},
    services: {
      backendConnector: {
        // 模拟 i18next 后端：webpack 动态 import 拉取 zh 包并写入 store.data。
        loadLanguages(lngs, callback) {
          loadedLangs.push(...lngs);
          storeData.zh = {translation: {itemNames: {'/items/cheese': '奶酪'}}};
          callback();
        }
      }
    }
  };
  hub.initClientData({itemDetailMap: {'/items/cheese': {hrid: '/items/cheese', name: 'Cheese'}}}, 'test');
  assert.equal(hub.resolveItemName('/items/cheese'), 'Cheese');

  assert.equal(await hub.ensureGameLanguageResources('zh'), true);
  assert.deepEqual(loadedLangs, [
    'zh'
  ]);
  assert.equal(hub.resolveItemName('/items/cheese'), '奶酪');
  assert.deepEqual(
    events.filter((type) => type === 'mst:i18n:ready'),
    [
      'mst:i18n:ready'
    ]
  );
  // 语言包已就绪后的重复调用不再触发加载（无循环刷新）。
  assert.equal(await hub.ensureGameLanguageResources('zh'), false);
  assert.deepEqual(loadedLangs, [
    'zh'
  ]);
  assert.deepEqual(
    events.filter((type) => type === 'mst:i18n:ready'),
    [
      'mst:i18n:ready'
    ]
  );
});

test('公开事件统一使用 mst 模块前缀并保留 WebSocket 收发事件', () => {
  const runtimeSource = readSourceFile('src', 'common', 'runtime.js');
  const webSocketSource = extractBetween(/^\s*const WebSocketService = \{/m, /^\s*return WebSocketService;/m);
  assert.doesNotMatch(source, /mwi-integrated:|mwi:(?:ws:|init-|profile-)/);
  assert.match(webSocketSource, /this\.dispatch\('mst:ws:message', obj\)/);
  assert.match(webSocketSource, /self\.dispatch\('mst:ws:send'/);
  assert.match(runtimeSource, /export function createPageBridgeService/);
  assert.match(source, /ctx\.PageBridgeService = createPageBridgeService\(ctx\)/);
  assert.match(webSocketSource, /PageBridgeService\.install/);
  assert.doesNotMatch(webSocketSource, /pageWindow\.Function/);
  assert.doesNotMatch(webSocketSource, /pageWindow\.WebSocket\s*=\s*IntegratedWebSocket/);
  // 页面桥只转发构造：new.target 原样下传，实例原型与"工具箱不存在时"一致，也不得改动实例或构造器原型。
  assert.match(webSocketSource, /new Proxy\(OriginalWebSocket/);
  assert.match(webSocketSource, /Reflect\.construct\(target, args, newTarget\)/);
  assert.doesNotMatch(webSocketSource, /IntegratedWebSocket\.prototype/);
  assert.doesNotMatch(webSocketSource, /setPrototypeOf/);
  assert.match(webSocketSource, /mst:ws:message-raw/);
  assert.match(webSocketSource, /mst:ws:send-raw/);
  assert.match(webSocketSource, /mst:ws:state-raw/);
  assert.match(webSocketSource, /self\.dispatch\('mst:ws:state', event\.detail\)/);
  assert.match(webSocketSource, /mst:ws:init-client-data/);
  assert.match(webSocketSource, /mst:ws:init-character-data/);
  assert.match(webSocketSource, /mst:ws:profile-shared/);
  assert.match(source, /mst:data:character-updated/);
  assert.match(source, /mst:card:loadout-request/);
});

test('不同站点只初始化自身需要的组件和服务', () => {
  const configSource = extractBetween(
    /^\s*const CONFIG = \{/m,
    /^\s*if \(CONFIG\.isGameSite\) TemplateRenderer\.init\(\);/m
  );
  const dataInitIndex = findSourceMarker(/^\s*DataHub\.init\(\);/m);
  const houseDetailsIndex = findSourceMarker(/^\s*const houseDetails/m, dataInitIndex);
  assert.ok(dataInitIndex >= 0 && houseDetailsIndex > dataInitIndex, '找不到游戏数据初始化逻辑');
  const dataBootstrap = source.slice(Math.max(0, dataInitIndex - 40), houseDetailsIndex);
  const controllerSource = readSourceFile('src', 'app', 'app-controller.js');
  const appStart = controllerSource.indexOf('// app-controller');
  const bootstrapStart = controllerSource.indexOf('// bootstrap');
  const runtimeInstancesStart = controllerSource.indexOf('// runtime-instances');
  const appSource = controllerSource.slice(appStart, bootstrapStart);
  const bootstrapSource = controllerSource.slice(bootstrapStart, runtimeInstancesStart);
  const serviceBootstrap = controllerSource.slice(runtimeInstancesStart);
  assert.match(configSource, /isMilkonomySite:\s*hostname === 'milkonomy\.pages\.dev'/);
  assert.match(source, /if \(CONFIG\.isGameSite\) TemplateRenderer\.init\(\);/);
  assert.match(
    dataBootstrap,
    /if \(CONFIG\.isGameSite\) \{\s*DataHub\.init\(\);\s*WebSocketService\.install\(\);\s*\}/
  );
  assert.match(serviceBootstrap, /CONFIG\.isGameSite \? new MarketDataService\(ctx\) : null/);
  assert.match(serviceBootstrap, /CONFIG\.isGameSite \? new BuildScoreService\(ctx, ctx\.marketDataService\) : null/);
  assert.match(serviceBootstrap, /CONFIG\.isGameSite \? new HouseCalculator\(ctx, houseDetails\) : null/);
  assert.doesNotMatch(appSource, /new EdsMilkonomyFeature/);
  assert.match(bootstrapSource, /if \(CONFIG\.isGameSite \|\| CONFIG\.isMilkonomySite\)/);
  assert.match(bootstrapSource, /if \(CONFIG\.isGameSite\) \{\s*TemplateRenderer\.ready/);
});

test('利润网站 Toast 渲染不依赖未初始化的 uhtml', () => {
  const uiSource = readSourceFile('src', 'common', 'ui.js');
  const toastSource = uiSource.slice(uiSource.indexOf('// toast-notifier'), uiSource.indexOf('// swal-dialogs'));
  assert.doesNotMatch(toastSource, /TemplateRenderer/);
  assert.match(toastSource, /document\.createElement\('div'\)/);
  assert.match(toastSource, /document\.createDocumentFragment\(\)/);
  assert.match(toastSource, /this\._toastRoot\.replaceChildren\(fragment\)/);
});

test('uhtml 通过 @require 全局属性暴露给脚本运行时', () => {
  const uiSource = readSourceFile('src', 'common', 'ui.js');
  assert.match(
    headerSource,
    /@require\s+https:\/\/cdn\.jsdelivr\.net\/gh\/sunrishe\/mwi-sunrishe-toolkit@[0-9a-f]{40}\/vendor\/uhtml\/uhtml\.iife\.min\.js/
  );
  assert.doesNotMatch(headerSource, /mwi-sunrishe-toolkit@master\/vendor\/uhtml\/uhtml\.iife\.min\.js/);
  assert.match(uiSource, /globalThis\.uhtml/);
});

test('EDS 保留 GM 跨域配装写入、监听和读取链路', () => {
  const edsSource = readSourceFile('src', 'modules', 'eds-milkonomy', 'index.js');
  const marketSource = readSourceFile('src', 'common', 'market.js');
  const runtimeSource = readSourceFile('src', 'common', 'runtime.js');
  assert.match(headerSource, /@grant\s+GM_setClipboard/);
  assert.match(headerSource, /@grant\s+GM\.setClipboard/);
  assert.match(headerSource, /@grant\s+GM_addValueChangeListener/);
  assert.match(headerSource, /@grant\s+GM\.addValueChangeListener/);
  assert.match(headerSource, /@grant\s+GM\.getValue/);
  assert.match(headerSource, /@grant\s+GM\.setValue/);
  assert.match(runtimeSource, /export function createGmApi\(\)/);
  assert.match(runtimeSource, /setClipboardApi\(\)/);
  assert.match(runtimeSource, /GM_setClipboard/);
  assert.match(runtimeSource, /getModernApi\('setClipboard'\)/);
  assert.match(runtimeSource, /GmApi\.setClipboard\(String\(text\), 'text'\)/);
  assert.match(edsSource, /GmApi\.setValue\(STORAGE_KEYS\.MILKONOMY_PRESET, preset\)/);
  assert.match(edsSource, /GmApi\.addValueChangeListener\(STORAGE_KEYS\.MILKONOMY_PRESET/);
  assert.match(edsSource, /GmApi\.getValue\(STORAGE_KEYS\.MILKONOMY_PRESET\)/);
  assert.match(marketSource, /GmApi\.xmlHttpRequest/);
  assert.doesNotMatch(edsSource, /GM_setClipboard|GM\.setClipboard/);
  assert.doesNotMatch(edsSource, /(?<!typeof )GM_setValue\(/);
  assert.doesNotMatch(edsSource, /(?<!typeof )GM_getValue\(/);
  assert.doesNotMatch(edsSource, /(?<!typeof )GM_addValueChangeListener\(/);
  assert.doesNotMatch(marketSource, /GM_xmlhttpRequest|GM\.xmlHttpRequest/);
  assert.match(edsSource, /mst:eds:milkonomy-preset/);
});

test('游戏原生跳转和配装读取失败时保留 Firefox 诊断信息', () => {
  const edsSource = readSourceFile('src', 'modules', 'eds-milkonomy', 'index.js');
  const cardSource = readSourceFile('src', 'modules', 'character-card', 'index.js');
  const dataSource = readSourceFile('src', 'common', 'data.js');
  const runtimeSource = readSourceFile('src', 'common', 'runtime.js');
  assert.match(dataSource, /findGameHostFromFiber/);
  assert.match(dataSource, /handleSwitchCharacter/);
  assert.match(dataSource, /handleGoToMarketplace/);
  assert.match(dataSource, /\[class\*="GamePage_gamePage__/);
  assert.match(runtimeSource, /installPageBridge/);
  assert.match(runtimeSource, /mst:navigation:open-marketplace/);
  assert.match(runtimeSource, /mst:navigation:switch-character/);
  // MWITools 的 shopping.openMarketplace 签名是 (itemHrid, enhancementLevel = 0)：兜底跳转同样要带上
  // 强化等级，否则物品挂牌页按等级取订单簿时对不上、一直停在「正在加载」。
  assert.match(runtimeSource, /marketMate\.openMarketplace\(fullHrid, Number\(enhancementLevel\) \|\| 0\)/);
  assert.match(runtimeSource, /bridgeDiagnostics/);
  assert.match(runtimeSource, /\[MST\] 未找到游戏原生跳转入口:/);
  assert.match(runtimeSource, /hostKeys/);
  assert.match(runtimeSource, /hostReadError/);
  assert.match(edsSource, /\[MST\] 未找到当前配装:/);
  assert.match(edsSource, /reactReadError/);
  assert.match(edsSource, /loadoutNames/);
  assert.match(cardSource, /\[MST\] 配装名片数据转换失败:/);
});

test('本地调试服务把本地 @require 保持在 @require 分组中', () => {
  const watchServerSource = readSourceFile('scripts', 'watch-server.mjs');
  assert.match(watchServerSource, /lastRequireMatch/);
  assert.match(watchServerSource, /header\.matchAll/);
  assert.match(watchServerSource, /@require/);
  assert.match(watchServerSource, /insertAt/);
  assert.match(watchServerSource, /pathToFileURL\(devScriptPath\)\.href/);
  assert.match(watchServerSource, /MST-local-debug\.user\.js/);
  assert.match(watchServerSource, /MST-http-debug\.user\.js/);
});

test('老利润网可从 GM 同步配装并过滤新利润网扩展字段', async () => {
  const preset = {
    name: 'Sunrishe',
    color: '#90ee90',
    actionConfigMap: {magic: {action: 'magic', back: {type: 'back', hrid: '/items/test_back'}}},
    specialEquimentMap: {head: {type: 'head', hrid: '/items/test_helmet'}},
    communityBuffMap: {experience: {level: 3}},
    achievementBuffMap: {beginner: {enabled: true}},
    seals: [
      '/items/seal_of_test'
    ]
  };
  const localStorage = createMemoryStorage({'player-action-config-presets': JSON.stringify({invalid: true})});
  const toasts = [];
  const feature = loadMstEdsFeature({
    runtime: {
      hostname: 'milkonomy.pages.dev',
      CONFIG: {characterId: null, isGameSite: false, isMilkonomySite: true},
      localStorage,
      GmApi: {
        getValue() {
          return preset;
        },
        setValue() {},
        addValueChangeListener() {}
      },
      Notifier: {
        toast(...args) {
          toasts.push(args);
        }
      }
    }
  });

  assert.equal(await feature.syncMilkonomyPreset(), true);
  const stored = JSON.parse(localStorage.getItem('player-action-config-presets'));
  assert.equal(stored.length, 1);
  assert.equal(stored[0].name, preset.name);
  assert.equal('back' in stored[0].actionConfigMap.magic, false);
  assert.equal('achievementBuffMap' in stored[0], false);
  assert.equal('seals' in stored[0], false);
  assert.equal(localStorage.getItem('player-action-preset-index'), '0');
  assert.deepEqual(toasts, [
    [
      'syncedMilkonomy', 'success'
    ]
  ]);
});

test('新利润网 hyhfish 同步时保留完整扩展字段', async () => {
  const preset = {
    name: 'Sunrishe',
    actionConfigMap: {magic: {action: 'magic', back: {type: 'back'}}},
    specialEquimentMap: {},
    communityBuffMap: {},
    achievementBuffMap: {beginner: {enabled: true}},
    seals: [
      '/items/seal_of_test'
    ]
  };
  const localStorage = createMemoryStorage({
    'player-action-config-presets': JSON.stringify([
      {name: preset.name, stale: true}
    ])
  });
  const feature = loadMstEdsFeature({
    runtime: {
      hostname: 'hyhfish.github.io',
      CONFIG: {characterId: null, isGameSite: false, isMilkonomySite: true},
      localStorage,
      GmApi: {
        getValue() {
          return preset;
        },
        setValue() {},
        addValueChangeListener() {}
      },
      Notifier: {toast() {}}
    }
  });

  assert.equal(await feature.syncMilkonomyPreset(), true);
  const stored = JSON.parse(localStorage.getItem('player-action-config-presets'));
  assert.equal(stored.length, 1);
  assert.deepEqual(stored[0], preset);
  assert.equal(localStorage.getItem('player-action-preset-index'), '0');
});

test('EDS 静态同步范围与原脚本保持一致', () => {
  const original = loadOriginalEdsConverter();
  const integrated = loadMstEdsFeature();
  const normalize = (value) => JSON.parse(JSON.stringify(value));

  const integratedItemHrids = [
    ...integrated.constructor.INCLUDE_ITEM_HRIDS
  ];
  Object.keys(original.INCLUDE_ITEMS).forEach((itemHrid) => {
    assert.ok(integrated.constructor.INCLUDE_ITEM_HRIDS.has(itemHrid), `原 EDS 白名单条目 ${itemHrid} 不应丢失`);
  });
  // 新版 Explorers 四件套是纯生活装备，槽位已由原转换逻辑支持，必须纳入同步范围。
  Object.entries(clientData.itemDetailMap)
    .filter(
      ([
        , detail
      ]) => {
        const equipment = detail?.equipmentDetail;
        if (!equipment || equipment.type === '/equipment_types/trinket') return false;
        return Boolean(
          Object.keys(equipment.noncombatStats || {}).length ||
          Object.keys(equipment.noncombatEnhancementBonuses || {}).length
        );
      }
    )
    .map(
      ([
        itemHrid
      ]) => itemHrid
    )
    .forEach((itemHrid) => {
      assert.ok(integratedItemHrids.includes(itemHrid), `当前生活装备 ${itemHrid} 未纳入 EDS 同步白名单`);
    });
  assert.deepEqual(normalize(integrated.constructor.SKILL_TO_HOUSE_MAP), normalize(original.SKILL_TO_HOUSE_MAP));
  assert.deepEqual(normalize(integrated.constructor.ACTION_LOCATIONS), normalize(original.ACTION_LOCATIONS));
  assert.deepEqual(normalize(integrated.constructor.EQUIPMENT_LOCATIONS), normalize(original.EQUIPMENT_LOCATIONS));
  assert.deepEqual(normalize(integrated.constructor.BUFF_TYPES), normalize(original.BUFF_TYPES));
  Object.keys(integrated.constructor.ACHIEVEMENT_TIER_MAP).forEach((tier) => {
    const expected = Object.values(clientData.achievementDetailMap)
      .filter((detail) => detail.tierHrid === `/achievement_tiers/${tier}`)
      .map((detail) => String(detail.hrid).replace('/achievements/', ''))
      .sort();
    assert.deepEqual(
      [
        ...integrated.constructor.ACHIEVEMENT_TIER_MAP[tier]
      ].sort(),
      expected,
      `${tier} 成就档位必须包含当前全部官方成就条件`
    );
    Object.entries(original.ACHIEVEMENT_TIER_MAP).forEach(
      ([
        originalTier, originalRequirements
      ]) => {
        if (originalTier !== tier) return;
        originalRequirements.forEach((achievement) => {
          assert.ok(integrated.constructor.ACHIEVEMENT_TIER_MAP[tier].includes(achievement));
        });
      }
    );
  });
  assert.deepEqual(normalize(integrated.constructor.COMBAT_ACHIEVEMENTS), normalize(original.COMBAT_ACHIEVEMENTS));
});

test('EDS 转换包含 Explorers 生活装备并按新版成就条件判定增益', () => {
  const explorers = [
    '/items/explorers_hat', '/items/explorers_watch', '/items/explorers_gloves', '/items/explorers_boots'
  ];
  const raw = {
    character: {id: '100003', name: 'Tester'},
    characterItems: explorers.map((itemHrid) => ({itemHrid, enhancementLevel: 3, count: 1})),
    characterSkills: [],
    characterHouseRoomMap: {},
    actionTypeDrinkSlotsMap: {},
    communityBuffs: [],
    characterAchievements: [],
    characterBuffs: []
  };
  const feature = loadMstEdsFeature({raw, itemMap: clientData.itemDetailMap});
  const preset = feature.convert(raw);
  assert.equal(preset.specialEquimentMap.head.hrid, '/items/explorers_hat');
  assert.equal(preset.specialEquimentMap.off_hand.hrid, '/items/explorers_watch');
  assert.equal(preset.specialEquimentMap.hands.hrid, '/items/explorers_gloves');
  assert.equal(preset.specialEquimentMap.feet.hrid, '/items/explorers_boots');

  const championAchievements = Object.values(clientData.achievementDetailMap).filter(
    (detail) => detail.tierHrid === '/achievement_tiers/champion'
  );
  const incomplete = championAchievements.map((detail) => ({
    achievementHrid: detail.hrid,
    isCompleted: detail.hrid !== '/achievements/upgrade_talisman_to_4_modifiers'
  }));
  assert.equal(feature.convertAchievementBuff(incomplete).champion.enabled, false);
  incomplete.push({
    achievementHrid: '/achievements/upgrade_talisman_to_4_modifiers',
    isCompleted: true
  });
  assert.equal(feature.convertAchievementBuff(incomplete).champion.enabled, true);
});

test('EDS 同步物品使用的官方装备元数据与原配置一致', () => {
  const original = loadOriginalEdsConverter();
  const normalizeRequirements = (requirements) =>
    (requirements || [])
      .map((item) => ({skillHrid: item.skillHrid, level: item.level}))
      .sort((left, right) => left.skillHrid.localeCompare(right.skillHrid));

  Object.entries(original.INCLUDE_ITEMS).forEach(
    ([
      itemHrid, legacy
    ]) => {
      const current = clientData.itemDetailMap[itemHrid];
      assert.ok(current?.equipmentDetail, `${itemHrid} 缺少官方装备详情`);
      assert.equal(current.equipmentDetail.type, legacy.type, `${itemHrid} 装备类型发生变化`);
      assert.equal(current.itemLevel, legacy.itemLevel, `${itemHrid} 物品等级发生变化`);
      assert.equal(
        JSON.stringify(normalizeRequirements(current.equipmentDetail.levelRequirements)),
        JSON.stringify(normalizeRequirements(legacy.levelRequirements)),
        `${itemHrid} 等级要求发生变化`
      );
    }
  );
});

test('EDS 生活配装转换结果与原脚本一致', () => {
  const original = loadOriginalEdsConverter();
  const itemHrid = '/items/azure_alembic';
  const itemDetail = original.INCLUDE_ITEMS[itemHrid];
  const characterData = {
    character: {id: 100003, name: 'Sunrishe'},
    characterItems: [
      {itemHrid, itemLocationHrid: '/item_locations/alchemy_tool', enhancementLevel: 7, count: 1}
    ],
    characterSkills: [
      {skillHrid: '/skills/alchemy', level: 88}
    ],
    characterHouseRoomMap: {
      '/house_rooms/laboratory': {level: 6}
    },
    actionTypeDrinkSlotsMap: {'/action_types/alchemy': [
        {itemHrid: '/items/ultra_magic_coffee'}, null
      ]},
    communityBuffs: [
      {hrid: '/community_buff_types/experience', level: 3}
    ],
    characterAchievements: [],
    characterBuffs: []
  };
  const integrated = loadMstEdsFeature({
    raw: characterData,
    itemMap: {
      [itemHrid]: {
        hrid: itemHrid,
        name: itemDetail.name,
        itemLevel: itemDetail.itemLevel,
        equipmentDetail: {type: itemDetail.type, levelRequirements: itemDetail.levelRequirements}
      }
    }
  });

  assert.deepEqual(
    JSON.parse(JSON.stringify(integrated.convert(characterData))),
    JSON.parse(JSON.stringify(original.convert(characterData)))
  );
});

test('EDS 使用真实角色数据时的老利润网和新利润网输出均与原脚本一致', () => {
  const original = loadOriginalEdsConverter();
  const integrated = loadMstEdsFeature({raw: characterDataFixture, itemMap: clientData.itemDetailMap});
  const normalize = (value) => JSON.parse(JSON.stringify(value));
  const originalPreset = original.convert(characterDataFixture);
  const integratedPreset = integrated.convert(characterDataFixture);

  assert.deepEqual(normalize(integratedPreset), normalize(originalPreset));
  assert.deepEqual(
    normalize(integrated.filterPresetForTarget(integratedPreset, 'milkonomy')),
    normalize(original.filterConvertData(originalPreset))
  );
  assert.deepEqual(normalize(integrated.filterPresetForTarget(integratedPreset, 'hyhfish')), normalize(originalPreset));
});

test('EDS 初始化转换优先使用统一内存中的官方角色原包', () => {
  const raw = {
    character: {id: 100003, name: 'WS Character'},
    characterItems: [
      {itemHrid: '/items/azure_alembic'}
    ],
    characterSkills: [
      {skillHrid: '/skills/alchemy', level: 88}
    ],
    characterHouseRoomMap: {
      '/house_rooms/laboratory': {level: 6}
    },
    actionTypeDrinkSlotsMap: {'/action_types/alchemy': []},
    communityBuffs: [
      {hrid: '/community_buff_types/experience', level: 3}
    ],
    characterAchievements: [
      {achievementHrid: '/achievements/test', isCompleted: true}
    ],
    characterBuffs: [
      {hrid: '/personal_buff_types/test'}
    ]
  };
  const reactData = {
    character: {id: 1, name: 'Stale React Character'},
    characterItemMap: [],
    characterSkillMap: new Map(),
    actionTypeDrinkSlotsDict: {},
    communityBuffs: [],
    characterBuffs: []
  };
  const gameData = loadMstEdsFeature({raw, reactData}).getGameData();

  assert.equal(gameData.character, raw.character);
  assert.equal(gameData.characterItems, raw.characterItems);
  assert.equal(gameData.characterSkills, raw.characterSkills);
  assert.equal(gameData.actionTypeDrinkSlotsMap, raw.actionTypeDrinkSlotsMap);
  assert.equal(gameData.communityBuffs, raw.communityBuffs);
  assert.equal(gameData.characterAchievements, raw.characterAchievements);
  assert.equal(gameData.characterBuffs, raw.characterBuffs);
});

test('EDS 战斗配装导出与原脚本保持一致', () => {
  const original = loadOriginalEdsCombatConverter();
  const integrated = loadMstCombatConverter();
  const loadout = {
    wearableMap: {'/item_locations/main_hand': '100003::/item_locations/main_hand::/items/azure_sword::12'},
    foodItemHrids: [
      '/items/dragon_fruit_gummy'
    ],
    drinkItemHrids: [
      '/items/ultra_magic_coffee'
    ],
    abilityMap: {'/ability_slots/1': '/abilities/quick_shot'},
    abilityCombatTriggersMap: {ability: [
        {conditionHrid: '/combat_trigger_conditions/always'}
      ]},
    consumableCombatTriggersMap: {drink: [
        {conditionHrid: '/combat_trigger_conditions/always'}
      ]}
  };
  const characterData = {
    characterSkills: [
      {skillHrid: '/skills/stamina', level: 80}, {skillHrid: '/skills/ranged', level: 95}
    ],
    characterAbilities: [
      {abilityHrid: '/abilities/quick_shot', level: 6}
    ],
    characterHouseRoomMap: {'/house_rooms/archery_range': {level: 7}},
    characterAchievements: [
      {achievementHrid: '/achievements/test', isCompleted: true}
    ],
    characterGuildBuffMap: {'/guild_buffs/force_combat': {level: 3}},
    guildBuildingLevelMap: {'/guild_shrines/force': 2}
  };

  // MST 在原 EDS 输出之上补充 shrines 字段（与战斗模拟导入同源的 min 规则），
  // 其余结构与原脚本保持逐字段一致。
  const mstOutput = JSON.parse(JSON.stringify(integrated.convert(loadout, characterData)));
  assert.deepEqual(mstOutput.shrines, {'/shrines/power': 2});
  assert.deepEqual(
    JSON.parse(JSON.stringify({...mstOutput, shrines: undefined})),
    JSON.parse(JSON.stringify(original.convert(loadout, characterData)))
  );

  // 无公会数据时神龛输出为空。
  const withoutGuild = integrated.convert(loadout, {
    ...characterData,
    characterGuildBuffMap: {},
    guildBuildingLevelMap: {}
  });
  assert.deepEqual(JSON.parse(JSON.stringify(withoutGuild.shrines)), {});
});

test('EDS 当前配装在 Firefox 读不到 React props 时回退到官方角色原包', () => {
  const rawLoadout = {
    id: 344578,
    name: '近战-枪',
    actionTypeHrid: '/action_types/combat',
    wearableMap: {'/item_locations/main_hand': '100003::/item_locations/main_hand::/items/azure_sword::12'}
  };
  const feature = loadMstEdsFeature({
    raw: {characterLoadoutMap: {344578: rawLoadout}},
    reactData: {},
    runtime: {
      GameUiAdapter: {
        query(name) {
          if (name !== 'loadoutMetadata') return null;
          return {
            querySelector(selector) {
              return selector === 'svg' || selector === 'button' ? {} : null;
            }
          };
        }
      },
      utils: {
        substrLastSlash(value) {
          return String(value || '')
            .split('/')
            .pop();
        },
        getReactComponentProps() {
          return {};
        },
        getCollectionValues(collection) {
          if (Array.isArray(collection)) return collection;
          if (collection instanceof Map) return [
              ...collection.values()
            ];
          if (collection && typeof collection === 'object') return Object.values(collection);
          return [];
        },
        getTextBetween() {
          return '近战-枪';
        }
      }
    }
  });

  const {loadout} = feature.getCombatLoadout({});
  assert.equal(loadout, rawLoadout);
});

test('统一角色数据跟进 EDS 依赖的官方 WS 增量字段', () => {
  const hub = loadDataHub();
  hub.characterData.raw = {characterAchievements: [
      {achievementHrid: '/achievements/old', isCompleted: true}
    ], actionTypeFoodSlotsMap: {}, actionTypeDrinkSlotsMap: {}, communityBuffs: [], characterBuffs: []};

  hub.applyCharacterMessage({type: 'achievements_updated', achievements: [
      {achievementHrid: '/achievements/new', isCompleted: true}
    ]});
  hub.applyCharacterMessage({
    type: 'action_type_consumable_slots_updated',
    actionTypeFoodSlotsMap: {'/action_types/combat': []},
    actionTypeDrinkSlotsMap: {'/action_types/alchemy': [
        {itemHrid: '/items/ultra_magic_coffee'}
      ]}
  });
  hub.applyCharacterMessage({type: 'community_buffs_updated', communityBuffs: [
      {hrid: '/community_buff_types/experience', level: 4}
    ]});
  hub.applyCharacterMessage({type: 'personal_buffs_updated', characterBuffs: [
      {hrid: '/personal_buff_types/gathering', expiresAt: '2099-01-01'}
    ]});

  assert.equal(hub.characterData.raw.characterAchievements.length, 2);
  assert.equal(
    hub.characterData.raw.actionTypeDrinkSlotsMap['/action_types/alchemy'][0].itemHrid,
    '/items/ultra_magic_coffee'
  );
  assert.equal(hub.characterData.raw.communityBuffs[0].level, 4);
  assert.equal(hub.characterData.raw.characterBuffs[0].hrid, '/personal_buff_types/gathering');
});

test('统一角色数据跟进评分依赖的行动增益与任务增量', () => {
  const hub = loadDataHub();
  hub.characterData.raw = {
    actionTypeFoodSlotsMap: {},
    actionTypeDrinkSlotsMap: {},
    characterQuests: [
      {
        id: 1,
        actionHrid: '/actions/woodcutting/arcane_tree',
        status: 'in_progress'
      }
    ],
    equipmentTaskActionBuffs: [],
    mooPassActionTypeBuffsMap: {},
    communityActionTypeBuffsMap: {},
    houseActionTypeBuffsMap: {},
    guildActionTypeBuffsMap: {},
    achievementActionTypeBuffsMap: {},
    consumableActionTypeBuffsMap: {},
    equipmentActionTypeBuffsMap: {},
    personalActionTypeBuffsMap: {}
  };
  const updates = {
    mooPassActionTypeBuffsMap: {'/action_types/tailoring': [
        {typeHrid: '/buff_types/efficiency', flatBoost: 0.01}
      ]},
    communityActionTypeBuffsMap: {'/action_types/tailoring': [
        {typeHrid: '/buff_types/gathering', flatBoost: 0.02}
      ]},
    houseActionTypeBuffsMap: {'/action_types/tailoring': [
        {typeHrid: '/buff_types/artisan', flatBoost: 0.01}
      ]},
    guildActionTypeBuffsMap: {'/action_types/tailoring': [
        {typeHrid: '/buff_types/efficiency', flatBoost: 0.02}
      ]},
    achievementActionTypeBuffsMap: {'/action_types/tailoring': [
        {typeHrid: '/buff_types/efficiency', flatBoost: 0.02}
      ]},
    consumableActionTypeBuffsMap: {'/action_types/tailoring': [
        {typeHrid: '/buff_types/artisan', flatBoost: 0.11}
      ]},
    equipmentActionTypeBuffsMap: {'/action_types/tailoring': [
        {typeHrid: '/buff_types/tailoring_level', flatBoost: 1}
      ]},
    personalActionTypeBuffsMap: {'/action_types/tailoring': [
        {typeHrid: '/buff_types/action_speed', flatBoost: 0.1}
      ]}
  };
  for (const [
    field, value
  ] of Object.entries(updates)) {
    const messageType =
      field === 'mooPassActionTypeBuffsMap'
        ? 'moo_pass_buffs_updated'
        : field === 'achievementActionTypeBuffsMap'
          ? 'achievement_buffs_updated'
          : field === 'communityActionTypeBuffsMap'
            ? 'community_buffs_updated'
            : field === 'houseActionTypeBuffsMap'
              ? 'house_rooms_updated'
              : field === 'guildActionTypeBuffsMap'
                ? 'guild_buffs_updated'
                : field === 'consumableActionTypeBuffsMap'
                  ? 'consumable_buffs_updated'
                  : field === 'equipmentActionTypeBuffsMap'
                    ? 'equipment_buffs_updated'
                    : 'personal_buffs_updated';
    hub.applyCharacterMessage({type: messageType, [field]: value});
  }
  for (const [
    field, value
  ] of Object.entries(updates)) {
    assert.deepEqual(hub.characterData.raw[field], value);
  }
  const taskBuffs = [
    {typeHrid: '/buff_types/efficiency', flatBoost: 0.03}
  ];
  hub.applyCharacterMessage({
    type: 'equipment_buffs_updated',
    equipmentActionTypeBuffsMap: updates.equipmentActionTypeBuffsMap,
    equipmentTaskActionBuffs: taskBuffs
  });
  assert.deepEqual(hub.characterData.raw.equipmentTaskActionBuffs, taskBuffs);

  // 官方 quests_updated 用 endCharacterQuests 增量更新；已领取任务移除，进行中任务 upsert。
  hub.applyCharacterMessage({
    type: 'quests_updated',
    endCharacterQuests: [
      {
        id: 1,
        actionHrid: '/actions/woodcutting/arcane_tree',
        status: 'claimed'
      }, {
        id: 2,
        actionHrid: '/actions/tailoring/magicians_hat_refined',
        status: 'in_progress'
      }, {
        id: 3,
        actionHrid: '/actions/tailoring/magicians_hat_refined',
        status: '/quest_status/discarded'
      }
    ]
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(hub.characterData.raw.characterQuests.map((quest) => quest.id))),
    [
      2
    ]
  );
});

test('名片模块只按数据、渲染、导出等真实边界拆分', () => {
  const adapterSource = readSourceFile('src', 'modules', 'character-card', 'data.js');
  const rendererSource = readSourceFile('src', 'modules', 'character-card', 'renderer.js');
  const exporterSource = readSourceFile('src', 'modules', 'character-card', 'exporter.js');
  const moduleSource = readSourceFile('src', 'modules', 'character-card', 'index.js');
  assert.match(adapterSource, /characterCardWsDataAdapter/);
  assert.match(adapterSource, /fromCharacterData\(parsedData\)/);
  assert.match(rendererSource, /CardRenderer\.character = function/);
  assert.match(exporterSource, /export class CharacterCardImageExporter/);
  assert.match(exporterSource, /export class CharacterCardExportCanvas/);
  assert.match(moduleSource, /createCharacterCardDataAdapter/);
  assert.match(moduleSource, /isScoreInputField/);
  assert.match(moduleSource, /invalidateScoreCache/);
  assert.match(moduleSource, /mst:market:values-updated/);
  assert.match(moduleSource, /refreshOpenBuildScores/);
  assert.match(moduleSource, /createCharacterCardRenderer/);
  assert.match(moduleSource, /export class CharacterCardDialogController/);
  assert.match(moduleSource, /export class CharacterCardMemberService/);
  assert.match(moduleSource, /createCharacterCardImageExporter/);
  assert.match(moduleSource, /export class CharacterCardStandaloneController/);
  assert.match(moduleSource, /export class CharacterCardTeamController/);
  assert.doesNotMatch(
    rendererSource,
    /CharacterName_(?:characterName__2FqyZ|chatIcon__22lxV|name__1amXp|gameMode__2Pvw8)/
  );
});

test('名片生命周期收到评分输入或行情事件时失效缓存并刷新已打开评分', () => {
  const modal = {};
  const document = {
    querySelector(selector) {
      return selector === '.mst-character-card-modal' ? modal : null;
    }
  };
  const CharacterCardLifecycle = vm.runInNewContext(
    `${readVmSource('src/modules/character-card/index.js')}
        CharacterCardLifecycle;`,
    {document}
  );
  let invalidations = 0;
  const refreshed = [];
  const lifecycle = new CharacterCardLifecycle({
    ctx: {
      DataHub: {characterData: {raw: {}}},
      utils: {},
      buildScoreService: {
        isScoreInputField(field) {
          return field === 'equipmentActionTypeBuffsMap' || field === 'characterQuests';
        },
        invalidateScoreCache() {
          invalidations += 1;
        }
      }
    },
    state: {activeCard: null, teamCard: {}, observer: null},
    constants: {},
    refreshTeamCard() {},
    refreshStandaloneCard() {},
    registerBuildScoreSource() {},
    hydrateBuildScores() {},
    installStyles() {},
    entryController: {cleanup() {}},
    standaloneController: {},
    memberService: {},
    CardDataAdapter: {},
    getCharacterCardContentSignature() {
      return '';
    },
    refreshBuildScoreOnly(target) {
      refreshed.push(target);
    },
    updateCharacterCardDataTime() {},
    getStandaloneCharacterCard() {
      return modal;
    }
  });

  lifecycle.handleCharacterUpdated({detail: {fields: [
        'equipmentActionTypeBuffsMap'
      ]}});
  assert.equal(invalidations, 1);
  assert.deepEqual(refreshed, [
    modal
  ]);

  lifecycle.handleCharacterUpdated({detail: {fields: [
        'unknownField'
      ]}});
  assert.equal(invalidations, 1, '与评分无关的数据变化不应清空评分缓存');

  lifecycle.handleMarketValuesUpdated();
  assert.equal(invalidations, 2);
  assert.deepEqual(refreshed, [
    modal, modal
  ]);
});

test('战斗模拟 Worker 入口独立成模块，聚合器只负责装配', () => {
  const workerSource = readSourceFile('src', 'modules', 'equipment-comparison', 'worker-runtime.js');
  const equipmentInstallerSource = readSourceFile('src', 'modules', 'index.js');
  const commonUiSource = readSourceFile('src', 'common', 'ui.js');
  assert.match(workerSource, /^export function mstCombatWorkerRuntime/m);
  assert.doesNotMatch(equipmentInstallerSource, /function mstCombatWorkerRuntime/);
  assert.match(source, /const utils = \{[\s\S]*?normalizeItemHrid\(value\)/);
  assert.match(commonUiSource, /_enableBoundedDragging\(popup\)/);
  assert.match(commonUiSource, /toastNotifierMethods/);
  assert.match(readSourceFile('src', 'app', 'app-controller.js'), /function installAppStyles\(\)/);
  assert.match(readSourceFile('src', 'app', 'app-controller.js'), /installAppStyles\(\)/);
});

test('市场指导价优先读官方 localStorageUtil，缺价时用于兜底估值', () => {
  const marketValues = {'/items/bag_of_10_cowbells': {0: 800000}};
  const loadMarketService = ({pageWindow = {}, localStorage}) =>
    vm.runInNewContext(
      `${readVmSource('src/common/market.js')}
          new MarketDataService({pageWindow, DataHub: {lzDecompressUTF16() { return null; }}});`,
      {console, localStorage, pageWindow}
    );

  // 官方缓存工具优先，不触碰 localStorage。
  // 游戏真实实现的方法体依赖 this（this.safeGetItem/this.Keys），mock 也按此建模，
  // 防止实现退化成“取出函数裸调”导致 this 丢失而误走本地缓存兜底。
  const official = loadMarketService({
    pageWindow: {
      localStorageUtil: {
        marketValues,
        getMarketItemValues() {
          return {marketValuesVersion: 'v1', marketItemValues: this.marketValues};
        }
      }
    },
    localStorage: {
      getItem() {
        throw new Error('不应读取 localStorage');
      }
    }
  });
  official.loadMarketItemValues();
  assert.equal(official.getMarketValue('/items/bag_of_10_cowbells', 0), 800000);
  assert.equal(official.getMarketValue('/items/bag_of_10_cowbells', 3), 0);

  // 无官方工具时解析 localStorage 明文缓存。
  const fallback = loadMarketService({
    pageWindow: {},
    localStorage: {
      getItem(key) {
        return key === 'marketItemValues' ? JSON.stringify({marketItemValues: marketValues}) : null;
      }
    }
  });
  fallback.loadMarketItemValues();
  assert.equal(fallback.getMarketValue('/items/bag_of_10_cowbells', 0), 800000);

  // 挂单数据全缺时 getPrice 回落到市场价值。
  fallback.marketData = {};
  assert.equal(fallback.getPrice('/items/bag_of_10_cowbells', 0), 800000);
  assert.equal(fallback.getPrice('/items/bag_of_10_cowbells', 0) && fallback.getPrice('/items/coin', 0), 1);
});

test('市场加载以当前入口官方行情为准，请求失败时才回退本地缓存', async () => {
  const now = Date.now();
  const store = {
    marketItemValues: null,
    MWITools_marketAPI_timestamp: String(now),
    MWITools_marketAPI_json: JSON.stringify({
      timestamp: 1,
      marketData: {
        '/items/stale_cloak': {0: {a: 8520000, b: 8460000}}
      }
    })
  };
  const localStorage = {
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
    },
    setItem(key, value) {
      store[key] = String(value);
    },
    removeItem(key) {
      delete store[key];
    }
  };
  const CONFIG = {MARKET_CACHE_TTL: 60 * 60 * 1000};
  const service = vm.runInNewContext(
    `${readVmSource('src/common/market.js')}
        new MarketDataService({
          CONFIG,
          pageWindow: {},
          DataHub: {lzDecompressUTF16() { return null; }},
          STORAGE_KEYS: {
            MARKET_CACHE: 'MST_HCCP_market',
            MARKET_CACHE_TIMESTAMP: 'MST_HCCP_marketTimestamp',
            MWITOOLS_MARKET_CACHE: 'MWITools_marketAPI_json',
            MWITOOLS_MARKET_TIMESTAMP: 'MWITools_marketAPI_timestamp'
          }
        });`,
    {console, localStorage, CONFIG, structuredClone}
  );
  service._fetchMarketData = async () => ({
    timestamp: 2,
    marketData: {
      '/items/fresh_item': {0: {a: 10, b: 9}}
    }
  });
  const fresh = await service.load();
  assert.equal(service.marketTimestamp, 2);
  assert.deepEqual(fresh.marketData['/items/stale_cloak'], undefined, '旧第三方缓存不应覆盖当前官方请求');
  assert.equal(service.getMarketRow('/items/fresh_item', 0).a, 10);
  assert.equal(service.getMarketRow('/items/fresh_item', 0).b, 9);

  // 请求失败时允许回退缓存，保证离线或接口短暂异常时不丢功能。
  delete store.MST_HCCP_market;
  delete store.MST_HCCP_marketTimestamp;
  const fallback = vm.runInNewContext(
    `${readVmSource('src/common/market.js')}
        new MarketDataService({
          CONFIG,
          pageWindow: {},
          DataHub: {lzDecompressUTF16() { return null; }},
          STORAGE_KEYS: {
            MARKET_CACHE: 'MST_HCCP_market',
            MARKET_CACHE_TIMESTAMP: 'MST_HCCP_marketTimestamp',
            MWITOOLS_MARKET_CACHE: 'MWITools_marketAPI_json',
            MWITOOLS_MARKET_TIMESTAMP: 'MWITools_marketAPI_timestamp'
          }
        });`,
    {console, localStorage, CONFIG, structuredClone}
  );
  fallback._fetchMarketData = async () => {
    throw new Error('network unavailable');
  };
  const cached = await fallback.load();
  assert.equal(cached.timestamp, 1);
  assert.equal(fallback.getMarketRow('/items/stale_cloak', 0).a, 8520000);
  assert.equal(fallback.getMarketRow('/items/stale_cloak', 0).b, 8460000);
});

test('市场行情同页并发的加载共用请求，成功后 60 秒内复用结果', async () => {
  const store = {};
  const localStorage = {
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
    },
    setItem(key, value) {
      store[key] = String(value);
    },
    removeItem(key) {
      delete store[key];
    }
  };
  const service = vm.runInNewContext(
    `${readVmSource('src/common/market.js')}
        new MarketDataService({
          CONFIG: {MARKET_CACHE_TTL: 60 * 60 * 1000},
          pageWindow: {},
          DataHub: {lzDecompressUTF16() { return null; }},
          STORAGE_KEYS: {
            MARKET_CACHE: 'MST_HCCP_market',
            MARKET_CACHE_TIMESTAMP: 'MST_HCCP_marketTimestamp',
            MWITOOLS_MARKET_CACHE: 'MWITools_marketAPI_json',
            MWITOOLS_MARKET_TIMESTAMP: 'MWITools_marketAPI_timestamp'
          }
        });`,
    {console, localStorage}
  );
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  service._fetchMarketData = () => {
    calls += 1;
    return gate.then(() => ({timestamp: 20, marketData: {'/items/fireball': {0: {a: 123}}}}));
  };

  const first = service.load();
  const second = service.load();
  assert.equal(first, second, '请求在途时第二次加载应直接复用同一个 Promise');
  assert.equal(calls, 1, '并发加载只发一次官方行情请求');
  release();
  const [
    firstData, secondData
  ] = await Promise.all([
    first, second
  ]);
  assert.equal(firstData, secondData);
  assert.equal(service.getMarketRow('/items/fireball', 0).a, 123);

  await service.load();
  assert.equal(calls, 1, '成功结果在 60 秒窗口内直接复用，不再次请求');
  service.marketLoadStartedAt = Date.now() - 61 * 1000;
  await service.load();
  assert.equal(calls, 2, '超过 60 秒后重新读取当前入口官方行情');
});

test('市场行情请求失败后在短窗口内不重复打官方接口', async () => {
  const service = vm.runInNewContext(
    `${readVmSource('src/common/market.js')}
        new MarketDataService({
          CONFIG: {MARKET_CACHE_TTL: 60 * 60 * 1000},
          pageWindow: {},
          DataHub: {lzDecompressUTF16() { return null; }},
          STORAGE_KEYS: {
            MARKET_CACHE: 'MST_HCCP_market',
            MARKET_CACHE_TIMESTAMP: 'MST_HCCP_marketTimestamp',
            MWITOOLS_MARKET_CACHE: 'MWITools_marketAPI_json',
            MWITOOLS_MARKET_TIMESTAMP: 'MWITools_marketAPI_timestamp'
          }
        });`,
    {console, localStorage: {getItem: () => null}}
  );
  let calls = 0;
  service._fetchMarketData = async () => {
    calls += 1;
    throw new Error('network unavailable');
  };
  await assert.rejects(service.load(), /network unavailable/);
  await assert.rejects(service.load(), /network unavailable/);
  assert.equal(calls, 1, '失败后 60 秒内不因重复打开功能反复请求');
  service.marketLoadStartedAt = Date.now() - 61 * 1000;
  await assert.rejects(service.load(), /network unavailable/);
  assert.equal(calls, 2, '窗口结束后允许重新尝试');
});

test('市场消息按版本号拉取本站 market_values.json，供房屋与技能实时估值使用', async () => {
  let messageHandler = null;
  const dispatchedEvents = [];
  const window = {
    addEventListener(name, handler) {
      if (name === 'mst:ws:message') messageHandler = handler;
    },
    dispatchEvent(event) {
      dispatchedEvents.push(event);
    }
  };
  class CustomEvent {
    constructor(type, options = {}) {
      this.type = type;
      this.detail = options.detail;
    }
  }
  const fetchCalls = [];
  const fetch = async (url) => {
    fetchCalls.push(url);
    return {
      ok: true,
      async json() {
        return {
          marketValuesVersion: 200,
          marketItemValues: {
            fireball: [
              0, 0, 2345
            ]
          }
        };
      }
    };
  };
  const CONFIG = {MARKET_VALUES_URL: 'https://www.milkywayidle.com/game_data/market_values.json'};
  const service = vm.runInNewContext(
    `${readVmSource('src/common/market.js')}
        new MarketDataService({CONFIG, pageWindow: {}, DataHub: {lzDecompressUTF16() { return null; }}});`,
    {console, localStorage: {getItem: () => null}, window, fetch, CONFIG, CustomEvent}
  );
  assert.equal(typeof messageHandler, 'function');
  service.marketValuesVersion = 100;
  service.marketItemValues = {'/items/fireball': {0: 1111}};
  await messageHandler({
    detail: {
      type: 'market_item_values_updated',
      marketValuesVersion: 200
    }
  });
  assert.deepEqual(fetchCalls, [
    'https://www.milkywayidle.com/game_data/market_values.json?v=200'
  ]);
  assert.equal(service.getMarketValue('/items/fireball', 0), 0);
  assert.equal(service.getMarketValue('/items/fireball', 2), 2345);
  assert.equal(service.marketValuesVersion, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(dispatchedEvents.at(-1))), {
    type: 'mst:market:values-updated',
    detail: {source: 'fetch', version: 200}
  });
  // 同一版本重复通知不重复拉取。
  await messageHandler({
    detail: {
      type: 'market_item_values_updated',
      marketValuesVersion: 200
    }
  });
  assert.equal(fetchCalls.length, 1);
  // 旧结构消息仍兼容：直接带上 marketItemValues。
  await messageHandler({
    detail: {
      type: 'market_item_values_updated',
      marketValuesVersion: 201,
      marketItemValues: {'/items/fireball': {0: 1234}}
    }
  });
  assert.equal(service.getMarketValue('/items/fireball', 0), 1234);
  assert.equal(service.marketValuesVersion, 201);
  assert.equal(dispatchedEvents.at(-1).detail.source, 'message');
  messageHandler({
    detail: {
      type: 'market_item_order_books_updated',
      marketItemOrderBooks: {itemHrid: '/items/fireball', marketValues: {0: 5678}}
    }
  });
  assert.equal(service.getMarketValue('/items/fireball', 0), 5678);
  assert.equal(dispatchedEvents.at(-1).detail.source, 'order_book');
  assert.equal(dispatchedEvents.length, 3);
});

test('市场指导价请求在途时合并连续版本，只保留最高目标版本', async () => {
  let messageHandler = null;
  const window = {
    addEventListener(name, handler) {
      if (name === 'mst:ws:message') messageHandler = handler;
    }
  };
  const requests = [];
  const fetch = (url) =>
    new Promise((resolve, reject) => {
      requests.push({url, resolve, reject});
    });
  const CONFIG = {MARKET_VALUES_URL: 'https://www.milkywayidle.com/game_data/market_values.json'};
  const service = vm.runInNewContext(
    `${readVmSource('src/common/market.js')}
        new MarketDataService({CONFIG, pageWindow: {}, DataHub: {lzDecompressUTF16() { return null; }}});`,
    {console, localStorage: {getItem: () => null}, window, fetch, CONFIG}
  );
  service.marketValuesVersion = 100;

  const first = messageHandler({
    detail: {type: 'market_item_values_updated', marketValuesVersion: 200}
  });
  const second = messageHandler({
    detail: {type: 'market_item_values_updated', marketValuesVersion: 201}
  });
  const third = messageHandler({
    detail: {type: 'market_item_values_updated', marketValuesVersion: 202}
  });
  assert.equal(first, second);
  assert.equal(second, third, '请求在途时后续版本消息共用同一个刷新人任务');
  assert.equal(requests.length, 1, '连续版本消息不能在第一个请求完成前并发下载');

  requests[0].resolve({
    ok: true,
    async json() {
      return {
        marketValuesVersion: 200,
        marketItemValues: {fireball: [
            0, 0, 2000
          ]}
      };
    }
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 2, '服务端仍返回旧版本时，只为期间到达的最高版本补一次请求');
  assert.match(requests[1].url, /\?v=202$/, '中间版本 201 应合并到最高目标 202');

  requests[1].resolve({
    ok: true,
    async json() {
      return {
        marketValuesVersion: 202,
        marketItemValues: {fireball: [
            0, 0, 2020
          ]}
      };
    }
  });
  await first;
  assert.equal(service.marketValuesVersion, 202);
  assert.equal(service.getMarketValue('/items/fireball', 2), 2020);
  assert.equal(requests.length, 2);
});

test('市场指导价单次返回旧版本或网络失败时有限重试，更新成功后广播', async () => {
  let messageHandler = null;
  const events = [];
  const window = {
    addEventListener(name, handler) {
      if (name === 'mst:ws:message') messageHandler = handler;
    },
    dispatchEvent(event) {
      events.push(event);
    }
  };
  class CustomEvent {
    constructor(type, options = {}) {
      this.type = type;
      this.detail = options.detail;
    }
  }
  let calls = 0;
  const url = 'https://www.milkywayidle.com/game_data/market_values.json';
  const fetch = async () => {
    calls += 1;
    const version = calls === 1 ? 199 : 200;
    return {
      ok: true,
      async json() {
        return {
          marketValuesVersion: version,
          marketItemValues: {fireball: [
              0, 0, version
            ]}
        };
      }
    };
  };
  const CONFIG = {MARKET_VALUES_URL: url, MARKET_VALUES_RETRY_DELAY_MS: 0, MARKET_VALUES_MAX_ATTEMPTS: 3};
  const service = vm.runInNewContext(
    `${readVmSource('src/common/market.js')}
        new MarketDataService({CONFIG, pageWindow: {}, DataHub: {lzDecompressUTF16() { return null; }}});`,
    {console: {warn() {}}, localStorage: {getItem: () => null}, window, fetch, CONFIG, CustomEvent}
  );
  service.marketValuesVersion = 100;
  await messageHandler({
    detail: {type: 'market_item_values_updated', marketValuesVersion: 200}
  });
  assert.equal(calls, 2, '服务端文件落后时应重试当前最高目标版本');
  assert.equal(service.marketValuesVersion, 200);
  assert.equal(service.getMarketValue('/items/fireball', 2), 200);
  assert.equal(events.length, 1, '只有成功更新后才广播行情变化');
  assert.equal(events[0].detail.source, 'fetch');

  const failedEvents = [];
  const failedWindow = {
    addEventListener(name, handler) {
      if (name === 'mst:ws:message') messageHandler = handler;
    },
    dispatchEvent(event) {
      failedEvents.push(event);
    }
  };
  let failedCalls = 0;
  const failedService = vm.runInNewContext(
    `${readVmSource('src/common/market.js')}
        new MarketDataService({CONFIG, pageWindow: {}, DataHub: {lzDecompressUTF16() { return null; }}});`,
    {
      console: {warn() {}},
      localStorage: {getItem: () => null},
      window: failedWindow,
      fetch: async () => {
        failedCalls += 1;
        throw new Error('network unavailable');
      },
      CONFIG,
      CustomEvent
    }
  );
  failedService.marketValuesVersion = 100;
  await messageHandler({
    detail: {type: 'market_item_values_updated', marketValuesVersion: 200}
  });
  assert.equal(failedCalls, 3, '网络失败最多尝试三次，不形成无限轮询');
  assert.equal(failedService.marketValuesVersion, 100);
  assert.equal(failedEvents.length, 0);
});

test('市场价格统一按有效正数取值，缺价哨兵 0/-1 不再透传', () => {
  const service = vm.runInNewContext(
    `${readVmSource('src/common/market.js')}
        new MarketDataService({pageWindow: {}, DataHub: {lzDecompressUTF16() { return null; }}});`,
    {console, localStorage: {getItem: () => null}, pageWindow: {}}
  );
  service.marketData = {
    '/items/sentinel_neg': {
      0: {a: -1, p: 200, b: 300}
    },
    '/items/sentinel_zero': {
      0: {a: 0, b: 400}
    },
    '/items/sentinel_all_missing': {
      0: {a: -1, p: -1, b: -1}
    },
    '/items/sentinel_ask_only': {
      0: {a: 120, p: 0, b: -1}
    }
  };

  // 负数哨兵不参与取值，回退到第一个有效正数侧。
  assert.equal(service.getPrice('/items/sentinel_neg', 0), 200);
  // 0 哨兵同样不参与，回退到有效买价。
  assert.equal(service.getPrice('/items/sentinel_zero', 0), 400);
  // 全缺时回落到官方市场价值（无即 0）。
  assert.equal(service.getPrice('/items/sentinel_all_missing', 0), 0);
  // 单侧有效时直接取该侧。
  assert.equal(service.getPrice('/items/sentinel_ask_only', 0), 120);
  // 金币恒为 1。
  assert.equal(service.getPrice('/items/coin', 0), 1);
});

test('构建开关只保留实际消费的 showLanguageToggle，并保留版本号 PACKAGE_VERSION', () => {
  const source = readSourceFile('src', 'common', 'build-flags.js');
  assert.match(source, /showLanguageToggle/);
  assert.match(source, /PACKAGE_VERSION/);
  assert.doesNotMatch(source, /BUILD_ENV|showDebugInfo|enableDevMenu|isDev:/);
});

test('角色数据服务延迟解析 utils：真实启动顺序（utils 晚于服务构造安装）下可正常调用', () => {
  const DataHub = {
    // raw 不含 characterItems，走 getCollectionValues(characterItemMap) 兜底分支。
    characterData: {raw: {}},
    getClientData() {
      return {levelExperienceTable: [
          0, 100, 250
        ]};
    },
    getGameState() {
      return {characterItemMap: {a: {itemHrid: '/items/a', count: 1, itemLocationHrid: '/item_locations/inventory'}}};
    }
  };
  const ctx = {DataHub};
  const context = {
    console,
    ctx,
    DataHub,
    window: {dispatchEvent() {}}
  };
  const service = vm.runInNewContext(
    `${readVmSource('src/common/data.js')}
        createCharacterDataService(ctx, DataHub);`,
    context
  );
  // 模拟 installRuntimeHelpers 在 installDataModule 之后挂载 utils；
  // 若服务构造时解构 utils，这里会读到 undefined 并导致 clampLevel 调用崩溃。
  ctx.utils = {
    clampLevel(value, min, max) {
      return Math.min(max, Math.max(min, Number(value) || min));
    },
    getCollectionValues(collection) {
      return Object.values(collection || {});
    },
    normalizeItemHrid(value) {
      const itemId = String(value || '')
        .replace(/^#/, '')
        .replace(/^\/items\//, '');
      return itemId ? '/items/' + itemId : '';
    }
  };
  assert.equal(service.getLevelExperience(1), 100);
  assert.equal(service.getLevelExperiencePercent(1, 100), 0);
  assert.equal(service.getLevelExperiencePercent(1, 250), 100);
  assert.equal(service.getCharacterItems().length, 1);
  // 房屋材料缺口等路径依赖 getInventoryCount（经 this.utils.normalizeItemHrid 匹配背包物品）。
  assert.equal(service.getInventoryCount('/items/a'), 1);
  assert.equal(service.getInventoryCount('/items/not_owned'), 0);
});

test('技能书列表按游戏的物品顺序排列：走技能书的 itemDetailMap.sortIndex，不用技能自身序号', () => {
  // 技能升级计算器的「添加技能」列表直接消费这个顺序，排序键必须与游戏物品列表一致。
  const abilityBookByAbilityHrid = new Map();
  Object.values(clientData.itemDetailMap).forEach((item) => {
    const abilityHrid = item?.abilityBookDetail?.abilityHrid;
    if (abilityHrid) abilityBookByAbilityHrid.set(abilityHrid, item);
  });
  const DataHub = {
    characterData: {raw: {}},
    clientData: {raw: clientData, indexes: {abilityBookByAbilityHrid}},
    getClientData() {
      return clientData;
    },
    getClientDataMap(key) {
      return clientData[key] || {};
    },
    getGameState() {
      return {};
    }
  };
  const ctx = {DataHub};
  const service = vm.runInNewContext(
    `${readVmSource('src/common/data.js')}
        createCharacterDataService(ctx, DataHub);`,
    {console, ctx, DataHub, window: {dispatchEvent() {}}}
  );
  const books = service.getAbilityBooks();
  assert.equal(books.length, abilityBookByAbilityHrid.size);
  for (let index = 1; index < books.length; index += 1) {
    assert.ok(
      Number(books[index - 1].book.sortIndex) <= Number(books[index].book.sortIndex),
      `第 ${index} 本 ${books[index].book.hrid} 的物品序号小于前一本 ${books[index - 1].book.hrid}`
    );
  }
  // 两个序号在 frenzy / elemental_affinity 上正好相反：技能序号把 frenzy 记成 44、elemental_affinity 记成 45，
  // 物品序号是 elemental_affinity(204) 在前、frenzy(205) 在后，列表必须跟物品序号走。
  assert.ok(
    Number(clientData.abilityDetailMap['/abilities/frenzy'].sortIndex) <
      Number(clientData.abilityDetailMap['/abilities/elemental_affinity'].sortIndex)
  );
  assert.deepEqual(
    [
      ...books
    ]
      .slice(42, 46)
      .map((entry) => entry.book.hrid),
    [
      '/items/berserk', '/items/elemental_affinity', '/items/frenzy', '/items/spike_shell'
    ]
  );
});

test('角色数据服务读取当前装配技能并按槽位排序', () => {
  // 以角色技能数据的 slotNumber（1..5）为装配依据：按槽位号排序、空槽位与未装配条目过滤。
  const DataHub = {
    characterData: {
      raw: {
        characterAbilities: [
          {
            abilityHrid: '/abilities/unslotted',
            level: 1,
            slotNumber: 0
          }, {abilityHrid: '/abilities/third', level: 1, slotNumber: 3}, {
            abilityHrid: '/abilities/first',
            level: 1,
            slotNumber: 1
          }, {abilityHrid: '/abilities/second', level: 1, slotNumber: 2}, {
            abilityHrid: '/abilities/sixth',
            level: 1,
            slotNumber: 6
          }
        ]
      }
    },
    getGameState() {
      return {};
    }
  };
  const ctx = {DataHub};
  const service = vm.runInNewContext(
    `${readVmSource('src/common/data.js')}
        createCharacterDataService(ctx, DataHub);`,
    {console, ctx, DataHub, window: {dispatchEvent() {}}}
  );
  ctx.utils = {
    getCollectionValues(collection) {
      if (Array.isArray(collection)) return collection;
      if (collection && typeof collection === 'object') return Object.values(collection);
      return [];
    }
  };
  assert.deepEqual(
    [
      ...service.getEquippedAbilityHrids()
    ],
    [
      '/abilities/first', '/abilities/second', '/abilities/third'
    ]
  );
});

test('角色数据服务无角色原包时从游戏状态读取已装配技能，无装配返回空', () => {
  const DataHub = {
    characterData: {raw: {}},
    getGameState() {
      return {characterAbilityMap: {'/abilities/only': {abilityHrid: '/abilities/only', level: 1, slotNumber: 1}}};
    }
  };
  const ctx = {DataHub};
  const service = vm.runInNewContext(
    `${readVmSource('src/common/data.js')}
        createCharacterDataService(ctx, DataHub);`,
    {console, ctx, DataHub, window: {dispatchEvent() {}}}
  );
  ctx.utils = {
    getCollectionValues(collection) {
      if (Array.isArray(collection)) return collection;
      if (collection && typeof collection === 'object') return Object.values(collection);
      return [];
    }
  };
  // raw 缺失时回退游戏状态中的技能装配。
  assert.deepEqual(
    [
      ...service.getEquippedAbilityHrids()
    ],
    [
      '/abilities/only'
    ]
  );
  // 只有未装备槽位或完全没有技能数据时都返回空数组。
  DataHub.getGameState = () => ({
    characterAbilityMap: {'/abilities/unslotted': {abilityHrid: '/abilities/unslotted', level: 1, slotNumber: 0}}
  });
  assert.deepEqual(
    [
      ...service.getEquippedAbilityHrids()
    ],
    []
  );
  DataHub.getGameState = () => ({});
  assert.deepEqual(
    [
      ...service.getEquippedAbilityHrids()
    ],
    []
  );
});
