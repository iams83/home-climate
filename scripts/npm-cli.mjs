import { access, realpath } from 'node:fs/promises';
import { delimiter, dirname, resolve } from 'node:path';

export async function findNpmCli(env) {
  const bases = [dirname(process.execPath), ...(env.PATH || env.Path || '').split(delimiter)];
  const candidates = bases.flatMap((base) => [
    resolve(base, 'node_modules/npm/bin/npm-cli.js'),
    resolve(base, '../lib/node_modules/npm/bin/npm-cli.js'),
  ]);
  for (const base of bases) {
    try {
      const executable = await realpath(
        resolve(base, process.platform === 'win32' ? 'npm.cmd' : 'npm'),
      );
      candidates.push(resolve(dirname(executable), 'npm-cli.js'));
    } catch {
      /* try the next known npm layout */
    }
  }
  for (const path of [env.npm_execpath, ...candidates].filter(Boolean)) {
    try {
      await access(path);
      return path;
    } catch {
      /* try the next candidate */
    }
  }
}
