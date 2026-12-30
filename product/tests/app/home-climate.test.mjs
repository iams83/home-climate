import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { createHomeClimateBackend } = require('../../../.generated/product/backend.cjs');
const { definition } = require('../../definition/index.cjs');

// Fixed UTC instant: 2026-07-15 10:00:00 UTC (Wednesday)
const BASE_NOW_SEC = Math.floor(Date.UTC(2026, 6, 15, 10, 0, 0) / 1000);

function buildMockForecastResponse(startEpochSec, { winter = false } = {}) {
  const times = [];
  const temps = [];
  const hums = [];
  const precips = [];
  const winds = [];
  const codes = [];
  const rads = [];
  const firstSlot = startEpochSec - 2 * 3600;
  for (let i = 0; i < 192; i++) {
    const ts = firstSlot + i * 15 * 60;
    const hourUtc = new Date(ts * 1000).getUTCHours();
    const temp = winter
      ? 7 + Math.sin(((hourUtc - 6) / 24) * Math.PI * 2) * 3.5
      : 18 + Math.sin(((hourUtc - 6) / 24) * Math.PI * 2) * 8;
    times.push(ts);
    temps.push(Math.round(temp * 10) / 10);
    hums.push(48);
    precips.push(0);
    winds.push(8);
    codes.push(0);
    rads.push(hourUtc >= 7 && hourUtc <= 19 ? 450 : 0);
  }
  const day0 = Math.floor(startEpochSec / 86400) * 86400;
  const day1 = day0 + 86400;
  return {
    current: {
      time: startEpochSec,
      temperature_2m: winter ? 8.5 : 22.4,
      apparent_temperature: winter ? 7.8 : 22.0,
      relative_humidity_2m: 46,
      wind_speed_10m: 9.5,
      precipitation: 0,
      weather_code: 0,
      is_day: 1,
    },
    minutely_15: {
      time: times,
      temperature_2m: temps,
      relative_humidity_2m: hums,
      precipitation: precips,
      wind_speed_10m: winds,
      weather_code: codes,
      shortwave_radiation: rads,
    },
    daily: {
      time: [day0, day1],
      temperature_2m_max: winter ? [10.5, 11.0] : [29.0, 27.5],
      temperature_2m_min: winter ? [3.5, 4.0] : [15.0, 14.5],
      sunrise: [day0 + 5 * 3600, day1 + 5 * 3600],
      sunset: [day0 + 20 * 3600, day1 + 20 * 3600],
    },
  };
}

function buildMockAirQualityResponse(startEpochSec) {
  const times = [];
  const aqis = [];
  const grass = [];
  const firstHour = startEpochSec - 2 * 3600;
  for (let h = 0; h < 48; h++) {
    times.push(firstHour + h * 3600);
    aqis.push(28);
    grass.push(12);
  }
  return {
    current: {
      european_aqi: 28,
      pm2_5: 6.4,
      grass_pollen: 12,
      olive_pollen: 4,
      birch_pollen: 0,
    },
    hourly: {
      time: times,
      european_aqi: aqis,
      grass_pollen: grass,
      olive_pollen: grass,
      birch_pollen: grass,
    },
  };
}

function createMockFetcher(getNowSec, options = {}) {
  return async (url) => {
    const u = String(url);
    if (u.startsWith('https://api.open-meteo.com/v1/forecast')) {
      return Response.json(buildMockForecastResponse(getNowSec(), options));
    }
    if (u.startsWith('https://air-quality-api.open-meteo.com/v1/air-quality')) {
      return Response.json(buildMockAirQualityResponse(getNowSec()));
    }
    if (u.startsWith('https://geocoding-api.open-meteo.com/v1/search')) {
      return Response.json({
        results: [
          {
            name: 'Coslada',
            admin1: 'Madrid',
            country_code: 'ES',
            latitude: 40.4238,
            longitude: -3.5613,
            timezone: 'Europe/Madrid',
          },
        ],
      });
    }
    return new Response('Not found', { status: 404 });
  };
}

