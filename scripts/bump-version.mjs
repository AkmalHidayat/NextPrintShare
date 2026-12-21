import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const targetArg = args.find((a) => !a.startsWith('-'));
const dryRun = args.includes('--dry-run');
const syncWasmer = args.includes('--sync-wasmer');

const PACKAGE_FILES = [
  'package.json',
  'packages/common/package.json',
  'packages/server/package.json',
  'packages/web/package.json',
  'packages/host-desktop/package.json',
  'packages/client-desktop/package.json',
];

function bumpSemver(current, mode) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(current || '').trim());
  if (!match) {
    throw new Error(`Versi tidak valid: ${current}`);
  }
  let major = Number(match[1]);
  let minor = Number(match[2]);
  let patch = Number(match[3]);

  if (mode === 'patch') {
    patch += 1;
  } else if (mode === 'minor') {
    minor += 1;
    patch = 0;
  } else if (mode === 'major') {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (/^\d+\.\d+\.\d+$/.test(mode)) {
    return mode;
  } else {
    throw new Error(`Argumen versi harus patch | minor | major | X.Y.Z (diterima: ${mode})`);
  }

  return `${major}.${minor}.${patch}`;
}

if (!targetArg) {
  console.error('Penggunaan: node scripts/bump-version.mjs <patch|minor|major|X.Y.Z> [--dry-run] [--sync-wasmer]');
  process.exit(1);
}

const rootPkgPath = path.join(repoRoot, 'package.json');
const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
const currentVersion = rootPkg.version || '2.0.0';
const nextVersion = bumpSemver(currentVersion, targetArg);

console.log(`[bump-version] ${currentVersion} -> ${nextVersion}${dryRun ? ' (dry-run)' : ''}`);

for (const relPath of PACKAGE_FILES) {
  const absPath = path.join(repoRoot, relPath);
  if (!fs.existsSync(absPath)) continue;
  const raw = fs.readFileSync(absPath, 'utf8');
  const parsed = JSON.parse(raw);
  const oldVer = parsed.version;
  parsed.version = nextVersion;
  if (!dryRun) {
    fs.writeFileSync(absPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  }
  console.log(`  - ${relPath}: ${oldVer} -> ${nextVersion}`);
}

if (syncWasmer) {
  const wasmerPath = path.join(repoRoot, 'packages/bridge-wasmer/wasmer.toml');
  if (fs.existsSync(wasmerPath)) {
    const toml = fs.readFileSync(wasmerPath, 'utf8');
    const updated = toml.replace(
      /(\[package\][\s\S]*?^\s*version\s*=\s*")[^"]+(")/m,
      `$1${nextVersion}$2`
    );
    if (!dryRun) {
      fs.writeFileSync(wasmerPath, updated, 'utf8');
    }
    console.log(`  - packages/bridge-wasmer/wasmer.toml -> ${nextVersion}`);
  }
}
