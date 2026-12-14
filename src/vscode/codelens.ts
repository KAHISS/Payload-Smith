import * as vscode from 'vscode';
import { ParseResult } from '../core/model';
import { detectLanguage, parseSource } from '../core/parsers';

/** Parses documents once per version. */
export class DocumentCache {
  private readonly cache = new Map<string, { version: number; result: ParseResult }>();

  get(doc: vscode.TextDocument): ParseResult | undefined {
    const lang = detectLanguage(doc.languageId, doc.fileName);
    if (!lang) return undefined;
    const key = doc.uri.toString();
    const hit = this.cache.get(key);
    if (hit && hit.version === doc.version) return hit.result;
    let result: ParseResult;
    try {
      result = parseSource(lang, doc.getText());
    } catch (err) {
      console.error('[Payloadsmith] parse error', err);
      return undefined;
    }
    this.cache.set(key, { version: doc.version, result });
    return result;
  }

  forget(doc: vscode.TextDocument): void {
    this.cache.delete(doc.uri.toString());
  }
}

export class DtoCodeLensProvider implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;

  constructor(private readonly cache: DocumentCache) {}

  refresh(): void {
    this.changed.fire();
  }

  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    if (!vscode.workspace.getConfiguration('payloadsmith').get<boolean>('codeLens.enabled', true)) return [];
    const result = this.cache.get(doc);
    if (!result) return [];
    const lenses: vscode.CodeLens[] = [];
    for (const m of result.models) {
      if (!m.isDto) continue;
      const range = new vscode.Range(m.line, 0, m.line, 0);
      const args = [doc.uri, m.name];
      lenses.push(
        new vscode.CodeLens(range, {
          title: vscode.l10n.t('$(zap) Generate mock payload'),
          tooltip: vscode.l10n.t('Generate a fake JSON payload for {0}', m.name),
          command: 'payloadsmith.generate',
          arguments: args,
        }),
        new vscode.CodeLens(range, {
          title: vscode.l10n.t('$(copy) Copy'),
          tooltip: vscode.l10n.t('Copy a fake JSON payload for {0} to the clipboard', m.name),
          command: 'payloadsmith.copy',
          arguments: args,
        }),
        new vscode.CodeLens(range, {
          title: vscode.l10n.t('$(list-unordered) List'),
          tooltip: vscode.l10n.t('Generate a JSON array of {0}', m.name),
          command: 'payloadsmith.generateList',
          arguments: args,
        }),
        new vscode.CodeLens(range, {
          title: vscode.l10n.t('$(bug) Invalid'),
          tooltip: vscode.l10n.t('Generate a payload that breaks the validation rules of {0}, for negative tests', m.name),
          command: 'payloadsmith.generateInvalid',
          arguments: args,
        }),
      );
    }
    return lenses;
  }
}