async function createHarness(initialNowSec = BASE_NOW_SEC, options = {}) {
  let nowSec = initialNowSec;
  const storage = new Map();
  const routes = [];
  const disposers = [];

  const files = {
    async check() {},
    async get(key) {
      return storage.get(key);
    },
    async put(key, data) {
      storage.set(key, new Uint8Array(data));
    },
    async delete(key) {
      storage.delete(key);
    },
  };

  const backend = createHomeClimateBackend({
    fetcher: createMockFetcher(() => nowSec, options),
    nowMs: () => nowSec * 1000,
  });

  await backend({
    runtime: {
      rootDir: resolve(import.meta.dirname, '../../..'),
      homeDir: resolve(import.meta.dirname, '../../..'),
      apiBase: '/api',
      origin: 'http://localhost:3000',
      destination: 'local',
    },
    capabilities: { files: true, database: false, auth: false },
    routes: {
      register(spec, handler) {
        routes.push({ spec, handler });
      },
    },
    documents: {},
    files,
    secrets: {},
    configuration: {
      public: { title: 'Clima Hogar', maxProfiles: 10 },
      server: { maxProfiles: 10, weatherCacheSeconds: 900, weatherRetrySeconds: 60, openMeteoTimeoutMs: 5000 },
    },
    environment: 'main',
    project: 'home-climate',
    onDispose(fn) {
      disposers.push(fn);
    },
  });

  async function call(method, path, { params = {}, query = {}, input } = {}) {
    const route = routes.find((r) => r.spec.method === method && r.spec.path === path);
    assert.ok(route, `Ruta no encontrada: ${method.toUpperCase()} ${path}`);
    assert.equal(route.spec.access, 'public');
    const parsedInput = route.spec.input ? route.spec.input.parse(input) : undefined;
    const rawOut = await route.handler({
      request: new Request('http://localhost:3000/api/product' + path),
      params,
      query,
      input: parsedInput,
    });
    return route.spec.output.parse(rawOut);
  }

  return {
    call,
    storage,
    setNowSec(next) {
      nowSec = next;
    },
    async close() {
      for (const fn of disposers) await fn();
    },
  };
}

test('home-climate: perfil nuevo trabaja en UTC por defecto sin crear ficheros hasta guardar', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());

  const initial = await h.call('get', '/profiles/{profile}/view', { params: { profile: 'casa' } });
  assert.equal(initial.profile.id, 'casa');
  assert.equal(initial.profile.exists, false);
  assert.equal(initial.settings.tzIana, 'UTC');
  assert.equal(initial.header.tzIana, 'UTC');
  assert.equal(initial.header.clockText, '10:00');
  assert.equal(initial.profileLimit.count, 0);
  assert.equal(initial.profileLimit.max, 10);
  assert.equal(initial.profileLimit.canCreate, true);
  assert.equal(initial.current.available, true);
  assert.equal(initial.chart.available, true);
  assert.equal(initial.chart.points.length, 96);
  assert.ok(initial.chart.minTempC <= initial.current.todayMinC);
  assert.ok(initial.chart.maxTempC >= initial.current.todayMaxC);
  assert.equal(initial.chart.points[0].hm, '00:00');
  assert.equal(initial.chart.points[0].shade, 'past');
  assert.equal(initial.chart.points[39].shade, 'past');
  assert.notEqual(initial.chart.points[40].shade, 'past');
  assert.equal(initial.forecast.rows.length, 7);

  // No files created on read-only visit
  assert.equal(h.storage.size, 0);

  // Invalid timezone rejected
  await assert.rejects(
    h.call('put', '/profiles/{profile}/config', {
      params: { profile: 'casa' },
      input: { tzIana: 'Mars/Olympus' },
    }),
    (err) => err.status === 400 && err.code === 'INVALID_TIMEZONE',
  );

  // Saving config creates exactly two profile files (config.json + state.json) plus _index.json
  const saved = await h.call('put', '/profiles/{profile}/config', {
    params: { profile: 'casa' },
    input: { cityName: 'Coslada', tzIana: 'Europe/Madrid', comfortTargetC: 22 },
  });
  assert.equal(saved.profile.exists, true);
  assert.equal(saved.settings.tzIana, 'Europe/Madrid');
  assert.equal(saved.header.tzIana, 'Europe/Madrid');
  // 10:00 UTC in July is 12:00 CEST
  assert.equal(saved.header.clockText, '12:00');
  assert.equal(saved.profileLimit.count, 1);

  assert.equal(h.storage.has('profiles/casa/config.json'), true);
  assert.equal(h.storage.has('profiles/casa/state.json'), true);
  assert.equal(h.storage.has('profiles/_index.json'), true);

  // Actions update shared state (windows open -> 20 min later close -> ventilatedTodayMin = 20)
  const opened = await h.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'casa' },
    input: { action: 'toggle_windows' },
  });
  assert.equal(opened.windows.isOpen, true);
  assert.equal(opened.state.windowsChangedAt, BASE_NOW_SEC);

  h.setNowSec(BASE_NOW_SEC + 20 * 60);
  const closed = await h.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'casa' },
    input: { action: 'toggle_windows' },
  });
  assert.equal(closed.windows.isOpen, false);
  assert.equal(closed.windows.ventilatedTodayMin, 20);
  assert.equal(closed.state.ventilatedTodaySec, 1200);

  // Blinds toggle & geocode proxy
  const blinds = await h.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'casa' },
    input: { action: 'toggle_blinds' },
  });
  assert.equal(blinds.blinds.isClosed, true);

  const geo = await h.call('get', '/geocode', { query: { q: 'Coslada' } });
  assert.equal(geo.results[0].name, 'Coslada');
  assert.equal(geo.results[0].tzIana, 'Europe/Madrid');
});

