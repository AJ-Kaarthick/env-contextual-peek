import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { describe, it, expect } from 'vitest';

const PROJECT_ROOT = path.resolve(__dirname, '..');

function runIsolatedActivationSmoke(bundlePath: string): {
  registeredCommands: string[];
  hoverResult: string;
} {
  const harnessScript = `
    const Module = require('module');
    const originalLoad = Module._load;
    const registeredCommands = [];
    const workspaceFsFiles = {
      '/smoke-ws/package.json': JSON.stringify({
        name: 'smoke-app',
        dependencies: { vite: '^5.0.0' },
        scripts: { dev: 'vite' }
      }),
      '/smoke-ws/.env.development': 'VITE_SMOKE_KEY=smoke-secret-value\\n'
    };

    const makeUri = (fsPath) => ({ fsPath, path: fsPath, scheme: 'file', toString: () => 'file://' + fsPath });

    const mockVscode = {
      Uri: { file: makeUri },
      Position: class Position { constructor(line, character) { this.line = line; this.character = character; } },
      Range: class Range {
        constructor(a, b, c, d) {
          this.start = typeof a === 'number' ? new mockVscode.Position(a, b) : a;
          this.end = typeof c === 'number' ? new mockVscode.Position(c, d) : b;
        }
      },
      Location: class Location { constructor(uri, range) { this.uri = uri; this.range = range; } },
      MarkdownString: class MarkdownString {
        constructor() { this.value = ''; this.isTrusted = false; this.supportHtml = false; }
        appendMarkdown(t) { this.value += t; }
      },
      Hover: class Hover { constructor(contents, range) { this.contents = contents; this.range = range; } },
      CompletionItemKind: { Variable: 5 },
      CompletionItem: class CompletionItem { constructor(label, kind) { this.label = label; this.kind = kind; } },
      CompletionList: class CompletionList { constructor(items = []) { this.items = items; } },
      DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
      Diagnostic: class Diagnostic { constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; } },
      CodeActionKind: { QuickFix: { value: 'quickfix' } },
      CodeAction: class CodeAction { constructor(title, kind) { this.title = title; this.kind = kind; } },
      WorkspaceEdit: class WorkspaceEdit { insert() {} },
      ProgressLocation: { Notification: 15 },
      CancellationTokenSource: class CancellationTokenSource {
        constructor() {
          this.token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => {} }) };
        }
        cancel() { this.token.isCancellationRequested = true; }
        dispose() {}
      },
      RelativePattern: class RelativePattern { constructor(base, pattern) { this.base = base; this.pattern = pattern; } },
      TextEditorRevealType: { InCenter: 1 },
      workspace: {
        workspaceFolders: [{ uri: makeUri('/smoke-ws'), name: 'smoke-ws', index: 0 }],
        textDocuments: [],
        asRelativePath: (u) => (typeof u === 'string' ? u : u.fsPath).replace(/^\\/smoke-ws\\//, ''),
        findFiles: async (inc) => {
          const pat = String(inc);
          const keys = Object.keys(workspaceFsFiles);
          if (pat.includes('.env')) return keys.filter(k => k.includes('.env')).map(makeUri);
          if (pat.includes('package.json')) return keys.filter(k => k.endsWith('package.json')).map(makeUri);
          return [];
        },
        fs: {
          stat: async () => ({ mtime: 1000, size: 100 }),
          readFile: async (u) => Buffer.from(workspaceFsFiles[u.fsPath] || '', 'utf8'),
        },
        createFileSystemWatcher: () => ({
          onDidCreate: () => ({ dispose: () => {} }),
          onDidChange: () => ({ dispose: () => {} }),
          onDidDelete: () => ({ dispose: () => {} }),
          dispose: () => {},
        }),
        onDidChangeWorkspaceFolders: () => ({ dispose: () => {} }),
        onDidChangeTextDocument: () => ({ dispose: () => {} }),
        onDidSaveTextDocument: () => ({ dispose: () => {} }),
        onDidCloseTextDocument: () => ({ dispose: () => {} }),
        onDidCreateFiles: () => ({ dispose: () => {} }),
        onDidDeleteFiles: () => ({ dispose: () => {} }),
        onDidRenameFiles: () => ({ dispose: () => {} }),
        getConfiguration: () => ({ get: (_k, def) => def }),
        getWorkspaceFolder: (u) => u.fsPath.startsWith('/smoke-ws') ? { uri: makeUri('/smoke-ws') } : undefined,
      },
      window: {
        createOutputChannel: () => ({ appendLine: () => {}, clear: () => {}, show: () => {}, dispose: () => {} }),
        showInformationMessage: async () => {},
        showWarningMessage: async () => {},
        showErrorMessage: async () => {},
      },
      languages: {
        createDiagnosticCollection: () => ({ set: () => {}, delete: () => {}, clear: () => {}, dispose: () => {} }),
        registerHoverProvider: (_sel, prov) => { global.__hoverProv = prov; return { dispose: () => {} }; },
        registerDefinitionProvider: () => ({ dispose: () => {} }),
        registerCompletionItemProvider: () => ({ dispose: () => {} }),
        registerCodeActionsProvider: () => ({ dispose: () => {} }),
      },
      commands: {
        registerCommand: (id) => { registeredCommands.push(id); return { dispose: () => {} }; },
      },
    };

    Module._load = function (request, parent, isMain) {
      if (request === 'vscode') return mockVscode;
      return originalLoad.apply(this, arguments);
    };

    const ext = require(${JSON.stringify(bundlePath)});
    const store = new Map();
    const mockContext = {
      subscriptions: [],
      workspaceState: {
        get: (k, d) => store.has(k) ? store.get(k) : d,
        update: async (k, v) => store.set(k, v),
      },
    };

    ext.activate(mockContext);

    (async () => {
      const doc = {
        uri: makeUri('/smoke-ws/src/main.ts'),
        getText: () => 'const x = import.meta.env.VITE_SMOKE_KEY;',
        lineAt: () => ({ text: 'const x = import.meta.env.VITE_SMOKE_KEY;' }),
      };
      const hover = await global.__hoverProv.provideHover(doc, new mockVscode.Position(0, 30));
      ext.deactivate();
      for (const sub of mockContext.subscriptions) {
        if (sub && typeof sub.dispose === 'function') sub.dispose();
      }
      process.stdout.write(JSON.stringify({
        registeredCommands,
        hoverResult: hover ? hover.contents.value : '',
      }));
    })().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  `;

  const output = execFileSync(process.execPath, ['-e', harnessScript], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
  });
  return JSON.parse(output);
}

