export const Uri = {
  file: (fsPath: string) => ({
    fsPath,
    toString: () => `file://${fsPath}`,
    scheme: 'file',
  }),
};

export const workspace = {
  workspaceFolders: [
    {
      uri: Uri.file('/workspace'),
      name: 'workspace',
      index: 0,
    },
  ],
  asRelativePath: (uriOrPath: any) => {
    const p = typeof uriOrPath === 'string' ? uriOrPath : uriOrPath.fsPath;
    return p.replace(/^\/workspace\//, '');
  },
  findFiles: async () => [],
  fs: {
    stat: async () => ({ mtime: 1000 }),
    readFile: async () => new Uint8Array(),
  },
  createFileSystemWatcher: () => ({
    onDidCreate: () => ({ dispose: () => {} }),
    onDidChange: () => ({ dispose: () => {} }),
    onDidDelete: () => ({ dispose: () => {} }),
    dispose: () => {},
  }),
  onDidChangeWorkspaceFolders: () => ({ dispose: () => {} }),
  getConfiguration: () => ({
    get: (key: string, defaultValue: any) => defaultValue,
  }),
  getWorkspaceFolder: (uri: any) => {
    if (uri.fsPath.startsWith('/workspace')) {
      return { uri: Uri.file('/workspace'), name: 'workspace' };
    }
    return undefined;
  },
};

export const window = {
  showInformationMessage: async () => {},
  showWarningMessage: async () => {},
  showErrorMessage: async () => {},
  showQuickPick: async () => undefined,
  showTextDocument: async () => {},
};

export const languages = {
  registerHoverProvider: () => ({ dispose: () => {} }),
  registerDefinitionProvider: () => ({ dispose: () => {} }),
};

export const commands = {
  registerCommand: () => ({ dispose: () => {} }),
};

export class Location {
  public range: Range;
  constructor(public uri: any, rangeOrPosition: any) {
    if (rangeOrPosition && 'line' in rangeOrPosition) {
      this.range = new Range(rangeOrPosition.line, rangeOrPosition.character, rangeOrPosition.line, rangeOrPosition.character);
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
    public startLine: number,
    public startCharacter: number,
    public endLine: number,
    public endCharacter: number
  ) {
    this.start = new Position(startLine, startCharacter);
    this.end = new Position(endLine, endCharacter);
  }
}

export class MarkdownString {
  public value = '';
  public isTrusted = false;
  public supportHtml = false;
  appendMarkdown(text: string) {
    this.value += text;
  }
}

export class Hover {
  constructor(public contents: any, public range?: any) {}
}

export enum TextEditorRevealType {
  Default = 0,
  InCenter = 1,
  InCenterIfOutsideViewport = 2,
  AtTop = 3,
}
