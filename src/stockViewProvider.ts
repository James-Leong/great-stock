import * as vscode from 'vscode';
import { MongoClient, Db } from 'mongodb';
import * as logger from './logger';

export class StockViewProvider implements vscode.WebviewViewProvider {
  private _view?: vscode.WebviewView;
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private statusBarItem: vscode.StatusBarItem | null = null;
  // cached alignment setting
  private statusBarAlignment: vscode.StatusBarAlignment = vscode.StatusBarAlignment.Right;
  // store extension context to persist selection
  private context: vscode.ExtensionContext | null = null;
  // auto refresh state
  private refreshTimer: NodeJS.Timeout | null = null;
  private refreshIntervalSec: number = 15; // default; will read from config
  private selectedTicker: string | null = null;
  private selectedDetail: any | null = null;
  // internal unique identifier (sec_uiq_code) to use for database lookups and refresh
  private selectedSecUiq: string | null = null;

  /**
   * StockViewProvider manages the Stocks webview and the MongoDB connection used to fetch data.
   * @param extensionUri extension resource root used to resolve local resources for the webview
   * @param mongoUri initial MongoDB connection URI
   * @param context optional ExtensionContext used for workspaceState and SecretStorage access
   */
  constructor(private readonly extensionUri: vscode.Uri, private mongoUri: string, context?: vscode.ExtensionContext) {
    // don't connect immediately during activation; connect lazily when needed
    // create a status bar item to display selected stock price
    this.readStatusBarAlignmentFromConfig();
    this.ensureStatusBarItem();
    if (context) this.context = context;
    // restore persisted selection (if any) asynchronously
    setImmediate(() => this.restorePersistedSelection().catch(() => {}));
    // initialize refresh interval from configuration
    try {
      const cfg = vscode.workspace.getConfiguration('greatStock');
      const sec = cfg.get<number>('refreshIntervalSeconds');
      if (typeof sec === 'number' && isFinite(sec)) this.refreshIntervalSec = Math.max(0, sec);
    } catch {}
    this.startOrStopAutoRefresh();
    // listen configuration changes relevant to auto refresh
    try {
      const listener = vscode.workspace.onDidChangeConfiguration((e) => {
        const cfg = vscode.workspace.getConfiguration('greatStock');
        if (e.affectsConfiguration && e.affectsConfiguration('greatStock.refreshIntervalSeconds')) {
          const sec = cfg.get<number>('refreshIntervalSeconds');
          this.refreshIntervalSec = Math.max(0, Number(sec ?? 15));
          this.startOrStopAutoRefresh();
        }
        if (e.affectsConfiguration && e.affectsConfiguration('greatStock.statusBarAlignment')) {
          this.readStatusBarAlignmentFromConfig();
          this.recreateStatusBarItem();
          // refresh display text after alignment change
          if (this.selectedTicker && this.selectedDetail) {
            // if we have a selected stock, re-pull its latest price for a clean render
            this.refreshSelectedTickerPrice().catch(() => {
              this.updateStatusBarMessage(this.statusBarItem?.text || 'Stocks: —');
            });
          } else {
            this.updateStatusBarMessage(this.statusBarItem?.text || 'Stocks: —');
          }
        }
      });
      // store for disposal
      (this as any)._cfgListener = listener;
    } catch {}
  }

  /**
   * Update the MongoDB connection URI. Accepts either a string or a Promise that resolves to a string.
   * If the URI changes, existing client is closed and a new connection attempt is made.
   * @param newUri string | Promise<string>
   */
  public async updateMongoUri(newUri: string | Promise<string>) {
    const resolved = await Promise.resolve(newUri as any);
    if (resolved === this.mongoUri) return;
    this.mongoUri = resolved;
    // close previous client and reconnect
    if (this.client) {
      try { await this.client.close(); } catch (err) { logger.warn('error closing client', err); }
      this.client = null;
      this.db = null;
    }
    await this.connectMongo();
    // also trigger an immediate price refresh for selected ticker
    if (this.selectedTicker && this.selectedDetail) {
      try { await this.refreshSelectedTickerPrice(); } catch {}
    }
  }

