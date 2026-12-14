import * as vscode from 'vscode';
import { GeneratorOptions, NamingOverride, OptionalMode, PayloadGenerator } from './core/generator';
import { Language, ModelDef, ParseResult } from './core/model';
import { detectLanguage, parseSource, SUPPORTED_EXTENSIONS, SUPPORTED_LANGUAGE_IDS } from './core/parsers';
import { Registry } from './core/registry';
import { DocumentCache, DtoCodeLensProvider } from './vscode/codelens';
import { PREVIEW_SCHEME, PreviewProvider } from './vscode/preview';
import { SettingsViewProvider } from './vscode/settingsView';
import { WorkspaceIndex } from './vscode/workspaceIndex';

type Mode = 'generate' | 'copy' | 'list';

interface Request {
  uri: vscode.Uri;
  modelName: string;
  count?: number;
  /** Source text when the user generated from a selection. */
  selectionText?: string;
}

const MAX_RESOLVE_ROUNDS = 6;

export function activate(context: vscode.ExtensionContext): void {
  const cache = new DocumentCache();
  const index = new WorkspaceIndex();
  const preview = new PreviewProvider();
  const lens = new DtoCodeLensProvider(cache);
  let last: Request | undefined;

  // by language id and by file extension: Kotlin, for instance, has no built-in language in VS Code
  const selector: vscode.DocumentFilter[] = [
    ...SUPPORTED_LANGUAGE_IDS.flatMap((language) => [
      { scheme: 'file', language },
      { scheme: 'untitled', language },
    ]),
    { scheme: 'file', pattern: `**/*.{${SUPPORTED_EXTENSIONS.join(',')}}` },
  ];
  const settingsView = new SettingsViewProvider(context.extension.id);
  context.subscriptions.push(
    index,
    vscode.languages.registerCodeLensProvider(selector, lens),
    vscode.workspace.registerTextDocumentContentProvider(PREVIEW_SCHEME, preview),
    settingsView,
    vscode.window.registerWebviewViewProvider(SettingsViewProvider.viewId, settingsView),
    vscode.commands.registerCommand('payloadsmith.openSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`),
    ),
    vscode.workspace.onDidCloseTextDocument((d) => cache.forget(d)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('payloadsmith.codeLens')) lens.refresh();
    }),
    vscode.commands.registerCommand('payloadsmith.generate', (uri?: unknown, name?: unknown) => run('generate', uri, name)),
    vscode.commands.registerCommand('payloadsmith.copy', (uri?: unknown, name?: unknown) => run('copy', uri, name)),
    vscode.commands.registerCommand('payloadsmith.generateList', (uri?: unknown, name?: unknown) => run('list', uri, name)),
    vscode.commands.registerCommand('payloadsmith.regenerate', async () => {
      if (last) await execute(last, 'generate');
      else void vscode.window.showInformationMessage(vscode.l10n.t('Nothing to regenerate yet.'));
    }),
  );

  async function run(mode: Mode, uriArg?: unknown, nameArg?: unknown): Promise<void> {
    try {
      const req = await resolveRequest(uriArg, nameArg);
      if (!req) return;
      if (mode === 'list') {
        const answer = await vscode.window.showInputBox({
          title: vscode.l10n.t('How many {0} items?', req.modelName),
          value: '5',
          validateInput: (v) => (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 1000 ? undefined : vscode.l10n.t('Enter a number between 1 and 1000')),
        });
        if (!answer) return;
        req.count = Number(answer);
      }
      await execute(req, mode);
    } catch (err) {
      console.error('[Payloadsmith]', err);
      void vscode.window.showErrorMessage(vscode.l10n.t('Payloadsmith: {0}', err instanceof Error ? err.message : String(err)));
    }
  }

  /** Works out which document and which DTO the user meant. */
  async function resolveRequest(uriArg?: unknown, nameArg?: unknown): Promise<Request | undefined> {
    const editor = vscode.window.activeTextEditor;
    const uri = uriArg instanceof vscode.Uri ? uriArg : editor?.document.uri;
    if (!uri) {
      void vscode.window.showWarningMessage(vscode.l10n.t('Open a DTO / schema file first.'));
      return undefined;
    }
    if (typeof nameArg === 'string') return { uri, modelName: nameArg };

    const doc = await vscode.workspace.openTextDocument(uri);
    const lang = detectLanguage(doc.languageId, doc.fileName);
    if (!lang) {
      void vscode.window.showWarningMessage(vscode.l10n.t('Unsupported language. Supported: Java, Kotlin, Python, TypeScript, C# and Go.'));
      return undefined;
    }
    const sameEditor = editor && editor.document.uri.toString() === uri.toString() ? editor : undefined;

    // A selection is parsed on its own: handy for a DTO pasted from somewhere else.
    if (sameEditor && !sameEditor.selection.isEmpty) {
      const text = doc.getText(sameEditor.selection);
      const result = parseSource(lang, text);
      const picked = await pickModel(result.models, undefined);
      if (picked) return { uri, modelName: picked.name, selectionText: text };
    }

    const result = cache.get(doc);
    if (!result || result.models.length === 0) {
      void vscode.window.showWarningMessage(vscode.l10n.t('No DTO / schema found in this file.'));
      return undefined;
    }
    const picked = await pickModel(result.models, sameEditor?.selection.active.line);
    return picked ? { uri, modelName: picked.name } : undefined;
  }

  async function pickModel(models: ModelDef[], cursorLine: number | undefined): Promise<ModelDef | undefined> {
    if (models.length === 0) return undefined;
    if (cursorLine !== undefined) {
      const containing = models.filter((m) => m.line <= cursorLine && cursorLine <= m.endLine).sort((a, b) => b.line - a.line);
      if (containing[0]) return containing[0];
    }
    const dtos = models.filter((m) => m.isDto);
    const candidates = dtos.length ? dtos : models;
    if (candidates.length === 1) return candidates[0];
    const choice = await vscode.window.showQuickPick(
      candidates.map((m) => ({ label: m.name, description: vscode.l10n.t('{0} fields', m.fields.length), model: m })),
      { placeHolder: vscode.l10n.t('Which DTO should be mocked?') },
    );
    return choice?.model;
  }

  async function execute(req: Request, mode: Mode): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(req.uri);
    const lang = detectLanguage(doc.languageId, doc.fileName) as Language;
    const registry = new Registry();
    if (req.selectionText) registry.add(parseSource(lang, req.selectionText));
    const own = cache.get(doc);
    if (own) registry.add(own);
    if (!registry.models.has(req.modelName) && !registry.has(req.modelName)) {
      throw new Error(vscode.l10n.t('Type {0} was not found.', req.modelName));
    }
    await resolveMissing(registry, req.modelName, lang, req.uri);

    const generator = new PayloadGenerator(registry, readOptions());
    const value = req.count ? generator.generateMany(req.modelName, req.count) : generator.generate(req.modelName);
    const json = JSON.stringify(value, null, 2);
    last = req;

    const output = vscode.workspace.getConfiguration('payloadsmith').get<string>('output', 'both');
    const toClipboard = mode === 'copy' || output !== 'editor';
    const toEditor = mode !== 'copy' && output !== 'clipboard';
    if (toClipboard) await vscode.env.clipboard.writeText(json);
    if (toEditor) await preview.show(req.count ? `${req.modelName}[${req.count}]` : req.modelName, json);
    vscode.window.setStatusBarMessage(
      toClipboard
        ? vscode.l10n.t('$(check) Mock payload for {0} copied to the clipboard', req.modelName)
        : vscode.l10n.t('$(check) Mock payload for {0} generated', req.modelName),
      4000,
    );
    if (generator.unresolved.size) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t('Payloadsmith: could not find {0} in the workspace; generated as an empty object.', [...generator.unresolved].join(', ')),
      );
    }
  }

  /** Looks for referenced types in other workspace files until everything resolves. */
  async function resolveMissing(registry: Registry, root: string, lang: Language, origin: vscode.Uri): Promise<void> {
    const tried = new Set<string>();
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Payloadsmith: resolving types…') }, async () => {
      for (let round = 0; round < MAX_RESOLVE_ROUNDS; round++) {
        const missing = registry.missing(root).filter((n) => !tried.has(n));
        if (missing.length === 0) return;
        for (const name of missing) {
          tried.add(name);
          const uris = (await index.lookup(name, lang))
            .filter((u) => u.toString() !== origin.toString())
            .sort((a, b) => sharedPrefix(b.fsPath, origin.fsPath) - sharedPrefix(a.fsPath, origin.fsPath)); // nearest file first
          for (const uri of uris.slice(0, 5)) {
            const result: ParseResult | undefined = await index.parse(uri);
            if (!result) continue;
            registry.add(result);
            if (registry.has(name)) break;
          }
        }
      }
    });
  }
}

function sharedPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

function readOptions(): Partial<GeneratorOptions> {
  const cfg = vscode.workspace.getConfiguration('payloadsmith');
  const seed = cfg.get<number | null>('seed', null);
  return {
    locale: resolveLocale(cfg.get<string>('locale', 'auto')),
    optionalFields: cfg.get<OptionalMode>('optionalFields', 'include'),
    naming: cfg.get<NamingOverride>('naming', 'auto'),
    arrayMin: cfg.get<number>('arrayLength.min', 1),
    arrayMax: cfg.get<number>('arrayLength.max', 3),
    maxDepth: cfg.get<number>('maxDepth', 4),
    seed: typeof seed === 'number' ? seed : null,
  };
}

function resolveLocale(setting: string): string {
  if (setting && setting !== 'auto') return setting;
  const ui = vscode.env.language.toLowerCase();
  if (ui === 'pt-br') return 'pt_BR';
  if (ui.startsWith('pt')) return 'pt_PT';
  const short = ui.slice(0, 2);
  return ['es', 'fr', 'de', 'it'].includes(short) ? short : 'en';
}

export function deactivate(): void {
  /* nothing to clean up beyond context.subscriptions */
}
