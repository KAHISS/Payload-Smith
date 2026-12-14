import * as vscode from 'vscode';

/**
 * Sidebar panel (Activity Bar → Payloadsmith) with a form for every setting.
 * Values are written to the real VS Code settings, in the user or workspace scope.
 */

const SECTION = 'payloadsmith';

type Kind = 'select' | 'number' | 'checkbox' | 'text';

interface SettingField {
  key: string;
  kind: Kind;
  label: string;
  hint: string;
  options?: Array<{ value: string; label: string }>;
  min?: number;
  /** Empty input means `null` (seed). */
  nullable?: boolean;
  placeholder?: string;
}

function fields(): Array<{ title: string; items: SettingField[] }> {
  const t = vscode.l10n.t;
  return [
    {
      title: t('Data'),
      items: [
        {
          key: 'locale',
          kind: 'select',
          label: t('Language of the fake data'),
          hint: t('Names, addresses, phone numbers and cities follow this language.'),
          options: [
            { value: 'auto', label: t('Automatic (same as VS Code)') },
            { value: 'pt_BR', label: 'Português (Brasil)' },
            { value: 'pt_PT', label: 'Português (Portugal)' },
            { value: 'en', label: 'English' },
            { value: 'es', label: 'Español' },
            { value: 'fr', label: 'Français' },
            { value: 'de', label: 'Deutsch' },
            { value: 'it', label: 'Italiano' },
          ],
        },
        {
          key: 'seed',
          kind: 'number',
          nullable: true,
          label: t('Fixed seed'),
          hint: t('Same number = same data on every click. Leave empty for new data each time.'),
          placeholder: t('random'),
        },
      ],
    },
    {
      title: t('JSON structure'),
      items: [
        {
          key: 'optionalFields',
          kind: 'select',
          label: t('Optional fields'),
          hint: t('Fields that are optional or nullable in the DTO.'),
          options: [
            { value: 'include', label: t('Always include') },
            { value: 'omit', label: t('Omit') },
            { value: 'random', label: t('Include at random') },
          ],
        },
        {
          key: 'naming',
          kind: 'select',
          label: t('Key naming'),
          hint: t('Automatic respects the code (@JsonNaming, alias_generator, json tags…).'),
          options: [
            { value: 'auto', label: t('Automatic (from the code)') },
            { value: 'camelCase', label: 'camelCase' },
            { value: 'snake_case', label: 'snake_case' },
            { value: 'PascalCase', label: 'PascalCase' },
            { value: 'kebab-case', label: 'kebab-case' },
          ],
        },
        { key: 'arrayLength.min', kind: 'number', min: 0, label: t('Minimum items per list'), hint: t('Used when the DTO declares no size limits.') },
        { key: 'arrayLength.max', kind: 'number', min: 0, label: t('Maximum items per list'), hint: t('Used when the DTO declares no size limits.') },
        { key: 'maxDepth', kind: 'number', min: 1, label: t('Maximum nesting depth'), hint: t('How many levels of nested objects are generated.') },
      ],
    },
    {
      title: t('Editor'),
      items: [
        {
          key: 'output',
          kind: 'select',
          label: t('Where the payload goes'),
          hint: '',
          options: [
            { value: 'both', label: t('Side tab + clipboard') },
            { value: 'editor', label: t('Side tab only') },
            { value: 'clipboard', label: t('Clipboard only') },
          ],
        },
        { key: 'codeLens.enabled', kind: 'checkbox', label: t('Show buttons above each DTO'), hint: '' },
        { key: 'exclude', kind: 'text', label: t('Ignored folders'), hint: t('Glob of folders skipped when looking for types in other files.') },
      ],
    },
  ];
}

const KEYS = () => fields().flatMap((g) => g.items.map((f) => f.key));

