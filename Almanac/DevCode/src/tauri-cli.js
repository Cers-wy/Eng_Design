import { run } from '@tauri-apps/cli';

const args = process.argv.slice(2);
if (args[0] === 'dev' || (args[0] === 'build' && args.includes('--debug'))) {
  const bundle = { icon: ['icons/dev/256x256.png', 'icons/dev/icon.icns', 'icons/dev/icon.ico'] };
  if (process.platform === 'win32') bundle.windows = { nsis: { installerIcon: 'icons/dev/icon.ico' } };
  args.splice(1, 0, '--config', JSON.stringify({ identifier: 'app.engdesign.development', bundle }));
}
await run(args, 'npm run tauri --');
