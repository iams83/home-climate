import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createProductBackend } = require('../../../.generated/product/backend.cjs');
test('la identidad privada utiliza el principal validado por la plataforma', async () => {
  const routes = [];
  await createProductBackend({
    routes: { register: (spec, handler) => routes.push({ spec, handler }) },
    configuration: { public: { title: 'Proyecto' }, server: {} },
  });
  const identity = routes.find((route) => route.spec.path === '/identity');
  assert.equal(identity.spec.access, 'session');
  assert.deepEqual(
    await identity.handler({ principal: { issuer: 'https://example.test', subject: 'alice' } }),
    { issuer: 'https://example.test', subject: 'alice' },
  );
});
