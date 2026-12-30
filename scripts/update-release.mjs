// Makes the files the in-app update reads: the macOS update package and latest.json, signed with the release key.
//   node scripts/update-release.mjs --app <마크다움.app> [--x64 <setup.exe>] [--arm64 <setup.exe>] --out <folder>
// Upload the package and latest.json to the Mac release (v<version>, the one marked Latest). Upload latest.json last:
// the moment it is there, every running app offers the version.
// Key: ~/.config/markdaum-release/updater.key, its password in the login keychain (markdaum-updater-key). Never commit either.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values: args } = parseArgs({ options: {
  app: { type: 'string' }, x64: { type: 'string' }, arm64: { type: 'string' }, out: { type: 'string' },
  version: { type: 'string' }, base: { type: 'string', default: 'https://github.com/VIsion-Hub-KR/markdown-actually/releases/download' },
} });
const stop = message => { console.error(message); process.exit(1); };
if (!args.app || !args.out) stop('--app과 --out이 필요합니다.');
const run = (command, list, options = {}) => execFileSync(command, list, { encoding: 'utf8', ...options }).trim();

const config = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const version = args.version ?? config.version;
// The same version's text is bundled for offline display after the restart.
const changes = JSON.parse(readFileSync(join(root, 'src/releaseNotes.json'), 'utf8'))[version];
if (!Array.isArray(changes) || !changes.length || changes.some(line => typeof line !== 'string' || !line.trim() || /[\r\n]/.test(line))) {
  stop(`src/releaseNotes.json에 ${version}의 변경 내용을 항목별로 입력해 주세요.`);
}
const notes = changes.join('\n');
if ([...notes].length > 2000) stop('업데이트 알림은 2,000자 이내로 작성해 주세요.');
const app = resolve(args.app), out = resolve(args.out);
const built = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', join(app, 'Contents/Info.plist')]);
if (built !== version) stop(`앱의 버전(${built})이 배포할 버전(${version})과 다릅니다.`);
for (const [name, file] of [['x64', args.x64], ['arm64', args.arm64]]) {
  if (file && basename(file) !== `MarkdownActually-${version}-Windows-${name}-setup.exe`) stop(`${name} 설치 파일 이름이 올린 이름과 다릅니다: ${basename(file)}`);
}
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);

const key = join(homedir(), '.config/markdaum-release/updater.key');
if (!existsSync(key)) stop('업데이트 서명 키가 없습니다.');
if (readFileSync(`${key}.pub`, 'utf8').trim() !== config.plugins.updater.pubkey) stop('서명 키가 앱에 든 공개 키와 짝이 아닙니다.');
const password = run('/usr/bin/security', ['find-generic-password', '-a', 'updater', '-s', 'markdaum-updater-key', '-w']);
const work = mkdtempSync(join(tmpdir(), 'markdaum-sign-'));
// Signed on a copy, so no .sig file is left next to the installers.
function signature(file) {
  const copy = join(work, basename(file));
  copyFileSync(file, copy);
  run(join(root, 'node_modules/.bin/tauri'), ['signer', 'sign', '-f', key, '--app-version', version, copy], { cwd: work, env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password }, stdio: ['ignore', 'pipe', 'pipe'] });
  return readFileSync(`${copy}.sig`, 'utf8').trim();
}

try {
  mkdirSync(out, { recursive: true });
  const archive = join(out, `MarkdownActually-${version}-macOS-universal.app.tar.gz`);
  // No AppleDouble (._*) entries or owner names: the archive holds the app only.
  run('/usr/bin/tar', ['--no-xattrs', '--no-mac-metadata', '--uid', '0', '--gid', '0', '--uname', '', '--gname', '', '-czf', archive, '-C', dirname(app), basename(app)], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const mac = { signature: signature(archive), url: `${args.base}/v${version}/${basename(archive)}` };
  const platforms = { 'darwin-aarch64': mac, 'darwin-x86_64': mac };
  for (const [platform, file] of [['windows-x86_64', args.x64], ['windows-aarch64', args.arm64]]) {
    if (file) platforms[platform] = { signature: signature(resolve(file)), url: `${args.base}/v${version}-windows/${basename(file)}` };
  }
  writeFileSync(join(out, 'latest.json'), `${JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms }, null, 2)}\n`);
  console.log(`${archive}\n${join(out, 'latest.json')}\n대상: ${Object.keys(platforms).join(', ')}`);
} finally { rmSync(work, { recursive: true, force: true }); }