  /**
   * Establish a MongoDB client and set the active database handle.
   * Throws if the client cannot connect.
   */
  private async connectMongo() {
    this.client = new MongoClient(this.mongoUri);
    await this.client.connect();
  const config = vscode.workspace.getConfiguration('greatStock');
  const dbName = config.get<string>('mongoDb') || 'great_stock';
    this.db = this.client.db(dbName);
  }
  /**
   * Ensure a DB connection is available. If not connected, attempt to connect and report errors.
   * Errors are caught and shown to the user via VS Code notifications to avoid throwing from UI handlers.
   */
  private async ensureConnected() {
    if (this.db) return;
    try {
      // redact credentials for logging
      const redacted = this.mongoUri.replace(/(mongodb:\/\/)([^@\/]+)@/, '$1***:***@');
      logger.info('[great-stock] Connecting to MongoDB with URI:', redacted);
      await this.connectMongo();
      logger.info('[great-stock] Successfully connected to MongoDB');
    } catch (err) {
      logger.error('[great-stock] 无法连接到 MongoDB', err);
      try { vscode.window.showErrorMessage('无法连接到 MongoDB: ' + ((err as any)?.message || String(err))); } catch {}
    }
  }

  /**
   * Called by VS Code to resolve and initialize the webview view. Sets up the HTML, message handlers
   * and initial UI state.
   */
  async resolveWebviewView(webviewView: vscode.WebviewView, context: vscode.WebviewViewResolveContext, _token: vscode.CancellationToken) {
  logger.debug('[great-stock] StockViewProvider.resolveWebviewView called');
    this._view = webviewView;
    
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri]
    };
    try {
      webviewView.webview.html = await this.getHtmlForWebview(webviewView.webview);
      logger.debug('[great-stock] Webview HTML set successfully');
    } catch (error) {
      logger.error('[great-stock] Error setting webview HTML:', error);
      webviewView.webview.html = this.getErrorHtml('Failed to load view');
    }

    webviewView.webview.onDidReceiveMessage(async (msg) => {
      // handle incoming messages from the webview
      try {
        if (msg.command === 'searchStocks') {
          const q = String(msg.query || '').trim();
          const stocks = await this.searchStocks(q);
          // echo back token and query so the webview can drop stale responses
          webviewView.webview.postMessage({ type: 'searchResults', data: stocks, token: msg.token, query: q });
          return;
        }

        if (msg.command === 'getSelected') {
          const payload: any = { ticker: this.selectedTicker, detail: this.selectedDetail };
          if (this.selectedDetail && (this.selectedDetail as any).sec_uiq_code) {
            try {
              const price = await this.getLatestPriceForSecUiq((this.selectedDetail as any).sec_uiq_code);
              payload.price = price;
            } catch {}
          }
          webviewView.webview.postMessage({ type: 'selectedStock', ...payload });
          return;
        }

        if (msg.command === 'selectStock') {
          // webview MUST send sec_uiq (唯一标识) when selecting; ticker is display-only
          const secUiq = msg.secUiq;
          const displayTicker = msg.ticker;
          if (!displayTicker) {
            this.updateStatusBarMessage((displayTicker || 'unknown') + ': missing ticker');
            return;
          }
          const detail = await this.getStockDetail(secUiq);
          if (detail && (detail as any).sec_uiq_code) {
            const price = await this.getLatestPriceForSecUiq(secUiq);
            try { await this.persistSelection(secUiq); } catch (e) { logger.warn('persistSelection failed', e); }
            this.selectedTicker = displayTicker || (detail as any).ticker_symbol || null;
            this.selectedSecUiq = secUiq;
            this.selectedDetail = detail;
            this.updateStatusBarWithPrice(this.selectedTicker || secUiq, price, detail);
            this.startOrStopAutoRefresh();
            // notify webview to show selected stock (include sec_uiq)
            webviewView.webview.postMessage({ type: 'selectedStock', ticker: this.selectedTicker, sec_uiq: secUiq, detail, price });
          } else {
            this.updateStatusBarMessage((displayTicker || secUiq) + ': no sec_uiq_code');
          }
          return;
        }
      } catch (error) {
  logger.error('[great-stock] Error handling message:', error);
        webviewView.webview.postMessage({ type: 'error', message: 'Failed to process request' });
        this.updateStatusBarMessage('error loading data');
      }
    });

    // Show view initially
    webviewView.show?.(true);
  }

  /**
   * Fuzzy search stocks by ticker or short name. Returns up to 50 matches.
   */
  private async searchStocks(query: string): Promise<any[]> {
    await this.ensureConnected();
    if (!this.db) return [];
    try {
      const col = this.db.collection('asset_info');
      if (!query) return [];
      // build case-insensitive contains regex; escape regex special chars
      // escape regex special chars
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Correct char class: /[.*+?^${}()|[\]\\]/ is equivalent to /[.*+?^${}()|[\]\]/; keep as double-escaped string
      const regex = new RegExp(escaped, 'i');
      const rows = await col.find(
        {
          asset_class: 'E',
          list_status_cd: 'L',
          $or: [
            { sec_uiq_code: { $regex: regex } },  // use indexed field for prefix search
            { sec_short_name: { $regex: regex } }
          ]
        },
        { projection: { _id: 0, sec_uiq_code: 1, ticker_symbol: 1, sec_short_name: 1 } }
      ).limit(10).toArray();
      return rows;
    } catch (err) {
      logger.error('searchStocks error', err);
      return [];
    }
  }

  /**
   * Fetch detailed asset information for a given ticker symbol. Returns null on error or not found.
   */
  private async getStockDetail(secUiq: string): Promise<any|null> {
    await this.ensureConnected();
    if (!this.db) return null;
    try {
      if (!secUiq) return null;
      const col = this.db.collection('asset_info');
      // Only lookup by the unique sec_uiq_code (exact match) — ticker_symbol is display-only
      const row = await col.findOne(
        { asset_class: 'E', sec_uiq_code: String(secUiq) },
        { projection: { _id: 0 } }
      );
      return row || null;
    } catch (err) {
      logger.error('getStockDetail error', err);
      return null;
    }
  }

  /**
   * Get the latest price row for a given sec_uiq_code (sorted by timestamp desc).
   */
  private async getLatestPriceForSecUiq(secUiq: string): Promise<any|null> {
    await this.ensureConnected();
    if (!this.db) return null;
    try {
      const col = this.db.collection('price_info');
      // try to find the latest price for this sec_uiq_code (sort by utc_timestamp descending)
      const row = await col.findOne(
        { sec_uiq_code: secUiq },
        { projection: { _id: 0 }, sort: { utc_timestamp: -1 } as any }
      );
      return row || null;
    } catch (err) {
      logger.error('getLatestPriceForSecUiq error', err);
      return null;
    }
  }

  /**
   * Dispose of the provider resources, closing DB connection and UI elements.
   */
  public async dispose() {
    if (this.client) {
      try { await this.client.close(); } catch (err) { logger.warn('dispose close error', err); }
      this.client = null;
      this.db = null;
    }
    try {
      this.statusBarItem?.dispose();
    } catch {}
    try {
      if (this.refreshTimer) { clearInterval(this.refreshTimer); this.refreshTimer = null; }
      const l = (this as any)._cfgListener; if (l && l.dispose) l.dispose();
    } catch {}
  }

  // ---------------------- persistence and commands ----------------------
  /**
   * Persist the selected ticker in workspaceState so it can be restored across sessions.
   */
  private async persistSelection(ticker: string) {
    try {
        if (this.context) {
        // persist the unique sec_uiq_code as the selection key
        await this.context.workspaceState.update('greatStock.selectedSecUiq', ticker);
      }
    } catch (err) {
      logger.warn('persistSelection error', err);
    }
  }

  /**
   * Select a security by its unique sec_uiq_code. displayTicker is optional and used only for UI text.
   */
  public async selectBySecUiq(secUiq: string, displayTicker?: string) {
    try {
      const detail = await this.getStockDetail(secUiq);
      if (detail && (detail as any).sec_uiq_code) {
        const price = await this.getLatestPriceForSecUiq(secUiq);
        await this.persistSelection(secUiq);
        this.selectedTicker = displayTicker || (detail as any).ticker_symbol || null;
        this.selectedSecUiq = secUiq;
        this.selectedDetail = detail;
        this.updateStatusBarWithPrice(this.selectedTicker || secUiq, price, detail);
        this.startOrStopAutoRefresh();
      } else {
        this.updateStatusBarMessage((displayTicker || secUiq) + ': no sec_uiq_code');
      }
    } catch (err) {
      logger.error('selectBySecUiq error', err);
      this.updateStatusBarMessage('error selecting ' + (displayTicker || secUiq));
    }
  }

  /**
   * Clear any persisted ticker selection and reset status bar display.
   */
  public async clearSelection() {
    try {
      if (this.context) {
        await this.context.workspaceState.update('greatStock.selectedTicker', undefined);
      }
      this.updateStatusBarMessage('Stocks: —');
      this.selectedTicker = null;
      this.selectedDetail = null;
      this.startOrStopAutoRefresh();
    } catch (err) {
      logger.warn('clearSelection error', err);
    }
  }

  /**
   * Attempt to restore a previously persisted ticker selection and refresh its displayed data.
   */
  private async restorePersistedSelection() {
    try {
      if (!this.context) return;
  const sec = this.context.workspaceState.get<string>('greatStock.selectedSecUiq');
      if (sec) {
        // try to refresh data for the stored sec_uiq but don't throw if fails
        try {
          await this.selectBySecUiq(sec);
        } catch (err) {
          logger.warn('restorePersistedSelection failed', err);
        }
      }
    } catch (err) {
      logger.warn('restorePersistedSelection error', err);
    }
  }

  // ---------------------- auto refresh helpers ----------------------
  private startOrStopAutoRefresh() {
    try {
      if (this.refreshTimer) { clearInterval(this.refreshTimer); this.refreshTimer = null; }
      if (!this.selectedTicker || !this.selectedDetail) return; // nothing to refresh
      if (!(this.refreshIntervalSec > 0)) return; // disabled
      const ms = Math.max(1000, Math.floor(this.refreshIntervalSec * 1000));
      this.refreshTimer = setInterval(() => {
    this.refreshSelectedTickerPrice().catch(err => logger.warn('auto refresh failed', err));
      }, ms);
      // do not keep the Node process alive solely for this timer (useful for tests)
      try { (this.refreshTimer as any)?.unref?.(); } catch {}
    } catch (err) {
      logger.warn('startOrStopAutoRefresh error', err);
    }
  }

  private async refreshSelectedTickerPrice() {
    if (!this.selectedTicker || !this.selectedDetail) return;
    try {
      const secUiq = this.selectedSecUiq || (this.selectedDetail as any).sec_uiq_code;
      if (!secUiq) return;
      const price = await this.getLatestPriceForSecUiq(secUiq);
      this.updateStatusBarWithPrice(this.selectedTicker, price, this.selectedDetail);
    } catch (err) {
      logger.warn('refreshSelectedTickerPrice error', err);
    }
  }

  /**
   * Return a small HTML document showing an error message for the webview.
   */
  private getErrorHtml(message: string) {
    return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
  <title>Stock Extension Error</title>
  <style>
    body { font-family: sans-serif; padding: 20px; color: #f14c4c; }
  </style>
</head>
<body>
  <h3>Error</h3>
  <p>${message}</p>
</body>
</html>`;
  }

  /**
   * Build and return the HTML for the webview UI. Uses a nonce for the inline script.
   */
  private async getHtmlForWebview(webview: vscode.Webview) {
    // We load the HTML from resources/stockView.html to keep the TS lean and the HTML maintainable.
    // The template accepts two placeholders:
    //  - {{nonce}}: injected here for the inline script tag
    //  - {{cspSource}}: replaced by webview.cspSource for img/style CSP allowances
    const nonce = Date.now().toString();
    try {
      const fs = await import('fs/promises');
      const path = await import('path');
      const htmlPath = path.join(this.extensionUri.fsPath, 'resources', 'stockView.html');
      let html = await fs.readFile(htmlPath, 'utf8');
      html = html.replace(/\{\{nonce\}\}/g, nonce)
                 .replace(/\{\{cspSource\}\}/g, webview.cspSource);
      return html;
    } catch (e) {
      console.error('[great-stock] Failed to load stockView.html, fallback to error page:', e);
      return this.getErrorHtml('Failed to load view');
    }
  }

  /**
   * Update the status bar with the latest price and metadata for the given ticker.
   * If priceRow is null, a 'no data' message is shown.
   */
  private updateStatusBarWithPrice(ticker: string, priceRow: any|null, detail: any|null) {
    try {
      this.ensureStatusBarItem();
      const sbi = this.statusBarItem;
      if (!sbi) return;
      if (!priceRow) {
        sbi.text = `${ticker}: 无行情数据`;
        sbi.tooltip = '';
        sbi.show();
        // also notify webview if visible
        this._view?.webview.postMessage({ type: 'selectedStock', ticker, detail, price: null });
        return;
      }
      // prefer the fields from your sample: close_price, chg, chg_pct, local_date/local_time, utc_timestamp
      const close = (priceRow.close_price ?? priceRow.close ?? null);
      const chg = (priceRow.chg ?? priceRow.change ?? null);
      const chgPct = (priceRow.chg_pct ?? priceRow.change_pct ?? null);
      const localDate = priceRow.local_date ?? '';
      const localTime = priceRow.local_time ?? '';
      const utc = priceRow.utc_timestamp ?? null;
      const name = (detail && (detail.sec_short_name || detail.name)) ? (detail.sec_short_name || detail.name) : '';

      // format change arrow
      let changeStr = '';
      if (typeof chg === 'number') {
        const arrow = chg > 0 ? '▲' : (chg < 0 ? '▼' : '');
        changeStr = `${arrow}${Math.abs(chg)}`;
      }
      let pctStr = '';
      if (typeof chgPct === 'number') {
        pctStr = ` (${(chgPct * 100).toFixed(2)}%)`;
      }

      const priceStr = (typeof close === 'number') ? close : '';
      const timeStr = localDate || localTime ? `${localDate} ${localTime}`.trim() : (utc ? `UTC ${utc}` : '');

      const text = `${ticker} ${name} ${priceStr} ${changeStr}${pctStr}`.trim();
      sbi.text = text || `${ticker}: 无行情数据`;
      sbi.tooltip = `更新时间: ${timeStr}`;
      sbi.show();
  logger.debug('[great-stock] statusBar updated:', sbi.text);
      // notify webview selection update if visible
      this._view?.webview.postMessage({ type: 'selectedStock', ticker, detail, price: priceRow });
    } catch (err) {
      logger.error('updateStatusBarWithPrice error', err);
    }
  }

  /**
   * Set a simple text message on the status bar item (creates it if missing).
   */
  private updateStatusBarMessage(message: string) {
    try {
      this.ensureStatusBarItem();
      const sbi = this.statusBarItem;
      if (!sbi) return;
      sbi.text = message;
      sbi.show();
      logger.debug('[great-stock] statusBar message:', message);
    } catch (err) {}
  }

  // ---------------------- status bar helpers ----------------------
  private readStatusBarAlignmentFromConfig() {
    try {
      const cfg = vscode.workspace.getConfiguration('greatStock');
      const val = (cfg.get<string>('statusBarAlignment') || 'right').toLowerCase();
      this.statusBarAlignment = val === 'left' ? vscode.StatusBarAlignment.Left : vscode.StatusBarAlignment.Right;
  logger.debug('[great-stock] status bar alignment set to', val);
    } catch {
      this.statusBarAlignment = vscode.StatusBarAlignment.Right;
    }
  }

  private ensureStatusBarItem() {
    if (this.statusBarItem) return;
    try {
      const priority = this.getStatusBarPriority();
      this.statusBarItem = vscode.window.createStatusBarItem(this.statusBarAlignment, priority);
      this.statusBarItem.text = 'Stocks: —';
      this.statusBarItem.show();
  logger.debug('[great-stock] created statusBarItem on', this.statusBarAlignment === vscode.StatusBarAlignment.Left ? 'left' : 'right', 'priority=', priority);
    } catch (err) {
      this.statusBarItem = null;
    }
  }

  private recreateStatusBarItem() {
    try { this.statusBarItem?.dispose(); } catch {}
    this.statusBarItem = null;
    this.ensureStatusBarItem();
  }

  private getStatusBarPriority(): number {
    // Higher value => more to the left on its side.
    // We want to be near the center boundary:
    // - On Right side: use a HIGH positive to move leftwards (toward center)
    // - On Left side: use a LOW/negative to move rightwards (toward center)
    return this.statusBarAlignment === vscode.StatusBarAlignment.Left ? -10000 : 10000;
  }
}
