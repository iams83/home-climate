import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { configurationFixture } from '../config-fixture.mjs';
import { productPermissions } from '../../infra/dist/product.js';
async function fixture(t, resource) {
  const root = await configurationFixture(t);
  await mkdir(resolve(root, 'product/definition'), { recursive: true });
  await mkdir(resolve(root, '.generated/product'), { recursive: true });
  await writeFile(
    resolve(root, 'product/template.json'),
    JSON.stringify({ mode: 'product', templateApi: 2 }),
  );
  await writeFile(
    resolve(root, 'product/definition/index.cjs'),
    "exports.definition={templateApi:2,configVersion:1,publicSchema:{safeParse(){}},serverSchema:{safeParse(){}},secretAliases:[],destinations:['aws']};",
  );
  await writeFile(
    resolve(root, '.generated/product/infra.cjs'),
    `exports.infrastructure={permissions:()=>({runtime:[{actions:['dynamodb:Query'],resources:[${JSON.stringify(resource)}]}],foundation:[],application:[]})};`,
  );
  return {
    rootDir: root,
    project: { name: 'isolated-app' },
    environment: 'dev',
    aws: { accountId: '123456789012', region: 'eu-west-1' },
    names: { stem: 'isolated-app-dev' },
  };
}
test('producto IAM: permiso declarado para el recurso propio', async (t) => {
  const arn = 'arn:aws:dynamodb:eu-west-1:123456789012:table/isolated-app-dev-orders';
  const c = await fixture(t, arn);
  assert.deepEqual(
    productPermissions(c, 'runtime').map((statement) => statement.toJSON()),
    [{ Effect: 'Allow', Action: 'dynamodb:Query', Resource: arn }],
  );
  assert.deepEqual(productPermissions(c, 'foundation'), []);
});
test('producto IAM: rechaza otra cuenta, región, proyecto y permisos globales', async (t) => {
  for (const arn of [
    '*',
    'arn:aws:dynamodb:eu-west-1:999999999999:table/isolated-app-dev-orders',
    'arn:aws:dynamodb:us-east-1:123456789012:table/isolated-app-dev-orders',
    'arn:aws:dynamodb:eu-west-1:123456789012:table/another-app-dev-orders',
  ]) {
    const c = await fixture(t, arn);
    assert.throws(() => productPermissions(c, 'runtime'), /PRODUCT_IAM_OUTSIDE_PROJECT/);
  }
});
