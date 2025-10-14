import * as vscode from 'vscode';

type Level = 'error' | 'warn' | 'info' | 'debug';

let channel: vscode.OutputChannel | undefined;
let currentLevel: Level = 'info';

function levelPriority(l: Level) {
  switch (l) {
    case 'error': return 0;
    case 'warn': return 1;
    case 'info': return 2;
    case 'debug': return 3;
  }
}

function shouldLog(l: Level) {
  return levelPriority(l) <= levelPriority(currentLevel);
}

export function initLogger(ctx: vscode.ExtensionContext) {
  if (!channel) {
    channel = vscode.window.createOutputChannel('Great Stock');
    ctx.subscriptions.push(channel);
  }
  // read config level (if present)
  try {
    const cfg = vscode.workspace.getConfiguration('greatStock');
    const lv = cfg.get<string>('logLevel') || 'info';
    if (lv === 'debug' || lv === 'info' || lv === 'warn' || lv === 'error') currentLevel = lv as Level;
  } catch {}
  // listen to changes
  try {
    const l = vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration && e.affectsConfiguration('greatStock.logLevel')) {
        try {
          const cfg = vscode.workspace.getConfiguration('greatStock');
          const lv = cfg.get<string>('logLevel') || 'info';
          if (lv === 'debug' || lv === 'info' || lv === 'warn' || lv === 'error') currentLevel = lv as Level;
        } catch {}
      }
    });
    ctx.subscriptions.push(l);
  } catch {}
}

function timestamp() {
  return new Date().toISOString();
}

function append(levelLabel: string, args: any[]) {
  try {
    const text = args.map(a => {
      if (a instanceof Error) return a.stack || a.message;
      try { return typeof a === 'string' ? a : JSON.stringify(a); } catch { return String(a); }
    }).join(' ');
    channel?.appendLine(`[${timestamp()}] [${levelLabel}] ${text}`);
  } catch {}
}

export function error(...args: any[]) { if (shouldLog('error')) append('ERROR', args); }
export function warn(...args: any[]) { if (shouldLog('warn')) append('WARN', args); }
export function info(...args: any[]) { if (shouldLog('info')) append('INFO', args); }
export function debug(...args: any[]) { if (shouldLog('debug')) append('DEBUG', args); }

export function getChannel() { return channel; }
