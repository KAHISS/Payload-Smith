/**
 * Runs inside a real VS Code instance (see run.ts): opens a sample DTO,
 * checks the CodeLenses and runs the commands end to end.
 */
import assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';

export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'payloadsmith')!;
  await ext.activate();

  const uri = vscode.Uri.file(path.join(root, 'CreateCustomerRequest.java'));
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(doc);

  const lenses = (await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri)) ?? [];
  const titles = lenses.map((l) => `${l.range.start.line}:${l.command?.title}`);
  console.log('CodeLenses:', titles);
  assert.ok(titles.some((t) => t.startsWith('8:') && t.includes('Generate mock payload')), 'lens above @Data');
  assert.ok(titles.some((t) => t.includes('List')), 'list lens');

  // copy via CodeLens arguments
  const lens = lenses.find((l) => l.command?.command === 'payloadsmith.copy')!;
  await vscode.commands.executeCommand(lens.command!.command, ...(lens.command!.arguments ?? []));
  const payload = JSON.parse(await vscode.env.clipboard.readText());
  console.log('Payload:', JSON.stringify(payload, null, 2));
  assert.ok(payload.full_name && payload.email);
  // inherited from BaseRequest.java (another file), with snake_case from the subclass
  assert.equal(typeof payload.request_id, 'string', 'resolved BaseRequest from the workspace');

  // command palette path: cursor inside the nested AddressDto class
  const editor = vscode.window.activeTextEditor!;
  const line = doc.getText().split('\n').findIndex((l) => l.includes('private String city;'));
  editor.selection = new vscode.Selection(line, 0, line, 0);
  await vscode.commands.executeCommand('payloadsmith.generate');
  const preview = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'payloadsmith');
  assert.ok(preview, 'preview opened');
  assert.equal(preview!.languageId, 'json');
  const address = JSON.parse(preview!.getText());
  console.log('Preview', preview!.uri.toString(), address);
  assert.deepEqual(Object.keys(address).sort(), ['city', 'state', 'street']);

  // sidebar: Activity Bar container + settings view
  await vscode.commands.executeCommand('workbench.view.extension.payloadsmith');
  await vscode.commands.executeCommand('payloadsmith.settings.focus');
  const cmds = await vscode.commands.getCommands(true);
  assert.ok(cmds.includes('payloadsmith.openSettings'), 'openSettings command');
  console.log('Sidebar view opened');

  // other languages get lenses too
  for (const f of ['user_schemas.py', 'create-order.dto.ts', 'CreateUserRequest.cs', 'SignupRequest.kt', 'user.go']) {
    const u = vscode.Uri.file(path.join(root, f));
    await vscode.workspace.openTextDocument(u);
    const l = (await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', u)) ?? [];
    console.log(f, '->', l.filter((x) => x.command?.command === 'payloadsmith.generate').map((x) => x.command!.arguments![1]));
    assert.ok(l.length > 0, `lenses in ${f}`);
  }
}
