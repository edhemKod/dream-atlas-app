// Packages the Dream Atlas desktop app into dist/ for this platform, or for the one given:
//   npm run build:app
//   npm run build:app -- --platform=darwin --arch=arm64
import { execSync } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'app');
const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1];
const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
const platform = arg('platform') || process.platform;
const arch = arg('arch') || process.arch;

execSync('node scripts/sync-core.mjs', { cwd: app, stdio: 'inherit' });
mkdirSync(join(root, 'dist'), { recursive: true });

const out = await packager({
  dir: app,
  out: join(root, 'dist'),
  name: pkg.productName,
  appVersion: pkg.version,
  electronVersion: pkg.devDependencies.electron.replace(/^[\^~]/, ''),
  platform,
  arch,
  icon: join(app, 'assets', platform === 'win32' ? 'icon.ico' : 'icon.png'),
  asar: true,
  overwrite: true,
  prune: true,
  // The app has no runtime dependencies, so node_modules (Electron itself) stays out.
  ignore: [/^\/node_modules(\/|$)/, /^\/test(\/|$)/, /^\/scripts(\/|$)/, /\.db(-wal|-shm)?$/],
});
console.log('Built', out.join(', '));
