import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { resolve } from 'node:path';
import { loadConfig } from '../packages/config/dist/index.js';
import { createApp } from '../apps/backend/dist/app.js';
import { doubles } from './helpers.mjs';
import { configurationLayers, configurationFixture } from './config-fixture.mjs';

const sourceRoot = resolve(import.meta.dirname, '..');
const root = await configurationFixture({ after });
const baseConfig = loadConfig({
  rootDir: root,
  layerContents: configurationLayers(root),
  environment: 'dev',
  env: {},
});

test('Swagger: HTML y archivos propios, CSP sin scripts inline, raíz/subcarpeta y API sin SPA', async () => {
  for (const base of ['', '/demo']) {
    const config = loadConfig({
      rootDir: root,
      environment: 'dev',
      env: {},
      layerContents: {
        ...configurationLayers(root),
        [resolve(root, 'config/deployments/dev/local.yaml')]:
          `app:\n  publicUrl: http://localhost:3000${base}\n`,
      },
    });
    const instance = createApp(
      { ...config, rootDir: sourceRoot },
      { services: doubles(), serveFrontend: false },
    );
    try {
      for (const suffix of ['', '/']) {
        const response = await instance.app.request(`${base}/api/docs${suffix}`);
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), /text\/html/);
        assert.match(response.headers.get('content-security-policy'), /script-src 'self';/);
        const html = await response.text();
        assert.ok(html.includes(`src="${base}/api/docs/swagger-initializer.js"`));
        assert.ok(!html.includes('https://'));
        assert.ok(
          !/<script(?:\s[^>]*)?>/.test(html.replace(/<script src="[^"]+"><\/script>/g, '')),
        );
      }
      for (const file of ['swagger-ui.css', 'swagger-ui-bundle.js', 'swagger-initializer.js']) {
        const asset = await instance.app.request(`${base}/api/docs/${file}`);
        assert.equal(asset.status, 200);
        assert.match(
          asset.headers.get('content-type'),
          file.endsWith('.css') ? /text\/css/ : /text\/javascript/,
        );
        assert.ok((await asset.text()).length > 100);
      }
      const spec = await (await instance.app.request(`${base}/api/openapi.json`)).json();
      assert.deepEqual(spec.servers, [{ url: '/' }]);
      assert.ok(spec.paths[`${base}/api/hello`]);
      assert.equal(spec.paths[`${base}/api/docs`], undefined);
      const missing = await instance.app.request(`${base}/api/docs/missing.js`);
      assert.equal(missing.status, 404);
      assert.match(missing.headers.get('content-type'), /application\/json/);
    } finally {
      await instance.close();
    }
  }
});

test('Swagger Try it out: cookies, CSRF de sesión actual, sin validator externo y sin otros destinos', async () => {
  const instance = createApp(baseConfig, { services: doubles(), serveFrontend: false });
  try {
    const script = await (await instance.app.request('/api/docs/swagger-initializer.js')).text();
    let options,
      session = { authenticated: true, csrfToken: 'test-csrf' },
      calls = 0;
    runInNewContext(script, {
      URL,
      window: {
        location: { href: 'http://localhost:3000/api/docs', origin: 'http://localhost:3000' },
        addEventListener(event, callback) {
          assert.equal(event, 'DOMContentLoaded');
          callback();
        },
      },
      SwaggerUIBundle(config) {
        options = config;
      },
      async fetch(url, options) {
        assert.equal(url, '/api/auth/session');
        assert.equal(options.credentials, 'same-origin');
        calls++;
        return {
          ok: true,
          async json() {
            return session;
          },
        };
      },
    });
    assert.equal(options.validatorUrl, null);
    const get = await options.requestInterceptor({ url: '/api/hello', method: 'GET' });
    assert.equal(get.credentials, 'same-origin');
    assert.equal(calls, 0);
    const put = await options.requestInterceptor({ url: '/api/product/note', method: 'PUT' });
    assert.equal(put.headers['X-CSRF-Token'], 'test-csrf');
    session = { authenticated: true, csrfToken: 'renewed-test-csrf' };
    const post = await options.requestInterceptor({ url: '/api/auth/logout', method: 'POST' });
    assert.equal(post.headers['X-CSRF-Token'], 'renewed-test-csrf');
    session = { authenticated: false };
    const beforeApiKey = calls;
    const application = await options.requestInterceptor({
      url: '/api/product/application-echo',
      method: 'POST',
      headers: { 'x-api-key': 'fixture.' + 'k'.repeat(43) },
    });
    assert.equal(application.headers['X-CSRF-Token'], undefined);
    assert.equal(calls, beforeApiKey, 'API keys do not fetch an interactive session');
    await assert.rejects(
      options.requestInterceptor({
        url: 'https://another.example/api/product/application-echo',
        method: 'POST',
        headers: { 'X-API-Key': 'fixture.' + 'k'.repeat(43) },
      }),
      /esta web/,
    );
    await assert.rejects(
      options.requestInterceptor({ url: '/api/product/note', method: 'PUT' }),
      /Inicia sesión/,
    );
    await assert.rejects(
      options.requestInterceptor({ url: 'https://another.example/api/hello', method: 'GET' }),
      /esta web/,
    );
    await assert.rejects(options.requestInterceptor({ url: '/other', method: 'GET' }), /esta web/);
  } finally {
    await instance.close();
  }
});
