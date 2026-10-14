import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
const source = await readFile(
  new URL('../utils/deploy-assistant/plan-runner.ts', import.meta.url),
  'utf8',
);
export const { createPlanRunner, isPlanRunning } = await import(
  'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64')
);
