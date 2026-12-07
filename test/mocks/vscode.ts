export const Uri = {
  file: (fsPath: string) => ({
    fsPath,
    path: fsPath,
    toString: () => `file://${fsPath}`,
    scheme: 'file',
  }),
};

function createEmitter<T>() {
  const listeners = new Set<(e: T) => any>();
  const subscribe = (listener: (e: T) => any, thisArgs?: any, disposables?: any[]) => {
    const bound = thisArgs ? listener.bind(thisArgs) : listener;
    listeners.add(bound);
    const disp = { dispose: () => listeners.delete(bound) };
    if (Array.isArray(disposables)) {
      disposables.push(disp);
    }
    return disp;
  };
  const fire = (event: T) => {
    for (const l of listeners) {
      l(event);
    }
  };
  return { subscribe, fire, clear: () => listeners.clear() };
}

const didChangeTextDocEmitter = createEmitter<any>();
const didSaveTextDocEmitter = createEmitter<any>();
const didCloseTextDocEmitter = createEmitter<any>();
const didCreateFilesEmitter = createEmitter<any>();
const didDeleteFilesEmitter = createEmitter<any>();
const didRenameFilesEmitter = createEmitter<any>();

export const workspace = {
  workspaceFolders: [
    {
      uri: Uri.file('/workspace'),
      name: 'workspace',
      index: 0,
    },
  ],
  textDocuments: [] as any[],
  asRelativePath: (uriOrPath: any) => {
    const p = typeof uriOrPath === 'string' ? uriOrPath : uriOrPath.fsPath;
    return p.replace(/^\/workspace\//, '');
  },
  findFiles: async (_include?: any, _exclude?: any, _maxResults?: number) => [] as any[],
  fs: {
    stat: async (_uri: any) => ({ mtime: 1000, size: 100 }),
    readFile: async (_uri: any) => new Uint8Array(),
  },
  createFileSystemWatcher: () => ({
    onDidCreate: () => ({ dispose: () => {} }),
    onDidChange: () => ({ dispose: () => {} }),
    onDidDelete: () => ({ dispose: () => {} }),
    dispose: () => {},
  }),
  onDidChangeWorkspaceFolders: () => ({ dispose: () => {} }),
  onDidChangeTextDocument: didChangeTextDocEmitter.subscribe,
  onDidSaveTextDocument: didSaveTextDocEmitter.subscribe,
  onDidCloseTextDocument: didCloseTextDocEmitter.subscribe,
  onDidCreateFiles: didCreateFilesEmitter.subscribe,
  onDidDeleteFiles: didDeleteFilesEmitter.subscribe,
  onDidRenameFiles: didRenameFilesEmitter.subscribe,
  __emitDidChangeTextDocument: didChangeTextDocEmitter.fire,
  __emitDidSaveTextDocument: didSaveTextDocEmitter.fire,
  __emitDidCloseTextDocument: didCloseTextDocEmitter.fire,
  __emitDidCreateFiles: didCreateFilesEmitter.fire,
  __emitDidDeleteFiles: didDeleteFilesEmitter.fire,
  __emitDidRenameFiles: didRenameFilesEmitter.fire,
  __resetEmitters: () => {
    didChangeTextDocEmitter.clear();
    didSaveTextDocEmitter.clear();
    didCloseTextDocEmitter.clear();
    didCreateFilesEmitter.clear();
    didDeleteFilesEmitter.clear();
    didRenameFilesEmitter.clear();
  },
  getConfiguration: () => ({
    get: (_key: string, defaultValue: any) => defaultValue,
  }),
  getWorkspaceFolder: (uri: any) => {
    for (const f of workspace.workspaceFolders || []) {
      if (uri.fsPath.startsWith(f.uri.fsPath)) {
        return f;
      }
    }
    return undefined;
  },
  openTextDocument: async (uri: any) => ({
    uri,
    lineCount: 10,
    getText: () => '',
    lineAt: (_line: number) => ({ text: '' }),
  }),
  applyEdit: async (_edit: any) => true,
};

export const window = {
  activeTextEditor: undefined as any,
  showInformationMessage: async () => {},
  showWarningMessage: async () => {},
  showErrorMessage: async () => {},
  showQuickPick: async () => undefined,
  showInputBox: async () => undefined,
  showTextDocument: async () => ({
    revealRange: () => {},
  }),
  createOutputChannel: (name: string) => ({
    name,
    lines: [] as string[],
    appendLine: function (msg: string) {
      this.lines.push(msg);
    },
    clear: function () {
      this.lines = [];
    },
    show: () => {},
    dispose: () => {},
  }),
  withProgress: async (_opts: any, task: any) =>
    task({ report: () => {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => {} }) }),
};