export class SettingsViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'payloadsmith.settings';
  private view?: vscode.WebviewView;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly extensionId: string) {
    vscode.workspace.onDidChangeConfiguration(
      (e) => {
        if (e.affectsConfiguration(SECTION)) this.postState();
      },
      null,
      this.disposables,
    );
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((msg) => this.onMessage(msg), null, this.disposables);
    view.onDidChangeVisibility(() => view.visible && this.postState(), null, this.disposables);
  }

  private async onMessage(msg: { type: string; key?: string; value?: unknown; scope?: 'user' | 'workspace' }): Promise<void> {
    const cfg = vscode.workspace.getConfiguration(SECTION);
    const target = msg.scope === 'workspace' ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    try {
      switch (msg.type) {
        case 'ready':
          this.postState();
          break;
        case 'set': {
          if (!msg.key || !KEYS().includes(msg.key)) return;
          const def = cfg.inspect(msg.key)?.defaultValue;
          // writing the default removes the entry instead of cluttering settings.json
          await cfg.update(msg.key, JSON.stringify(msg.value) === JSON.stringify(def) ? undefined : msg.value, target);
          break;
        }
        case 'reset':
          for (const key of KEYS()) await cfg.update(key, undefined, target);
          void vscode.window.showInformationMessage(vscode.l10n.t('Payloadsmith settings restored to the defaults.'));
          break;
        case 'openSettings':
          await vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${this.extensionId}`);
          break;
        case 'generate':
          await vscode.commands.executeCommand('payloadsmith.generate');
          break;
      }
    } catch (err) {
      void vscode.window.showErrorMessage(vscode.l10n.t('Payloadsmith: {0}', err instanceof Error ? err.message : String(err)));
    }
  }

  private postState(): void {
    if (!this.view) return;
    const cfg = vscode.workspace.getConfiguration(SECTION);
    const values: Record<string, { default: unknown; global: unknown; workspace: unknown }> = {};
    for (const key of KEYS()) {
      const i = cfg.inspect(key);
      values[key] = { default: i?.defaultValue, global: i?.globalValue, workspace: i?.workspaceValue };
    }
    void this.view.webview.postMessage({ type: 'state', hasWorkspace: !!vscode.workspace.workspaceFolders?.length, values });
  }

  private html(webview: vscode.Webview): string {
    const t = vscode.l10n.t;
    const nonce = [...Array(32)].map(() => Math.floor(Math.random() * 36).toString(36)).join('');
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const control = (f: SettingField) => {
      const id = `f-${f.key.replace(/\W/g, '-')}`;
      let input: string;
      switch (f.kind) {
        case 'select':
          input = `<select id="${id}" data-key="${f.key}" data-kind="select">${f.options!.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}</select>`;
          break;
        case 'number':
          input = `<input id="${id}" type="number" step="1" ${f.min !== undefined ? `min="${f.min}"` : ''} placeholder="${esc(f.placeholder ?? '')}" data-key="${f.key}" data-kind="number" ${f.nullable ? 'data-nullable="1"' : ''}>`;
          break;
        case 'checkbox':
          return `<div class="field check"><input id="${id}" type="checkbox" data-key="${f.key}" data-kind="checkbox"><label for="${id}">${esc(f.label)}</label>${badge}</div>`;
        default:
          input = `<input id="${id}" type="text" spellcheck="false" data-key="${f.key}" data-kind="text">`;
      }
      return `<div class="field"><label for="${id}">${esc(f.label)}</label>${input}${f.hint ? `<div class="hint">${esc(f.hint)}</div>` : ''}${badge}</div>`;
    };
    const badge = `<div class="badge" hidden>${esc(t('Overridden in this workspace'))}</div>`;

    return /* html */ `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  body { padding: 4px 12px 16px; color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
  h3 { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--vscode-descriptionForeground); margin: 18px 0 6px; font-weight: 600; }
  .field { margin: 0 0 12px; }
  .field > label { display: block; margin-bottom: 4px; }
  .check { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .check > .badge { flex-basis: 100%; }
  select, input[type=number], input[type=text] {
    width: 100%; box-sizing: border-box; padding: 4px 6px;
    color: var(--vscode-input-foreground); background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, var(--vscode-dropdown-border, transparent)); border-radius: 2px;
    font-family: inherit; font-size: inherit;
  }
  select { color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background); }
  select:focus, input:focus { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  input[type=checkbox] { accent-color: var(--vscode-button-background); margin: 0; }
  .hint { color: var(--vscode-descriptionForeground); font-size: 12px; margin-top: 3px; line-height: 1.35; }
  .badge { color: var(--vscode-editorWarning-foreground); font-size: 12px; margin-top: 3px; }
  .scope { display: flex; margin: 8px 0 4px; border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 2px; overflow: hidden; }
  .scope button { flex: 1; border: 0; border-radius: 0; background: transparent; color: var(--vscode-foreground); padding: 5px; cursor: pointer; }
  .scope button.active { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  .scope button:disabled { opacity: .5; cursor: default; }
  button.primary, button.secondary { width: 100%; padding: 6px; border: 0; border-radius: 2px; cursor: pointer; font-family: inherit; font-size: inherit; margin-top: 6px; }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button.primary:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  a { color: var(--vscode-textLink-foreground); cursor: pointer; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .footer { margin-top: 16px; display: flex; justify-content: space-between; gap: 8px; font-size: 12px; }
  .saved { color: var(--vscode-descriptionForeground); font-size: 12px; height: 16px; margin-top: 4px; }
</style>
</head>
<body>
  <button class="primary" id="generate">${esc(t('⚡ Generate payload for the current file'))}</button>

  <h3>${esc(t('Save settings for'))}</h3>
  <div class="scope" role="tablist">
    <button data-scope="user" title="${esc(t('Applies to every project'))}">${esc(t('All projects'))}</button>
    <button data-scope="workspace" title="${esc(t('Saved in .vscode/settings.json of this project'))}">${esc(t('This project'))}</button>
  </div>
  <div class="saved" id="saved"></div>

  ${fields()
    .map((g) => `<h3>${esc(g.title)}</h3>${g.items.map(control).join('')}`)
    .join('')}

  <button class="secondary" id="reset">${esc(t('Restore defaults'))}</button>
  <div class="footer">
    <a id="openSettings">${esc(t('Open in VS Code settings'))}</a>
  </div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const savedText = ${JSON.stringify(t('✓ Saved'))};
  let data;
  let scope = (vscode.getState() || {}).scope || 'user';
  let savedTimer;

  const has = (v) => v !== undefined;
  function valueFor(key) {
    const v = data.values[key];
    if (scope === 'workspace' && has(v.workspace)) return v.workspace;
    return has(v.global) ? v.global : v.default;
  }

  function render() {
    if (!data.hasWorkspace && scope === 'workspace') scope = 'user';
    document.querySelectorAll('.scope button').forEach((b) => {
      b.classList.toggle('active', b.dataset.scope === scope);
      if (b.dataset.scope === 'workspace') b.disabled = !data.hasWorkspace;
    });
    document.querySelectorAll('[data-key]').forEach((el) => {
      if (el === document.activeElement && el.dataset.kind !== 'checkbox' && el.dataset.kind !== 'select') return; // don't fight the user while typing
      const v = valueFor(el.dataset.key);
      if (el.dataset.kind === 'checkbox') el.checked = !!v;
      else el.value = v === null || v === undefined ? '' : String(v);
      const badge = el.closest('.field').querySelector('.badge');
      // editing "all projects" while this project overrides the value: the change won't be visible here
      badge.hidden = !(scope === 'user' && has(data.values[el.dataset.key].workspace));
    });
  }

  function send(el) {
    let value;
    switch (el.dataset.kind) {
      case 'checkbox': value = el.checked; break;
      case 'number':
        if (el.value.trim() === '') { if (!el.dataset.nullable) return render(); value = null; break; }
        value = Number(el.value);
        if (!Number.isInteger(value) || (el.min !== '' && value < Number(el.min))) return render();
        break;
      default: value = el.value;
    }
    vscode.postMessage({ type: 'set', key: el.dataset.key, value, scope });
    const s = document.getElementById('saved');
    s.textContent = savedText;
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => (s.textContent = ''), 1500);
  }

  document.querySelectorAll('[data-key]').forEach((el) =>
    el.addEventListener('change', () => send(el)),
  );
  document.querySelectorAll('.scope button').forEach((b) =>
    b.addEventListener('click', () => {
      scope = b.dataset.scope;
      vscode.setState({ scope });
      render();
    }),
  );
  document.getElementById('reset').addEventListener('click', () => vscode.postMessage({ type: 'reset', scope }));
  document.getElementById('openSettings').addEventListener('click', () => vscode.postMessage({ type: 'openSettings' }));
  document.getElementById('generate').addEventListener('click', () => vscode.postMessage({ type: 'generate' }));

  window.addEventListener('message', (e) => {
    if (e.data.type === 'state') { data = e.data; render(); }
  });
  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
  }
}
