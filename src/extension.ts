import * as vscode from 'vscode';
import { StockViewProvider } from './stockViewProvider';
import * as logger from './logger';

export async function activate(context: vscode.ExtensionContext) {
  // initialize logger channel
  logger.initLogger(context);
  logger.info('[great-stock] Extension is being activated');
  const cfg = vscode.workspace.getConfiguration('greatStock');

  /**
   * Clear any plaintext mongoPassword found in workspace, workspaceFolder or global settings.
   * This attempts to remove sensitive data after it has been migrated to SecretStorage.
   */
  async function clearPlaintextPasswordFromConfig() {
    try {
      const inspect = cfg.inspect<string>('mongoPassword');
      if (inspect) {
        if (inspect.workspaceValue !== undefined) await cfg.update('mongoPassword', '', vscode.ConfigurationTarget.Workspace);
        else if (inspect.workspaceFolderValue !== undefined) await cfg.update('mongoPassword', '', vscode.ConfigurationTarget.WorkspaceFolder);
        else if (inspect.globalValue !== undefined) await cfg.update('mongoPassword', '', vscode.ConfigurationTarget.Global);
      }
    } catch (err) {
      logger.warn('Failed to clear plaintext mongoPassword from configuration', err);
    }
  }

  /**
   * Build a MongoDB connection URI. Priority:
  * 1. `greatStock.mongoUri` if present
   * 2. Compose from host/port/db/user/password/options
   * Password is read from SecretStorage first, then from config if not present.
   */
  async function buildMongoUriFromParts(): Promise<string> {
    const host = cfg.get<string>('mongoHost') || 'localhost';
    const port = cfg.get<number>('mongoPort') || 27017;
    const db = cfg.get<string>('mongoDb') || 'vscode_stock';
    const user = cfg.get<string>('mongoUser') || '';
    const opts = cfg.get<string>('mongoOptions') || '';

    const uriFromSettings = cfg.get<string>('mongoUri') || '';
    if (uriFromSettings) return uriFromSettings;

  // Try to read password from SecretStorage first
  let secretPass: string | undefined;
  try { secretPass = await context.secrets.get('greatStock.mongoPassword'); } catch (err) { logger.warn('SecretStorage read error', err); }

    const passFromConfig = cfg.get<string>('mongoPassword') || '';

    // Offer migration if password present in config but not in SecretStorage
    if (!secretPass && passFromConfig) {
      const migrate = await vscode.window.showInformationMessage('Detected MongoDB password in settings. Move it to secure SecretStorage?', 'Yes', 'No');
      if (migrate === 'Yes') {
        try {
          await context.secrets.store('greatStock.mongoPassword', passFromConfig);
          // clear the config value where it was set
          await clearPlaintextPasswordFromConfig();
          secretPass = passFromConfig;
          vscode.window.showInformationMessage('MongoDB password moved to SecretStorage');
        } catch (err) {
          logger.warn('Failed migrating secret', err);
        }
      }
    }

    const pass = secretPass || passFromConfig || '';
    const cred = user ? encodeURIComponent(user) + (pass ? ':' + encodeURIComponent(pass) : '') + '@' : '';
    const suffix = opts ? ('/' + db + opts) : ('/' + db);
    return 'mongodb://' + cred + host + ':' + port + suffix;
  }

  const provider = new StockViewProvider(context.extensionUri, await buildMongoUriFromParts(), context);
  try {
    const disposable = vscode.window.registerWebviewViewProvider('stockView', provider);
    context.subscriptions.push(disposable);
    logger.info('[great-stock] registered webview view provider for "stockView"');
  } catch (err) {
    logger.error('[great-stock] failed to register webview view provider', err);
  }

  // listen for configuration changes and update provider's mongoUri
  const cfgListener = vscode.workspace.onDidChangeConfiguration(async (e) => {
  const keys = ['greatStock.mongoUri','greatStock.mongoHost','greatStock.mongoPort','greatStock.mongoDb','greatStock.mongoUser','greatStock.mongoPassword','greatStock.mongoOptions'];
    if (keys.some(k => e.affectsConfiguration && e.affectsConfiguration(k))) {
      try {
        const newUri = await buildMongoUriFromParts();
        try {
          await (provider as any).updateMongoUri(newUri);
        } catch (err) {
          logger.error('Failed to update mongoUri', err);
        }
      } catch (err) {
        logger.error('Failed to rebuild mongoUri after config change', err);
      }
    }
  });
  context.subscriptions.push(cfgListener);

  // ensure provider is disposed on extension deactivation
  context.subscriptions.push({ dispose: () => { try { (provider as any).dispose(); } catch {} } });

  // allow user to set a temporary mongo URI via input box (will also update provider)
  context.subscriptions.push(
  vscode.commands.registerCommand('great-stock.setMongoUri', async () => {
      const defaultUri = await buildMongoUriFromParts();
      const input = await vscode.window.showInputBox({ prompt: 'Enter MongoDB URI', value: defaultUri });
      if (input) {
        try { await (provider as any).updateMongoUri(input); vscode.window.showInformationMessage('Mongo URI updated'); } catch (err) { vscode.window.showErrorMessage('Failed to update Mongo URI: ' + String(err)); }
      }
    })
  );

    // Command to show the extension Output channel
    context.subscriptions.push(
      vscode.commands.registerCommand('great-stock.showLogs', () => {
        try {
          const ch = (logger as any).getChannel?.();
          if (ch) {
            ch.show(true);
          } else {
            vscode.window.showInformationMessage('Logger channel is not available');
          }
        } catch (err) {
          logger.warn('Failed to show logs', err);
        }
      })
    );

  context.subscriptions.push(
    vscode.commands.registerCommand('great-stock.clearSelection', () => { try { (provider as any).clearSelection(); } catch (err) { console.error(err); } })
  );

  context.subscriptions.push(
  vscode.commands.registerCommand('great-stock.selectTicker', async (ticker?: string) => {
      // if no ticker provided, prompt user
      let t = ticker;
      if (!t) t = await vscode.window.showInputBox({ prompt: 'Enter ticker to select' });
      if (t) {
        try { await (provider as any).selectTicker(t); } catch (err) { console.error(err); }
      }
    })
  );

  // Command to securely store MongoDB password in SecretStorage
  context.subscriptions.push(
    vscode.commands.registerCommand('great-stock.saveMongoPassword', async () => {
      const pwd = await vscode.window.showInputBox({ prompt: 'Enter MongoDB password (will be stored securely)', password: true });
      if (!pwd) return;
      try {
        await context.secrets.store('greatStock.mongoPassword', pwd);
        // clear any plaintext password stored in configuration
        await clearPlaintextPasswordFromConfig();
        vscode.window.showInformationMessage('MongoDB password stored in SecretStorage');
      } catch (err) {
        console.error('Failed to store secret', err);
        vscode.window.showErrorMessage('Failed to store password in SecretStorage');
      }
    })
  );
}

export function deactivate() {}
