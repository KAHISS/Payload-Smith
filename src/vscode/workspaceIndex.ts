import * as vscode from 'vscode';
import { Language, ParseResult } from '../core/model';
import { DECLARATION_PATTERNS, detectLanguage, LANGUAGE_GLOBS, parseSource } from '../core/parsers';

const MAX_FILES = 5000;

/**
 * Lazily built map "type name -> files declaring it", per language. Used to
 * resolve DTOs that reference types declared in other files.
 */
export class WorkspaceIndex implements vscode.Disposable {
  private readonly indexes = new Map<Language, Promise<Map<string, vscode.Uri[]>>>();
  private readonly parsed = new Map<string, { version: number; result: ParseResult }>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor() {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{java,kt,py,pyi,ts,tsx,mts,cts,cs,go}');
    const invalidate = (uri: vscode.Uri) => {
      const lang = detectLanguage('', uri.fsPath);
      if (lang) this.indexes.delete(lang);
      // Java and Kotlin indexes include each other's files
      if (lang === 'java') this.indexes.delete('kotlin');
      if (lang === 'kotlin') this.indexes.delete('java');
      this.parsed.delete(uri.toString());
    };
    watcher.onDidCreate(invalidate, null, this.disposables);
    watcher.onDidDelete(invalidate, null, this.disposables);
    watcher.onDidChange(invalidate, null, this.disposables); // a save may add/rename a type
    this.disposables.push(watcher);
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  async lookup(name: string, language: Language): Promise<vscode.Uri[]> {
    let index = this.indexes.get(language);
    if (!index) {
      index = this.build(language);
      this.indexes.set(language, index);
    }
    return (await index).get(name) ?? [];
  }

  /** Parses a workspace file (open editors win over disk contents). */
  async parse(uri: vscode.Uri): Promise<ParseResult | undefined> {
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    const lang = detectLanguage(open?.languageId ?? '', uri.fsPath);
    if (!lang) return undefined;
    const key = uri.toString();
    const version = open?.version ?? -1;
    const cached = this.parsed.get(key);
    if (cached && cached.version === version) return cached.result;
    const text = open ? open.getText() : new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    const result = parseSource(lang, text);
    this.parsed.set(key, { version, result });
    return result;
  }

  private async build(language: Language): Promise<Map<string, vscode.Uri[]>> {
    const exclude = vscode.workspace.getConfiguration('payloadsmith').get<string>('exclude') || undefined;
    const files = await vscode.workspace.findFiles(LANGUAGE_GLOBS[language], exclude, MAX_FILES);
    const map = new Map<string, vscode.Uri[]>();
    const decoder = new TextDecoder();
    await Promise.all(
      files.map(async (uri) => {
        let text: string;
        try {
          text = decoder.decode(await vscode.workspace.fs.readFile(uri));
        } catch {
          return;
        }
        const re = new RegExp(DECLARATION_PATTERNS[detectLanguage('', uri.fsPath) ?? language]);
        for (const m of text.matchAll(re)) {
          const name = m[1] ?? m[2];
          if (!name) continue;
          const list = map.get(name) ?? [];
          list.push(uri);
          map.set(name, list);
        }
      }),
    );
    return map;
  }
}
