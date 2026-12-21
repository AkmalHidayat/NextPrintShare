const fs = require('node:fs');
const path = require('node:path');

const hostDir = __dirname;
const bundledDir = path.join(hostDir, 'bundled');

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing build directory: ${src}. Run package builds first.`);
  }
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (!entry.name.endsWith('.map')) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.rmSync(bundledDir, { recursive: true, force: true });

const webIndexPath = path.resolve(hostDir, '../web/dist/index.html');
if (!fs.existsSync(webIndexPath)) {
  throw new Error(`Missing web build artifact: ${webIndexPath}. Run npm run build:all first.`);
}

const binName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
const cloudflaredPath = path.resolve(hostDir, '../server/bin', binName);
if (!fs.existsSync(cloudflaredPath) || fs.statSync(cloudflaredPath).size < 1024 * 1024) {
  const msg = `Missing or invalid ${binName} at ${cloudflaredPath}.`;
  if (process.env.CI) {
    throw new Error(msg);
  }
  console.warn(`[host-desktop] WARNING: ${msg}`);
}

copyDirRecursive(
  path.resolve(hostDir, '../server/dist'),
  path.join(bundledDir, 'server', 'dist')
);
copyDirRecursive(
  path.resolve(hostDir, '../common/dist'),
  path.join(bundledDir, 'common', 'dist')
);
fs.copyFileSync(
  path.resolve(hostDir, '../common/package.json'),
  path.join(bundledDir, 'common', 'package.json')
);

console.log('[host-desktop] Bundled server/dist and common/dist into ./bundled successfully.');