test('home-climate: límite máximo de 10 perfiles bloquea el 11º pero permite editar los existentes', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());

  for (let i = 1; i <= 10; i++) {
    const view = await h.call('put', '/profiles/{profile}/config', {
      params: { profile: `perfil-${i}` },
      input: { cityName: `Casa ${i}` },
    });
    assert.equal(view.profileLimit.count, i);
  }

  const view11 = await h.call('get', '/profiles/{profile}/view', {
    params: { profile: 'perfil-11' },
  });
  assert.equal(view11.profile.exists, false);
  assert.equal(view11.profileLimit.count, 10);
  assert.equal(view11.profileLimit.canCreate, false);

  await assert.rejects(
    h.call('put', '/profiles/{profile}/config', {
      params: { profile: 'perfil-11' },
      input: { cityName: 'Bloqueado' },
    }),
    (err) => err.status === 403 && err.code === 'PROFILE_LIMIT_REACHED',
  );

  await assert.rejects(
    h.call('post', '/profiles/{profile}/actions', {
      params: { profile: 'perfil-11' },
      input: { action: 'toggle_blinds' },
    }),
    (err) => err.status === 403 && err.code === 'PROFILE_LIMIT_REACHED',
  );

  assert.equal(h.storage.has('profiles/perfil-11/config.json'), false);
  assert.equal(h.storage.has('profiles/perfil-11/state.json'), false);

  // Updating an existing profile continues to work
  const updated1 = await h.call('put', '/profiles/{profile}/config', {
    params: { profile: 'perfil-1' },
    input: { comfortTargetC: 23 },
  });
  assert.equal(updated1.settings.comfortTargetC, 23);
});

test('home-climate: en invierno (días fríos) sugiere 8 minutos de ventilación en lugar de 30', async (t) => {
  const winterNow = Math.floor(Date.UTC(2026, 11, 30, 12, 0, 0) / 1000);
  const h = await createHarness(winterNow, { winter: true });
  t.after(() => h.close());

  const view = await h.call('get', '/profiles/{profile}/view', { params: { profile: 'invierno' } });
  assert.equal(view.settings.ventTargetMin, 30);
  assert.equal(view.windows.ventTargetMin, 8);
  assert.equal(view.windows.remainingVentMin, 8);
  assert.match(view.forecast.todayLine, /0\/8m/);

  // Opening windows and waiting 8 minutes completes daily target and prompts to close (warn/orange)
  await h.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'invierno' },
    input: { action: 'toggle_windows' },
  });
  h.setNowSec(winterNow + 8 * 60);
  const after8 = await h.call('get', '/profiles/{profile}/view', { params: { profile: 'invierno' } });
  assert.equal(after8.windows.remainingVentMin, 0);
  assert.equal(after8.windows.action, 'CloseNow');
  assert.equal(after8.windows.tone, 'warn');
  assert.equal(after8.windows.headline, '¡CIERRA!');
  // Closing windows brings them back into desired state (ok/green)
  const closedAgain = await h.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'invierno' },
    input: { action: 'toggle_windows' },
  });
  assert.equal(closedAgain.windows.tone, 'ok');
});

test('home-climate: definición y configuración restringen destinos a local y dinahosting sin AWS', () => {
  assert.deepEqual(definition.destinations, ['local', 'dinahosting']);
  assert.deepEqual(definition.secretAliases, []);
  const baseYaml = readFileSync(resolve(import.meta.dirname, '../../config/base.yaml'), 'utf8');
  assert.match(baseYaml, /aws:\s*\r?\n\s*enable:\s*false/);
});
