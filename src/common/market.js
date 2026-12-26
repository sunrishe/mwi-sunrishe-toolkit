// market-data-service
const MARKET_DATA_REFRESH_INTERVAL_MS = 60 * 1000;
const MARKET_DATA_REQUEST_TIMEOUT_MS = 20 * 1000;
const MARKET_VALUES_MAX_ATTEMPTS = 3;
const MARKET_VALUES_RETRY_DELAY_MS = 75 * 1000;
const MARKET_VALUES_UPDATED_EVENT = 'mst:market:values-updated';

export class MarketDataService {
  constructor(ctx) {
    this.ctx = ctx;
    this.marketData = {};
    this.marketTimestamp = 0;
    this.marketLoadPromise = null;
    this.marketLoadStartedAt = 0;
    this.marketLoadSnapshot = null;
    this.marketLoadError = null;
    // 官方市场价值（市场指导价）：0814 更新后游戏在 localStorage 维护，
    // 挂单与最近成交都缺失时用它兜底，避免完全缺价物品按 0 估值。
    this.marketItemValues = {};
    this.marketValuesVersion = 0;
    this.marketValuesRefreshPromise = null;
    this.marketValuesRefreshRequested = false;
    this.marketValuesRefreshTargetVersion = 0;
    this.marketValuesRefreshForce = false;
    this.marketMessageHandler = (event) => this.applyMarketMessage(event.detail);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('mst:ws:message', this.marketMessageHandler);
    }
  }

  load() {
    this.loadMarketItemValues();
    if (this.marketLoadPromise) return this.marketLoadPromise;
    const now = Date.now();
    const elapsed = now - this.marketLoadStartedAt;
    // 行情只在用户打开依赖它的功能时按需读取；同页 60 秒内复用本次结果，
    // 避免连续打开多个计算器时反复下载同一份静态行情。
    if (this.marketLoadStartedAt && elapsed >= 0 && elapsed < MARKET_DATA_REFRESH_INTERVAL_MS) {
      if (this.marketLoadError) return Promise.reject(this.marketLoadError);
      if (this.marketLoadSnapshot) return Promise.resolve(this.marketLoadSnapshot);
    }
    this.marketLoadStartedAt = now;
    this.marketLoadError = null;
    const promise = this._loadMarketData()
      .then((data) => {
        this.marketLoadSnapshot = data;
        return data;
      })
      .catch((error) => {
        this.marketLoadError = error;
        throw error;
      })
      .finally(() => {
        if (this.marketLoadPromise === promise) this.marketLoadPromise = null;
      });
    this.marketLoadPromise = promise;
    return promise;
  }

  async _loadMarketData() {
    // 当前入口的官方行情是评分与计算器唯一实时来源。缓存只用于请求失败兜底：
    // 第三方缓存可能保留官方已下架的旧报价（例如某物品订单簿整行仍存在），
    // 若优先读取会让装备资产估值继续命中过期挂单，和 MWITools 自身的新请求结果不一致。
    try {
      const data = await this._fetchMarketData();
      this._writeCache(data);
      this._applyMarketData(data);
      return data;
    } catch (error) {
      const cached = this._readCache() || this._readMWIToolsMarketData();
      if (cached) {
        this._applyMarketData(cached);
        return cached;
      }
      throw error;
    }
  }

  getPrice(itemHrid, level = 0) {
    if (itemHrid === '/items/coin') return 1;
    const row = this.marketData?.[itemHrid]?.[String(level)];
    // a/p/b 分别对应左一、最近成交、右一；缺价哨兵（0/-1）透传会导致负数或零价，
    // 统一取第一个有效正数侧，全缺时回退官方市场价值。
    const price =
      [
        row?.a, row?.p, row?.b
      ]
        .map(Number)
        .find((value) => Number.isFinite(value) && value > 0) || 0;
    return price || this.getMarketValue(itemHrid, level);
  }

  getMarketRow(itemHrid, level = 0) {
    return this.marketData?.[itemHrid]?.[String(level)] || null;
  }

  getMarketValue(itemHrid, level = 0) {
    const itemValues = this.marketItemValues?.[itemHrid];
    if (!itemValues) return 0;
    const value = Number(itemValues[level] ?? itemValues[String(level)] ?? 0);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  // 与游戏的 market_item_values_updated / market_item_order_books_updated 同步：
  // 房屋与技能使用实时指导价，装备估值快照仍由 BuildScoreService 单独冻结。
  // 游戏的消息只带版本号，收到后从当前入口域名自己的 market_values.json 拉取；
  // 旧式消息若直接附带完整 marketItemValues 也兼容。
  applyMarketMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'market_item_values_updated') {
      const version = Number(message.marketValuesVersion) || 0;
      if (message.marketItemValues && typeof message.marketItemValues === 'object') {
        this.marketItemValues = message.marketItemValues;
        if (version > 0) this.marketValuesVersion = version;
        this._notifyMarketValuesUpdated('message');
        return;
      }
      if (version > this.marketValuesVersion || message.force) {
        return this.refreshMarketItemValues(version, Boolean(message.force));
      }
      return;
    }
    if (message.type !== 'market_item_order_books_updated') return;
    const orderBookPayload = message.marketItemOrderBooks ?? message;
    const itemHrid = orderBookPayload?.itemHrid;
    if (!itemHrid || !orderBookPayload.marketValues) return;
    this.marketItemValues[itemHrid] = {
      ...(this.marketItemValues[itemHrid] || {}),
      ...orderBookPayload.marketValues
    };
    this._notifyMarketValuesUpdated('order_book');
  }

  // 游戏新版用紧凑数组发布指导价：{itemId: [level0, level1, ...]}。
  // 仅在值 > 0 时保留，并展开成 MST 内部使用的 {'/items/id': {level: value}}。
  _expandMarketItemValuesWire(payload) {
    const rawValues = payload?.marketItemValues;
    if (!rawValues || typeof rawValues !== 'object' || Array.isArray(rawValues)) return {};
    const expanded = {};
    for (const [
      rawHrid, rawEntry
    ] of Object.entries(rawValues)) {
      if (!rawHrid) continue;
      const itemHrid = rawHrid.startsWith('/items/') ? rawHrid : `/items/${rawHrid}`;
      const levels = {};
      if (Array.isArray(rawEntry)) {
        rawEntry.forEach((rawValue, level) => {
          const value = Number(rawValue);
          if (Number.isFinite(value) && value > 0) levels[String(level)] = value;
        });
      } else if (rawEntry && typeof rawEntry === 'object') {
        for (const [
          level, rawValue
        ] of Object.entries(rawEntry)) {
          const value = Number(rawValue);
          if (Number.isFinite(value) && value > 0) levels[level] = value;
        }
      }
      if (Object.keys(levels).length) expanded[itemHrid] = levels;
    }
    return expanded;
  }

  refreshMarketItemValues(version = 0, force = false) {
    this.marketValuesRefreshTargetVersion = Math.max(
      this.marketValuesRefreshTargetVersion,
      Math.max(0, Number(version) || 0)
    );
    this.marketValuesRefreshForce = this.marketValuesRefreshForce || Boolean(force);
    this.marketValuesRefreshRequested = true;
    if (this.marketValuesRefreshPromise) return this.marketValuesRefreshPromise;
    const promise = this._drainMarketItemValuesRefreshes().finally(() => {
      if (this.marketValuesRefreshPromise === promise) this.marketValuesRefreshPromise = null;
    });
    this.marketValuesRefreshPromise = promise;
    return promise;
  }

  // 新版本消息在请求期间到达时不并发下载：只记录最高目标版本，当前请求结束后再按需补一次。
  async _drainMarketItemValuesRefreshes() {
    let changed = false;
    while (this.marketValuesRefreshRequested) {
      const version = this.marketValuesRefreshTargetVersion;
      const force = this.marketValuesRefreshForce;
      this.marketValuesRefreshTargetVersion = 0;
      this.marketValuesRefreshForce = false;
      this.marketValuesRefreshRequested = false;
      if (!force && version > 0 && version <= this.marketValuesVersion) continue;
      let attempts = 0;
      while (true) {
        try {
          if (await this._fetchMarketItemValues(version, force)) changed = true;
          break;
        } catch (error) {
          attempts += 1;
          console.warn('[MST] 获取官方市场价值失败:', error);
          // 新消息已经带来更高目标时直接交给外层循环，避免继续重试过期版本。
          if (this.marketValuesRefreshRequested || attempts >= this._getMarketValuesMaxAttempts()) break;
          await this._waitForMarketValuesRetry();
          if (this.marketValuesRefreshRequested) break;
        }
      }
    }
    return changed;
  }

  async _fetchMarketItemValues(version = 0, force = false) {
    const {CONFIG} = this.ctx;
    const baseUrl = CONFIG?.MARKET_VALUES_URL;
    if (!baseUrl) return false;
    const url = Number(version) > 0 ? `${baseUrl}?v=${encodeURIComponent(version)}` : baseUrl;
    const payload = await this._fetchJson(url);
    const payloadVersion = Number(payload?.marketValuesVersion) || 0;
    if (payloadVersion > 0 && payloadVersion < version) {
      throw new Error(`market values version ${payloadVersion} behind announced ${version}`);
    }
    if (!force && payloadVersion > 0 && payloadVersion <= this.marketValuesVersion) return false;
    const expanded = this._expandMarketItemValuesWire(payload);
    if (!Object.keys(expanded).length) return false;
    this.marketItemValues = expanded;
    this.marketValuesVersion = payloadVersion || this.marketValuesVersion;
    this._notifyMarketValuesUpdated('fetch');
    return true;
  }

  _getMarketValuesMaxAttempts() {
    const configured = Number(this.ctx.CONFIG?.MARKET_VALUES_MAX_ATTEMPTS);
    return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : MARKET_VALUES_MAX_ATTEMPTS;
  }

  _getMarketValuesRetryDelay() {
    const configured = Number(this.ctx.CONFIG?.MARKET_VALUES_RETRY_DELAY_MS);
    return Number.isFinite(configured) && configured >= 0 ? configured : MARKET_VALUES_RETRY_DELAY_MS;
  }

  _waitForMarketValuesRetry() {
    const delay = this._getMarketValuesRetryDelay();
    return delay > 0 ? new Promise((resolve) => setTimeout(resolve, delay)) : Promise.resolve();
  }

  _notifyMarketValuesUpdated(source) {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    const EventConstructor =
      typeof CustomEvent === 'function'
        ? CustomEvent
        : typeof this.ctx.pageWindow?.CustomEvent === 'function'
          ? this.ctx.pageWindow.CustomEvent
          : null;
    if (!EventConstructor) return;
    try {
      window.dispatchEvent(
        new EventConstructor(MARKET_VALUES_UPDATED_EVENT, {
          detail: {
            source,
            version: this.marketValuesVersion
          }
        })
      );
    } catch {}
  }

  loadMarketItemValues() {
    const {pageWindow} = this.ctx;
    try {
      // 优先读游戏官方缓存工具，与 initClientData 的读取方式保持一致。
      // getMarketItemValues 是 localStorageUtil 的实例方法，内部依赖 this.safeGetItem/this.Keys，
      // 必须按方法调用保留 this；以裸函数方式调用会因 this 丢失抛错并误走本地缓存降级。
      const localStorageUtil = pageWindow?.localStorageUtil;
      if (typeof localStorageUtil?.getMarketItemValues === 'function') {
        try {
          const parsed = localStorageUtil.getMarketItemValues();
          if (parsed?.marketItemValues) {
            this.marketItemValues = parsed.marketItemValues;
            this.marketValuesVersion = Number(parsed.marketValuesVersion) || this.marketValuesVersion;
            return;
          }
        } catch (error) {
          // 仍有极小概率在游戏启动早期未就绪时抛错，此时降级读本地缓存，避免着装评分漏掉官方指导价。
          console.warn('[MST] 官方市场价值接口未就绪，改用本地缓存:', error);
        }
      }
      const raw = localStorage.getItem('marketItemValues');
      const parsed = this._parseMarketItemValues(raw);
      if (parsed?.marketItemValues) {
        this.marketItemValues = parsed.marketItemValues;
        this.marketValuesVersion = Number(parsed.marketValuesVersion) || this.marketValuesVersion;
      }
    } catch (error) {
      console.warn('[MST] 读取官方市场价值失败:', error);
    }
  }

  _parseMarketItemValues(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const tryParse = (json) => {
      if (!json || typeof json !== 'string') return null;
      try {
        const parsed = JSON.parse(json);
        return parsed?.marketItemValues ? parsed : null;
      } catch {
        return null;
      }
    };
    // 游戏以 LZString UTF16 压缩写入，个别环境可能未压缩，两种都试。
    return tryParse(this.ctx.DataHub?.lzDecompressUTF16?.(raw)) || tryParse(raw) || null;
  }

  getUpdatedText() {
    const {utils, i18n} = this.ctx;
    return this.marketTimestamp ? utils.formatMarketTime(this.marketTimestamp) : i18n.t('marketNoData');
  }

  _readMWIToolsMarketData() {
    const {STORAGE_KEYS} = this.ctx;
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.MWITOOLS_MARKET_CACHE);
      if (!raw) return null;
      const fetchTimestamp = localStorage.getItem(STORAGE_KEYS.MWITOOLS_MARKET_TIMESTAMP);
      if (!this._isFetchFresh(fetchTimestamp)) return null;
      const data = JSON.parse(raw);
      return data?.marketData ? data : null;
    } catch {
      return null;
    }
  }

  _readCache() {
    const {STORAGE_KEYS} = this.ctx;
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.MARKET_CACHE);
      if (!raw) return null;
      const fetchTimestamp = localStorage.getItem(STORAGE_KEYS.MARKET_CACHE_TIMESTAMP);
      if (!this._isFetchFresh(fetchTimestamp)) return null;
      const data = JSON.parse(raw);
      if (!data?.marketData) return null;
      return data;
    } catch {
      return null;
    }
  }

  _getMarketTimestamp(data) {
    return Number(data?.timestamp || data?.t || 0) || 0;
  }

  _isFetchFresh(fetchTimestamp) {
    const {CONFIG} = this.ctx;
    const timestamp = Number(fetchTimestamp || 0) || 0;
    if (!timestamp) return false;
    const age = Date.now() - timestamp;
    // 本地时间倒退时不信任缓存，避免旧市场数据长期停留。
    return age >= 0 && age <= CONFIG.MARKET_CACHE_TTL;
  }

  _writeCache(data) {
    const {STORAGE_KEYS} = this.ctx;
    try {
      localStorage.setItem(STORAGE_KEYS.MARKET_CACHE, JSON.stringify(data));
      localStorage.setItem(STORAGE_KEYS.MARKET_CACHE_TIMESTAMP, String(Date.now()));
    } catch (error) {
      console.warn('[HCCP] 保存市场缓存失败:', error);
    }
  }

  async _fetchMarketData() {
    return this._fetchJson(this.ctx.CONFIG.MARKET_URL);
  }

  async _fetchJson(url) {
    const {GmApi} = this.ctx;
    const request = GmApi?.xmlHttpRequestApi();

    if (!request) {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer =
        controller && typeof setTimeout === 'function'
          ? setTimeout(() => controller.abort(), MARKET_DATA_REQUEST_TIMEOUT_MS)
          : null;
      try {
        const response = await fetch(url, {cache: 'no-store', signal: controller?.signal});
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.json();
      } catch (error) {
        if (error?.name === 'AbortError') throw new Error('timeout');
        throw error;
      } finally {
        if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
      }
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        callback(value);
      };
      const handleResponse = (response) => {
        let parsed;
        try {
          parsed = JSON.parse(response.responseText);
        } catch (error) {
          finish(reject, error);
          return;
        }
        finish(resolve, parsed);
      };
      const result = GmApi.xmlHttpRequest({
        method: 'GET',
        url,
        headers: {'Content-Type': 'application/json'},
        timeout: MARKET_DATA_REQUEST_TIMEOUT_MS,
        onload: handleResponse,
        onerror: (error) => finish(reject, error),
        ontimeout: () => finish(reject, new Error('timeout'))
      });
      if (result?.then) {
        result.then(handleResponse).catch((error) => finish(reject, error));
      }
    });
  }

  _applyMarketData(data) {
    this.marketData = data?.marketData || {};
    this.marketTimestamp = this._getMarketTimestamp(data);
  }
}
