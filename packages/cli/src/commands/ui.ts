import { Command } from 'commander';
import { spawn } from 'child_process';
import { resolve } from 'path';

export async function uiCommand() {
  console.log('🚀 Starting obsurve UI dashboard...\n');

  // Assuming we're running from root or packages/cli/dist
  const webDir = resolve(process.cwd(), 'packages/web');

  console.log('Building web assets...');
  const build = spawn('npm', ['run', 'build'], {
    cwd: webDir,
    stdio: 'inherit',
    shell: true,
  });

  build.on('exit', (code) => {
    if (code !== 0) {
      console.error('Failed to build web assets');
      process.exit(1);
    }

    console.log('\n✨ Starting preview server...\n');
    const preview = spawn('npm', ['run', 'preview'], {
      cwd: webDir,
      stdio: 'inherit',
      shell: true,
    });

    preview.on('exit', (code) => {
      process.exit(code || 0);
    });
  });
}