describe('production artifact smoke tests', () => {
  it('loads and activates built dist/extension.js in an isolated Node process', () => {
    const distPath = path.join(PROJECT_ROOT, 'dist', 'extension.js');
    execFileSync(process.execPath, ['esbuild.js', '--production'], { cwd: PROJECT_ROOT });
    expect(fs.existsSync(distPath)).toBe(true);

    const res = runIsolatedActivationSmoke(distPath);
    expect(res.registeredCommands).toContain('envContextualPeek.openEnvFile');
    expect(res.registeredCommands).toContain('envContextualPeek.refresh');
    expect(res.registeredCommands).toContain('envContextualPeek.openDefinition');
    expect(res.registeredCommands).toContain('envContextualPeek.selectContext');
    expect(res.registeredCommands).toContain('envContextualPeek.runContractAudit');
    expect(res.hoverResult).toContain('File-defined ✓');
    expect(res.hoverResult).toContain('••••••••');
    expect(res.hoverResult).not.toContain('smoke-secret-value');
  });

  it('packages clean env-contextual-peek-1.1.0.vsix and activates the extracted bundle', () => {
    const vsixPath = path.join(PROJECT_ROOT, 'env-contextual-peek-1.1.0.vsix');
    const localVsce = path.join(
      PROJECT_ROOT,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'vsce.cmd' : 'vsce'
    );
    execFileSync(localVsce, ['package', '--no-dependencies'], {
      cwd: PROJECT_ROOT,
      shell: process.platform === 'win32',
    });
    expect(fs.existsSync(vsixPath)).toBe(true);

    const zipList = execFileSync('unzip', ['-l', vsixPath], { encoding: 'utf8' });
    expect(zipList).toContain('extension/dist/extension.js');
    expect(zipList).toContain('extension/images/icon.png');
    expect(zipList).toContain('extension/readme.md');
    expect(zipList).toContain('extension/changelog.md');
    expect(zipList).toContain('extension/LICENSE.txt');
    expect(zipList).toContain('extension/package.json');

    // Ensure non-production assets are strictly excluded
    expect(zipList).not.toContain('node_modules');
    expect(zipList).not.toContain('extension/src/');
    expect(zipList).not.toContain('extension/test/');
    expect(zipList).not.toContain('.git');
    expect(zipList).not.toMatch(/extension\/.*\.env/);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-peek-vsix-smoke-'));
    try {
      execFileSync('unzip', ['-q', '-o', vsixPath, '-d', tmpDir]);
      const extractedBundle = path.join(tmpDir, 'extension', 'dist', 'extension.js');
      expect(fs.existsSync(extractedBundle)).toBe(true);

      const res = runIsolatedActivationSmoke(extractedBundle);
      expect(res.registeredCommands).toContain('envContextualPeek.selectContext');
      expect(res.registeredCommands).toContain('envContextualPeek.runContractAudit');
      expect(res.hoverResult).toContain('VITE\\_SMOKE\\_KEY');
      expect(res.hoverResult).toContain('.env.development');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
