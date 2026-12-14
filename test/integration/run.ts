/** Launches VS Code with the extension and runs suite.ts. Usage: npm run test:integration */
import { execSync, spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const root = path.resolve(__dirname, '../..');
const tmp = path.join(os.tmpdir(), 'payloadsmith-it');
/** The Electron binary itself (not the `code` CLI wrapper), so the exit code reflects the test result. */
function vscodeBinary(): string {
  if (process.env.VSCODE_BIN) return process.env.VSCODE_BIN;
  const cli = realpathSync(execSync(process.platform === 'win32' ? 'where code' : 'which code').toString().split(/\r?\n/)[0].trim());
  const electron = path.resolve(path.dirname(cli), '..', process.platform === 'win32' ? 'Code.exe' : 'code');
  return existsSync(electron) && !electron.endsWith(path.join('bin', 'code')) ? electron : cli;
}
const code = vscodeBinary();
const r = spawnSync(
  code,
  [
    path.join(root, 'samples'),
    `--extensionDevelopmentPath=${root}`,
    `--extensionTestsPath=${path.join(root, 'out/integration/suite.js')}`,
    `--user-data-dir=${path.join(tmp, 'user')}`,
    `--extensions-dir=${path.join(tmp, 'ext')}`,
    '--disable-extensions',
    '--new-window',
  ],
  // drop VSCODE_* / ELECTRON_* inherited from a running VS Code, or the CLI hands the job to that instance
  { stdio: 'inherit', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VSCODE_|ELECTRON_)/.test(k))) },
);
process.exit(r.status ?? 1);