export const languages = {
  registerHoverProvider: () => ({ dispose: () => {} }),
  registerDefinitionProvider: () => ({ dispose: () => {} }),
  registerCompletionItemProvider: () => ({ dispose: () => {} }),
  registerCodeActionsProvider: () => ({ dispose: () => {} }),
  createDiagnosticCollection: (name?: string) => {
    const map = new Map<string, any[]>();
    return {
      name: name ?? 'default',
      set: (uri: any, diags: any[]) => map.set(uri.fsPath, diags),
      get: (uri: any) => map.get(uri.fsPath) ?? [],
      clear: () => map.clear(),
      delete: (uri: any) => map.delete(uri.fsPath),
      forEach: (cb: any) => map.forEach((v, k) => cb(Uri.file(k), v)),
      dispose: () => map.clear(),
    };
  },
};

export const commands = {
  registerCommand: () => ({ dispose: () => {} }),
  executeCommand: async () => {},
};

export class Location {
  public range: Range;
  constructor(public uri: any, rangeOrPosition: any) {
    if (rangeOrPosition && 'line' in rangeOrPosition) {
      this.range = new Range(
        rangeOrPosition.line,
        rangeOrPosition.character,
        rangeOrPosition.line,
        rangeOrPosition.character
      );
    } else {
      this.range = rangeOrPosition;
    }
  }
}

export class Position {
  constructor(public line: number, public character: number) {}
}

export class Range {
  public start: Position;
  public end: Position;
  constructor(
    startLineOrPos: number | Position,
    startCharOrPos: number | Position,
    endLine?: number,
    endCharacter?: number
  ) {
    if (typeof startLineOrPos === 'number' && typeof startCharOrPos === 'number') {
      this.start = new Position(startLineOrPos, startCharOrPos);
      this.end = new Position(endLine ?? startLineOrPos, endCharacter ?? startCharOrPos);
    } else {
      this.start = startLineOrPos as Position;
      this.end = startCharOrPos as Position;
    }
  }
}

export class MarkdownString {
  public value = '';
  public isTrusted: boolean | { enabledCommands: string[] } = false;
  public supportHtml = false;
  appendMarkdown(text: string) {
    this.value += text;
  }
}

export class Hover {
  constructor(public contents: any, public range?: any) {}
}

export enum CompletionItemKind {
  Text = 0,
  Method = 1,
  Function = 2,
  Constructor = 3,
  Field = 4,
  Variable = 5,
}

export class CompletionItem {
  public detail?: string;
  public documentation?: any;
  public insertText?: string;
  public sortText?: string;
  constructor(public label: string, public kind?: CompletionItemKind) {}
}

export class CompletionList {
  constructor(public items: CompletionItem[] = [], public isIncomplete = false) {}
}

export enum DiagnosticSeverity {
  Error = 0,
  Warning = 1,
  Information = 2,
  Hint = 3,
}

export class Diagnostic {
  public source?: string;
  public code?: string | number;
  constructor(
    public range: Range,
    public message: string,
    public severity: DiagnosticSeverity = DiagnosticSeverity.Information
  ) {}
}

export class CodeActionKind {
  static readonly QuickFix = { value: 'quickfix' };
}

export class CodeAction {
  public diagnostics?: Diagnostic[];
  public edit?: WorkspaceEdit;
  public isPreferred?: boolean;
  constructor(public title: string, public kind?: any) {}
}

export class WorkspaceEdit {
  public edits: Array<{ uri: any; position: Position; text: string }> = [];
  insert(uri: any, position: Position, newText: string) {
    this.edits.push({ uri, position, text: newText });
  }
}

export class CancellationTokenSource {
  private listeners = new Set<() => void>();
  public token: {
    isCancellationRequested: boolean;
    onCancellationRequested: (listener: () => void) => { dispose: () => void };
  };

  constructor() {
    const listeners = this.listeners;
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: (listener: () => void) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    };
    this.token = token;
  }

  cancel(): void {
    if (!this.token.isCancellationRequested) {
      this.token.isCancellationRequested = true;
      for (const l of this.listeners) {
        l();
      }
    }
  }

  dispose(): void {
    this.listeners.clear();
  }
}

export enum ProgressLocation {
  Notification = 15,
  Window = 10,
}

export class RelativePattern {
  constructor(public base: any, public pattern: string) {}
}

export enum TextEditorRevealType {
  Default = 0,
  InCenter = 1,
  InCenterIfOutsideViewport = 2,
  AtTop = 3,
}
