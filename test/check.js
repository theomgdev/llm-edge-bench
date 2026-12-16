import { readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

for (const dir of ['core', 'web/core', 'web/js', 'test']) {
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    execFileSync(process.execPath, ['--check', dir + '/' + file], { stdio: 'inherit' });
  }
}
