const assert = require('assert');
const Module = require('module');
const { test, beforeEach, afterEach } = require('node:test');

// --- Simple require mocks (no external deps) ---
const originalLoad = Module._load;
const registry = new Map();
function mockRequire(id, impl) { registry.set(id, impl); }
function stopAll() { registry.clear(); }
Module._load = function(request, parent, isMain) {
  if (registry.has(request)) return registry.get(request);
  return originalLoad.apply(this, arguments);
};

// --- Mocks ---
function createVscodeMock() {
  const statusBarItem = { text: '', tooltip: '', showCalled: 0, show() { this.showCalled++; }, dispose() {} };
  return {
    window: {
      createStatusBarItem: () => statusBarItem
    },
    workspace: {
      getConfiguration: () => ({ get: () => undefined }),
      onDidChangeConfiguration: () => ({ dispose() {} })
    },
    StatusBarAlignment: { Right: 1 },
    Uri: { parse: (s) => ({ toString: () => String(s) }) },
    _statusBarItem: statusBarItem
  };
}

function createMongoMock() {
  class FakeClient {
    constructor(uri) { this.uri = uri; this._db = null; }
    async connect() { return; }
    db(name) { return this._db || (this._db = new FakeDb(name)); }
    async close() { return; }
  }
  class FakeDb {
    constructor(name) { this.name = name; this._col = new FakeCollection(); }
    collection(name) { return this._col; }
  }
  class FakeCollection {
    constructor() { this.lastFindArgs = null; this.lastLimit = null; this.findOneHandler = async () => null; }
    find(filter, options) {
      this.lastFindArgs = { filter, options };
      const self = this;
      return {
        limit(n) { self.lastLimit = n; return { toArray: async () => [] }; }
      };
    }
    async findOne(query, options) { return this.findOneHandler(query, options); }
  }
  return { MongoClient: FakeClient, Db: FakeDb, _FakeCollection: FakeCollection };
}

let vscodeMock, mongoMock, StockViewProvider;
let providerInstances = [];

beforeEach(() => {
  stopAll();
  vscodeMock = createVscodeMock();
  mongoMock = createMongoMock();
  mockRequire('vscode', vscodeMock);
  mockRequire('mongodb', mongoMock);
  ({ StockViewProvider } = require('../out/stockViewProvider'));
});

afterEach(() => {
  stopAll();
  // dispose any created providers to clear timers
  return Promise.all(providerInstances.map(p => p.dispose?.())).then(() => { providerInstances = []; });
});

test('searchStocks builds regex filter and limits results', async () => {
  const ctx = { workspaceState: { get: () => undefined, update: async () => {} }, secrets: { get: async () => undefined, store: async () => {} } };
  const provider = new StockViewProvider({} /* extensionUri */, 'mongodb://localhost:27017', ctx);
  providerInstances.push(provider);
  // disable auto refresh for tests
  provider["refreshIntervalSec"] = 0;
  // inject fake db
  const fakeDb = new mongoMock.Db('great_stock');
  provider.db = fakeDb;
  const col = fakeDb.collection('asset_info');

  await provider.searchStocks('TS*X');
  assert.ok(col.lastFindArgs && typeof col.lastFindArgs === 'object');
  const { filter, options } = col.lastFindArgs;
  assert.strictEqual(filter.asset_class, 'E');
  assert.strictEqual(filter.list_status_cd, 'L');
  assert.ok(filter.$or);
  const re1 = filter.$or[0].sec_uiq_code.$regex;
  assert.ok(re1 instanceof RegExp);
  assert.ok(re1.flags.includes('i'));
  // the '*' is escaped in the regex source
  assert.ok(re1.source.includes('TS\\*X'));
  assert.ok(options && options.projection);
  assert.strictEqual(col.lastLimit, 10);
});

test('updateStatusBarWithPrice formats text and tooltip', () => {
  const ctx = { workspaceState: { get: () => undefined, update: async () => {} } };
  const provider = new StockViewProvider({} /* extensionUri */, 'mongodb://localhost:27017', ctx);
  providerInstances.push(provider);
  provider["refreshIntervalSec"] = 0;
  // Use the status bar created by mock vscode
  provider.statusBarItem = vscodeMock._statusBarItem;

  provider.updateStatusBarWithPrice('ABC', { close_price: 12.34, chg: -0.56, chg_pct: -0.045, utc_timestamp: '2024-01-01T00:00:00Z' }, { sec_short_name: '示例' });
  assert.ok(vscodeMock._statusBarItem.text.includes('ABC 示例 12.34'));
  assert.ok(vscodeMock._statusBarItem.text.includes('▼0.56'));
  assert.ok(vscodeMock._statusBarItem.text.includes('(-4.50%)'));
  assert.ok(vscodeMock._statusBarItem.showCalled > 0);
});

test('Sets selection, persists and updates status bar', async () => {
  let persisted = undefined;
  const ctx = { workspaceState: { get: () => undefined, update: async (k, v) => { if (k === 'greatStock.selectedSecUiq') persisted = v; } } };
  const provider = new StockViewProvider({} /* extensionUri */, 'mongodb://localhost:27017', ctx);
  providerInstances.push(provider);
  provider["refreshIntervalSec"] = 0;
  provider.statusBarItem = vscodeMock._statusBarItem;

  // stub detail and price fetchers (detail must include ticker_symbol if we want display ticker)
  provider.getStockDetail = async () => ({ sec_uiq_code: 'UQ1', sec_short_name: '名称', ticker_symbol: 'ZZZ' });
  provider.getLatestPriceForSecUiq = async () => ({ close_price: 10, chg: 1, chg_pct: 0.1, utc_timestamp: 'x' });

  // use the new API: select by sec_uiq and provide display ticker
  await provider.selectBySecUiq('UQ1', 'ZZZ');
  assert.strictEqual(provider.selectedTicker, 'ZZZ');
  // persisted value should be the sec_uiq
  assert.strictEqual(persisted, 'UQ1');
  assert.ok(vscodeMock._statusBarItem.text.includes('ZZZ 名称 10'));
});
