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

test('home-climate: en invierno (días fríos) usa pulsos cortos de 8 minutos (2 pulsos por defecto o 1 si se desactiva)', async (t) => {
  const winterNow = Math.floor(Date.UTC(2026, 11, 30, 12, 0, 0) / 1000);
  const h = await createHarness(winterNow, { winter: true });
  t.after(() => h.close());

  // Default split-pulse mode: 2 x 8 min = 16 min daily target, each pulse prompts CloseNow at 8 min
  const splitView = await h.call('get', '/profiles/{profile}/view', { params: { profile: 'invierno' } });
  assert.equal(splitView.settings.ventTargetMin, 30);
  assert.equal(splitView.settings.ventSplitEnabled, true);
  assert.equal(splitView.windows.ventTargetMin, 16);
  assert.equal(splitView.windows.remainingVentMin, 16);
  assert.match(splitView.forecast.todayLine, /0\/16m/);

  // Opening windows and waiting 8 minutes completes Pulse 1 and prompts to close (warn/orange)
  await h.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'invierno' },
    input: { action: 'toggle_windows' },
  });
  h.setNowSec(winterNow + 8 * 60);
  const after8 = await h.call('get', '/profiles/{profile}/view', { params: { profile: 'invierno' } });
  assert.equal(after8.windows.action, 'CloseNow');
  assert.equal(after8.windows.tone, 'warn');
  assert.equal(after8.windows.headline, '¡CIERRA!');
  assert.match(after8.windows.detail, /Pulso 1\/2/);

  // Closing windows enters cooldown (>= 4h gap) waiting for Pulse 2 (ok/green)
  const closedAgain = await h.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'invierno' },
    input: { action: 'toggle_windows' },
  });
  assert.equal(closedAgain.windows.tone, 'ok');
  assert.equal(closedAgain.windows.action, 'WaitToday');
  assert.match(closedAgain.windows.detail, /Pulso 2\/2/);

  // Single-pulse mode (ventSplitEnabled: false) keeps single 8-min winter target
  const singleView = await h.call('put', '/profiles/{profile}/config', {
    params: { profile: 'invierno-simple' },
    input: { ventSplitEnabled: false },
  });
  assert.equal(singleView.windows.ventTargetMin, 8);
  assert.equal(singleView.windows.remainingVentMin, 8);
  assert.match(singleView.forecast.todayLine, /0\/8m/);
});

test('home-climate: definición y configuración restringen destinos a local y dinahosting sin AWS', () => {
  assert.deepEqual(definition.destinations, ['local', 'dinahosting']);
  assert.deepEqual(definition.secretAliases, []);
  const baseYaml = readFileSync(resolve(import.meta.dirname, '../../config/base.yaml'), 'utf8');
  assert.match(baseYaml, /aws:\s*\r?\n\s*enable:\s*false/);
});

function buildCustomForecast(startEpochSec, overrides = {}) {
  const {
    tempFn = () => 22,
    humFn = () => 45,
    precipFn = () => 0,
    windFn = () => 8,
    codeFn = () => 0,
    ghiFn = () => 400,
    dniFn = () => 600,
    dhiFn = () => 90,
    currentTemp = 22,
    currentHum = 45,
    currentPrecip = 0,
    currentWind = 8,
    currentCode = 0,
    isDay = 1,
    pastDays = [],
    todayMax = 32,
    todayMin = 17,
    tomorrowMax = 30,
    tomorrowMin = 16,
    sunriseOffsetSec = 5 * 3600,
    sunsetOffsetSec = 20 * 3600,
  } = overrides;

  const day0 = Math.floor(startEpochSec / 86400) * 86400;
  const times = [];
  const temps = [];
  const hums = [];
  const precips = [];
  const winds = [];
  const codes = [];
  const rads = [];
  const dnis = [];
  const dhis = [];

  const firstSlot = day0 - 2 * 3600;
  for (let i = 0; i < 208; i++) {
    const ts = firstSlot + i * 15 * 60;
    times.push(ts);
    temps.push(tempFn(ts));
    hums.push(humFn(ts));
    precips.push(precipFn(ts));
    winds.push(windFn(ts));
    codes.push(codeFn(ts));
    rads.push(ghiFn(ts));
    dnis.push(dniFn(ts));
    dhis.push(dhiFn(ts));
  }

  const dailyTimes = [];
  const dailyMaxs = [];
  const dailyMins = [];
  const sunrises = [];
  const sunsets = [];

  for (let idx = pastDays.length; idx >= 1; idx--) {
    const p = pastDays[pastDays.length - idx];
    const dTs = day0 - idx * 86400;
    dailyTimes.push(dTs);
    dailyMaxs.push(p.max);
    dailyMins.push(p.min);
    sunrises.push(dTs + sunriseOffsetSec);
    sunsets.push(dTs + sunsetOffsetSec);
  }
  const day1 = day0 + 86400;
  dailyTimes.push(day0, day1);
  dailyMaxs.push(todayMax, tomorrowMax);
  dailyMins.push(todayMin, tomorrowMin);
  sunrises.push(day0 + sunriseOffsetSec, day1 + sunriseOffsetSec);
  sunsets.push(day0 + sunsetOffsetSec, day1 + sunsetOffsetSec);

  return {
    current: {
      time: startEpochSec,
      temperature_2m: currentTemp,
      apparent_temperature: currentTemp,
      relative_humidity_2m: currentHum,
      wind_speed_10m: currentWind,
      precipitation: currentPrecip,
      weather_code: currentCode,
      is_day: isDay,
    },
    minutely_15: {
      time: times,
      temperature_2m: temps,
      relative_humidity_2m: hums,
      precipitation: precips,
      wind_speed_10m: winds,
      weather_code: codes,
      shortwave_radiation: rads,
      direct_normal_irradiance: dnis,
      diffuse_radiation: dhis,
    },
    daily: {
      time: dailyTimes,
      temperature_2m_max: dailyMaxs,
      temperature_2m_min: dailyMins,
      sunrise: sunrises,
      sunset: sunsets,
    },
  };
}

async function createCustomHarness(initialNowSec, forecastOverrides) {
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
    fetcher: async (url) => {
      const u = String(url);
      if (u.startsWith('https://api.open-meteo.com/v1/forecast')) {
        return Response.json(buildCustomForecast(nowSec, forecastOverrides));
      }
      if (u.startsWith('https://air-quality-api.open-meteo.com/v1/air-quality')) {
        return Response.json(buildMockAirQualityResponse(nowSec));
      }
      return new Response('Not found', { status: 404 });
    },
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
    setNowSec(next) {
      nowSec = next;
    },
    async close() {
      for (const fn of disposers) await fn();
    },
  };
}

test('home-climate (Nivel 1): sol rasante de tarde en fachada Oeste cierra persiana incluso con GHI bajo y zona UTC', async (t) => {
  // 2026-07-15 17:30 UTC (19:30 CEST in Madrid): low sun from WNW (~288 deg), low GHI=230 but high DNI=650
  const lateAfternoonUtc = Math.floor(Date.UTC(2026, 6, 15, 17, 30, 0) / 1000);
  const h = await createCustomHarness(lateAfternoonUtc, {
    currentTemp: 24.0,
    tempFn: () => 24.0,
    ghiFn: () => 230,
    dniFn: () => 650,
    dhiFn: () => 85,
    todayMax: 34.0,
    todayMin: 18.0,
    sunsetOffsetSec: 19 * 3600 + 45 * 60,
  });
  t.after(() => h.close());

  // West facade (bit 6 = 64) in UTC timezone must detect direct sun and recommend closing
  const west = await h.call('put', '/profiles/{profile}/config', {
    params: { profile: 'oeste' },
    input: { facadeMask: 1 << 6, tzIana: 'UTC' },
  });
  assert.equal(west.blinds.recommendedClosed, true);
  assert.equal(west.blinds.reason, 'Sol en O');

  // East facade (bit 2 = 4) is in shade at 17:30 UTC and at 24 C stays open
  const east = await h.call('put', '/profiles/{profile}/config', {
    params: { profile: 'este' },
    input: { facadeMask: 1 << 2, tzIana: 'UTC' },
  });
  assert.equal(east.blinds.recommendedClosed, false);
});

test('home-climate (Nivel 1): balance solar en frío diurno distingue día despejado vs muy nublado', async (t) => {
  // Winter noon in Madrid: 2026-12-30 12:00 UTC, 1.5 C outside, North facade (no direct sun, only diffuse)
  const winterNoonUtc = Math.floor(Date.UTC(2026, 11, 30, 12, 0, 0) / 1000);

  // Clear cold day: diffuse vertical irradiance (0.5*120 + 0.1*320 = 92 W/m2) exceeds equilibrium (~27 W/m2)
  const clearH = await createCustomHarness(winterNoonUtc, {
    currentTemp: 1.5,
    tempFn: () => 1.5,
    ghiFn: () => 320,
    dniFn: () => 500,
    dhiFn: () => 120,
    todayMax: 6.0,
    todayMin: -1.0,
    sunriseOffsetSec: 7 * 3600 + 30 * 60,
    sunsetOffsetSec: 17 * 3600,
  });
  t.after(() => clearH.close());

  const clearNorth = await clearH.call('put', '/profiles/{profile}/config', {
    params: { profile: 'norte-sol' },
    input: { facadeMask: 1 << 0, blindsDayColdC: 2, insulation: 1 },
  });
  assert.equal(clearNorth.blinds.recommendedClosed, false);
  assert.equal(clearNorth.blinds.reason, 'Ganancia solar');

  // Dark overcast cold day: vertical irradiance (~12 W/m2) < equilibrium (~27 W/m2) -> closes for cold
  const darkH = await createCustomHarness(winterNoonUtc, {
    currentTemp: 1.5,
    tempFn: () => 1.5,
    ghiFn: () => 20,
    dniFn: () => 0,
    dhiFn: () => 20,
    todayMax: 4.0,
    todayMin: -1.0,
    sunriseOffsetSec: 7 * 3600 + 30 * 60,
    sunsetOffsetSec: 17 * 3600,
  });
  t.after(() => darkH.close());

  const darkNorth = await darkH.call('put', '/profiles/{profile}/config', {
    params: { profile: 'norte-oscuro' },
    input: { facadeMask: 1 << 0, blindsDayColdC: 2, insulation: 1 },
  });
  assert.equal(darkNorth.blinds.recommendedClosed, true);
  assert.equal(darkNorth.blinds.reason, 'Frío extremo');
});

test('home-climate (Nivel 1): psicrometría bloquea refresco nocturno con bochorno y memoria multi-día lo mantiene tras medianoche', async (t) => {
  // 22:00 UTC on a hot day (33 C), 21.5 C outside
  const eveningUtc = Math.floor(Date.UTC(2026, 6, 15, 22, 0, 0) / 1000);

  // Humid night (90% RH -> dew point ~19.8 C, enthalpy ~58.6 kJ/kg): must NOT recommend FreeCoolOpen
  const humidH = await createCustomHarness(eveningUtc, {
    currentTemp: 21.5,
    currentHum: 90,
    tempFn: () => 21.5,
    humFn: () => 90,
    ghiFn: () => 0,
    dniFn: () => 0,
    dhiFn: () => 0,
    isDay: 0,
    todayMax: 33.0,
    todayMin: 21.0,
  });
  t.after(() => humidH.close());
  const humidView = await humidH.call('get', '/profiles/{profile}/view', {
    params: { profile: 'costa' },
  });
  assert.notEqual(humidView.windows.action, 'FreeCoolOpen');

  // Dry night (45% RH -> dew point ~9 C): DOES recommend FreeCoolOpen before sleep
  const dryH = await createCustomHarness(eveningUtc, {
    currentTemp: 21.0,
    currentHum: 45,
    tempFn: () => 21.0,
    humFn: () => 45,
    ghiFn: () => 0,
    dniFn: () => 0,
    dhiFn: () => 0,
    isDay: 0,
    todayMax: 33.0,
    todayMin: 18.0,
  });
  t.after(() => dryH.close());
  const dryView = await dryH.call('get', '/profiles/{profile}/view', {
    params: { profile: 'seco' },
  });
  assert.equal(dryView.windows.action, 'FreeCoolOpen');

  // Multi-day memory after midnight (01:30 UTC): yesterday was 36 C, today only 26.5 C
  const afterMidnightUtc = Math.floor(Date.UTC(2026, 6, 16, 1, 30, 0) / 1000);
  const memH = await createCustomHarness(afterMidnightUtc, {
    currentTemp: 20.0,
    currentHum: 45,
    tempFn: () => 20.0,
    humFn: () => 45,
    ghiFn: () => 0,
    dniFn: () => 0,
    dhiFn: () => 0,
    isDay: 0,
    pastDays: [
      { max: 35.0, min: 20.0 },
      { max: 36.0, min: 21.0 },
    ],
    todayMax: 26.5,
    todayMin: 18.0,
  });
  t.after(() => memH.close());

  // While closed during sleep hours (23:30-07:30), do NOT wake/alert with FreeCoolOpen
  const sleepingClosed = await memH.call('put', '/profiles/{profile}/config', {
    params: { profile: 'memoria' },
    input: { tzIana: 'UTC', nightSleepEnabled: true, sleepStartMin: 23 * 60 + 30, sleepEndMin: 7 * 60 + 30 },
  });
  assert.notEqual(sleepingClosed.windows.action, 'FreeCoolOpen');

  // If windows were already left open, multi-day heat memory keeps OpenComfortable (Refresco)
  const opened = await memH.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'memoria' },
    input: { action: 'toggle_windows' },
  });
  assert.equal(opened.windows.action, 'OpenComfortable');
  assert.equal(opened.windows.headline, 'Refresco');
});

test('home-climate (Nivel 1): sin bucle abrir/cerrar en ola de calor ni en lluvia fuerte', async (t) => {
  // Heatwave: all day >= 29.5 C, peak 39 C
  const heatNow = Math.floor(Date.UTC(2026, 6, 20, 9, 0, 0) / 1000);
  const heatH = await createCustomHarness(heatNow, {
    currentTemp: 29.5,
    tempFn: () => 29.5,
    todayMax: 39.0,
    todayMin: 28.0,
  });
  t.after(() => heatH.close());

  const initialHeat = await heatH.call('get', '/profiles/{profile}/view', {
    params: { profile: 'ola-calor' },
  });
  // Effective target reduced to 10 min shock ventilation
  assert.equal(initialHeat.windows.ventTargetMin, 10);

  await heatH.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'ola-calor' },
    input: { action: 'toggle_windows' },
  });
  heatH.setNowSec(heatNow + 10 * 60);
  const after10 = await heatH.call('get', '/profiles/{profile}/view', {
    params: { profile: 'ola-calor' },
  });
  assert.equal(after10.windows.action, 'CloseNow');

  const afterClose = await heatH.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'ola-calor' },
    input: { action: 'toggle_windows' },
  });
  // Must transition cleanly to DoneToday (never ping-pong back to OpenNow)
  assert.equal(afterClose.windows.action, 'DoneToday');

  // Heavy rain all day: closed windows must NOT prompt OpenNow
  const rainNow = Math.floor(Date.UTC(2026, 9, 15, 11, 0, 0) / 1000);
  const rainH = await createCustomHarness(rainNow, {
    currentTemp: 17.0,
    currentPrecip: 1.5,
    currentCode: 65,
    tempFn: () => 17.0,
    precipFn: () => 1.5,
    codeFn: () => 65,
    todayMax: 18.0,
    todayMin: 14.0,
  });
  t.after(() => rainH.close());

  const rainView = await rainH.call('get', '/profiles/{profile}/view', {
    params: { profile: 'lluvia' },
  });
  assert.notEqual(rainView.windows.action, 'OpenNow');
  assert.equal(rainView.windows.action, 'WaitToday');
});

test('home-climate (fachadas ponderadas): 4 NE + 1 S + 1 NO desglosa y pondera verano e invierno', async (t) => {
  // facadeCounts order: [N, NE, E, SE, S, SO, O, NO] -> 4 NE, 1 S, 1 NO
  const counts = [0, 4, 0, 0, 1, 0, 0, 1];

  // 1) Summer morning (07:00 UTC = 09:00 CEST in Madrid): 20 C, very hot day (35 C), direct sun on NE
  const morningUtc = Math.floor(Date.UTC(2026, 6, 15, 7, 0, 0) / 1000);
  const morningH = await createCustomHarness(morningUtc, {
    currentTemp: 20.0,
    tempFn: () => 20.0,
    ghiFn: () => 380,
    dniFn: () => 700,
    dhiFn: () => 95,
    todayMax: 35.0,
    todayMin: 18.0,
    sunriseOffsetSec: 4 * 3600 + 50 * 60,
    sunsetOffsetSec: 19 * 3600 + 45 * 60,
  });
  t.after(() => morningH.close());

  const morning = await morningH.call('put', '/profiles/{profile}/config', {
    params: { profile: 'casa-4ne' },
    input: { facadeCounts: counts, tzIana: 'Europe/Madrid' },
  });
  assert.equal(morning.current.facadesText, '4NE/1S/1NO');
  assert.deepEqual(morning.settings.facadeCounts, counts);
  // Dominant NE facade (67%) anticipates shading at 20 C on a 35 C day while S and NO stay open
  assert.equal(morning.blinds.recommendedClosed, true);
  assert.equal(morning.blinds.reason, 'Sol en 4 NE');
  assert.equal(morning.blinds.facades.length, 3);
  const neMorning = morning.blinds.facades.find((f) => f.name === 'NE');
  const sMorning = morning.blinds.facades.find((f) => f.name === 'S');
  const noMorning = morning.blinds.facades.find((f) => f.name === 'NO');
  assert.equal(neMorning?.close, true);
  assert.equal(neMorning?.count, 4);
  assert.equal(sMorning?.close, false);
  assert.equal(noMorning?.close, false);

  // 2) Summer late afternoon (17:30 UTC = 19:30 CEST): 24 C, sun only on 1 NO; 4 NE stay open
  const afternoonUtc = Math.floor(Date.UTC(2026, 6, 15, 17, 30, 0) / 1000);
  const afternoonH = await createCustomHarness(afternoonUtc, {
    currentTemp: 24.0,
    tempFn: () => 24.0,
    ghiFn: () => 230,
    dniFn: () => 650,
    dhiFn: () => 85,
    todayMax: 34.0,
    todayMin: 18.0,
    sunsetOffsetSec: 19 * 3600 + 45 * 60,
  });
  t.after(() => afternoonH.close());

  const afternoon = await afternoonH.call('put', '/profiles/{profile}/config', {
    params: { profile: 'casa-4ne-tarde' },
    input: { facadeCounts: counts, tzIana: 'Europe/Madrid' },
  });
  assert.equal(afternoon.blinds.recommendedClosed, true);
  assert.equal(afternoon.blinds.reason, 'Sol en 1 NO');
  assert.equal(afternoon.blinds.facades.find((f) => f.name === 'NO')?.close, true);
  assert.equal(afternoon.blinds.facades.find((f) => f.name === 'NE')?.close, false);
  assert.equal(afternoon.blinds.facades.find((f) => f.name === 'S')?.close, false);

  // 3) Winter cold noon (12:00 UTC, 0 C, single glazing): 1 S gains sun, 4 NE + 1 NO (83%) close for cold
  const winterNoonUtc = Math.floor(Date.UTC(2026, 11, 30, 12, 0, 0) / 1000);
  const winterH = await createCustomHarness(winterNoonUtc, {
    currentTemp: 0.0,
    tempFn: () => 0.0,
    ghiFn: () => 140,
    dniFn: () => 220,
    dhiFn: () => 60,
    todayMax: 5.0,
    todayMin: -2.0,
    sunriseOffsetSec: 7 * 3600 + 30 * 60,
    sunsetOffsetSec: 17 * 3600,
  });
  t.after(() => winterH.close());

  const winter = await winterH.call('put', '/profiles/{profile}/config', {
    params: { profile: 'casa-4ne-invierno' },
    input: { facadeCounts: counts, insulation: 0, blindsDayColdC: 2 },
  });
  assert.equal(winter.blinds.recommendedClosed, true);
  assert.equal(winter.blinds.reason, 'Frío 4 NE/1 NO');
  assert.equal(winter.blinds.facades.find((f) => f.name === 'S')?.close, false);
  assert.equal(winter.blinds.facades.find((f) => f.name === 'NE')?.close, true);
  assert.equal(winter.blinds.facades.find((f) => f.name === 'NO')?.close, true);

  // 4) Per-facade manual toggle & sync_blinds on mixed recommendation (morning: close 4 NE, keep S/NO open)
  assert.equal(morning.blinds.buttonLabel, 'Aplicar sugerencia');
  assert.equal(morning.blinds.statusLabel, 'ABIERTAS');
  assert.equal(morning.blinds.action, 'CloseNow');

  // Closing only NE (bitIndex = 1) matches the mixed recommendation -> PARCIAL + En orden (ok)
  const closedNeOnly = await morningH.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'casa-4ne' },
    input: { action: 'toggle_blinds_facade', facadeBit: 1 },
  });
  assert.equal(closedNeOnly.blinds.statusLabel, 'PARCIAL');
  assert.equal(closedNeOnly.blinds.action, 'SyncedClosed');
  assert.equal(closedNeOnly.blinds.tone, 'ok');
  assert.equal(closedNeOnly.blinds.headline, 'En orden');
  assert.equal(closedNeOnly.blinds.facades.find((f) => f.name === 'NE')?.isClosed, true);
  assert.equal(closedNeOnly.blinds.facades.find((f) => f.name === 'NO')?.isClosed, false);

  // Closing all with toggle_blinds then using sync_blinds restores exact recommended mask
  const closedAll = await morningH.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'casa-4ne' },
    input: { action: 'toggle_blinds' },
  });
  assert.equal(closedAll.blinds.statusLabel, 'CERRADAS');
  assert.equal(closedAll.blinds.action, 'OpenNow');
  assert.equal(closedAll.blinds.buttonLabel, 'Aplicar sugerencia');

  const synced = await morningH.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'casa-4ne' },
    input: { action: 'sync_blinds' },
  });
  assert.equal(synced.blinds.statusLabel, 'PARCIAL');
  assert.equal(synced.blinds.action, 'SyncedClosed');
  assert.equal(synced.blinds.tone, 'ok');
  assert.equal(synced.blinds.facades.find((f) => f.name === 'NE')?.isClosed, true);
  assert.equal(synced.blinds.facades.find((f) => f.name === 'S')?.isClosed, false);
  assert.equal(synced.blinds.facades.find((f) => f.name === 'NO')?.isClosed, false);
});

test('home-climate (Prioridad 1): sol matinal en día cálido, amanecer de refresco, AQI sin bucle y fachada fría minoritaria', async (t) => {
  // 1a) Summer morning 08:30 CEST (06:30 UTC) on 30 C day, 20 C, direct East sun -> must shade (not "Aprovechar sol")
  const t1 = Math.floor(Date.UTC(2026, 6, 15, 6, 30, 0) / 1000);
  const h1 = await createCustomHarness(t1, {
    currentTemp: 20.0,
    tempFn: () => 20.0,
    ghiFn: () => 350,
    dniFn: () => 650,
    dhiFn: () => 80,
    todayMax: 30.0,
    todayMin: 17.0,
    sunriseOffsetSec: 4 * 3600 + 45 * 60,
    sunsetOffsetSec: 19 * 3600 + 45 * 60,
  });
  t.after(() => h1.close());
  const morningEast = await h1.call('put', '/profiles/{profile}/config', {
    params: { profile: 'verano-manana' },
    input: { tzIana: 'Europe/Madrid', facadeCounts: [0, 0, 2, 0, 0, 0, 0, 0] },
  });
  assert.equal(morningEast.blinds.recommendedClosed, true);
  assert.equal(morningEast.blinds.reason, 'Sol en todas');
  assert.notEqual(morningEast.blinds.reason, 'Aprovechar sol');

  // 1b) Summer sunrise 07:00 CEST (05:00 UTC) on 36 C heatwave day, 18.0 C -> keeps free-cooling active
  const t2 = Math.floor(Date.UTC(2026, 6, 15, 4, 20, 0) / 1000);
  const h2 = await createCustomHarness(t2, {
    currentTemp: 18.0,
    tempFn: () => 18.0,
    ghiFn: () => 60,
    dniFn: () => 100,
    dhiFn: () => 30,
    pastDays: [{ max: 36.0, min: 20.0 }],
    todayMax: 36.0,
    todayMin: 18.0,
    sunriseOffsetSec: 4 * 3600 + 45 * 60,
    sunsetOffsetSec: 19 * 3600 + 45 * 60,
  });
  t.after(() => h2.close());
  await h2.call('put', '/profiles/{profile}/config', {
    params: { profile: 'amanecer' },
    input: { tzIana: 'Europe/Madrid' },
  });
  await h2.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'amanecer' },
    input: { action: 'toggle_windows' },
  });
  h2.setNowSec(t2 + 40 * 60); // 07:00 CEST (after 06:45 sunrise)
  const afterSunrise = await h2.call('get', '/profiles/{profile}/view', {
    params: { profile: 'amanecer' },
  });
  assert.equal(afterSunrise.windows.action, 'OpenComfortable');
  assert.equal(afterSunrise.windows.headline, 'Refresco');

  // 1c) High AQI=95 all day -> 8 min shock close then DoneToday (no ping-pong loop)
  const t3 = Math.floor(Date.UTC(2026, 4, 15, 10, 0, 0) / 1000);
  const aqStorage = new Map();
  const aqRoutes = [];
  const aqDisposers = [];
  let aqNow = t3;
  const aqBackend = createHomeClimateBackend({
    fetcher: async (url) => {
      const u = String(url);
      if (u.startsWith('https://api.open-meteo.com/v1/forecast')) {
        return Response.json(
          buildCustomForecast(aqNow, { currentTemp: 20, tempFn: () => 20, todayMax: 22, todayMin: 14 }),
        );
      }
      const day0 = Math.floor(aqNow / 86400) * 86400;
      const times = [];
      const aqis = [];
      const pols = [];
      for (let h = 0; h < 48; h++) {
        times.push(day0 - 2 * 3600 + h * 3600);
        aqis.push(95);
        pols.push(5);
      }
      return Response.json({
        current: { european_aqi: 95, pm2_5: 42, grass_pollen: 5, olive_pollen: 0, birch_pollen: 0 },
        hourly: { time: times, european_aqi: aqis, grass_pollen: pols, olive_pollen: pols, birch_pollen: pols },
      });
    },
    nowMs: () => aqNow * 1000,
  });
  await aqBackend({
    runtime: {
      rootDir: resolve(import.meta.dirname, '../../..'),
      homeDir: resolve(import.meta.dirname, '../../..'),
      apiBase: '/api',
      origin: 'http://localhost:3000',
      destination: 'local',
    },
    capabilities: { files: true, database: false, auth: false },
    routes: { register(spec, handler) { aqRoutes.push({ spec, handler }); } },
    documents: {},
    files: {
      async check() {},
      async get(k) { return aqStorage.get(k); },
      async put(k, d) { aqStorage.set(k, new Uint8Array(d)); },
      async delete(k) { aqStorage.delete(k); },
    },
    secrets: {},
    configuration: {
      public: { title: 'Clima Hogar', maxProfiles: 10 },
      server: { maxProfiles: 10, weatherCacheSeconds: 900, weatherRetrySeconds: 60, openMeteoTimeoutMs: 5000 },
    },
    environment: 'main',
    project: 'home-climate',
    onDispose(fn) { aqDisposers.push(fn); },
  });
  t.after(async () => { for (const fn of aqDisposers) await fn(); });
  const callAq = async (method, path, { params = {}, input } = {}) => {
    const r = aqRoutes.find((x) => x.spec.method === method && x.spec.path === path);
    const parsed = r.spec.input ? r.spec.input.parse(input) : undefined;
    return r.spec.output.parse(
      await r.handler({ request: new Request('http://localhost:3000/api/product' + path), params, query: {}, input: parsed }),
    );
  };
  await callAq('put', '/profiles/{profile}/config', {
    params: { profile: 'aqi-malo' },
    input: { tzIana: 'Europe/Madrid' },
  });
  await callAq('post', '/profiles/{profile}/actions', {
    params: { profile: 'aqi-malo' },
    input: { action: 'toggle_windows' },
  });
  aqNow += 8 * 60;
  const aqAfter8 = await callAq('get', '/profiles/{profile}/view', { params: { profile: 'aqi-malo' } });
  assert.equal(aqAfter8.windows.action, 'CloseNow');
  const aqAfterClose = await callAq('post', '/profiles/{profile}/actions', {
    params: { profile: 'aqi-malo' },
    input: { action: 'toggle_windows' },
  });
  assert.equal(aqAfterClose.windows.action, 'DoneToday');

  // 1d) Winter minority cold facade (4 S + 1 N at 0 C) -> consistent CloseNow + recommendedClosed=true + Frío 1 N
  const t4 = Math.floor(Date.UTC(2026, 11, 30, 12, 0, 0) / 1000);
  const h4 = await createCustomHarness(t4, {
    currentTemp: 0.0,
    tempFn: () => 0.0,
    ghiFn: () => 140,
    dniFn: () => 220,
    dhiFn: () => 60,
    todayMax: 5.0,
    todayMin: -2.0,
    sunriseOffsetSec: 7 * 3600 + 30 * 60,
    sunsetOffsetSec: 17 * 3600,
  });
  t.after(() => h4.close());
  const mixedCold = await h4.call('put', '/profiles/{profile}/config', {
    params: { profile: 'frio-minoria' },
    input: { tzIana: 'Europe/Madrid', insulation: 0, blindsDayColdC: 2, facadeCounts: [1, 0, 0, 0, 4, 0, 0, 0] },
  });
  assert.equal(mixedCold.blinds.recommendedClosed, true);
  assert.equal(mixedCold.blinds.action, 'CloseNow');
  assert.equal(mixedCold.blinds.reason, 'Frío 1 N');
  assert.equal(mixedCold.blinds.facades.find((f) => f.name === 'N')?.close, true);
  assert.equal(mixedCold.blinds.facades.find((f) => f.name === 'S')?.close, false);
});

test('home-climate (Prioridad 2-4): modo HVAC/adaptativo, voladizo Sur en verano y coordinación ventanas-persianas en frío', async (t) => {
  // 2) HVAC mode ('free' vs 'ac') on a 35 C summer night at 23.0 C, 50% RH (Td ~12 C)
  const nightUtc = Math.floor(Date.UTC(2026, 6, 15, 22, 0, 0) / 1000);
  const hHvac = await createCustomHarness(nightUtc, {
    currentTemp: 23.5,
    currentHum: 50,
    tempFn: () => 23.5,
    humFn: () => 50,
    ghiFn: () => 0,
    dniFn: () => 0,
    dhiFn: () => 0,
    isDay: 0,
    pastDays: [
      { max: 35, min: 21 },
      { max: 36, min: 22 },
      { max: 35, min: 21 },
    ],
    todayMax: 35.0,
    todayMin: 21.0,
  });
  t.after(() => hHvac.close());

  const freeView = await hHvac.call('put', '/profiles/{profile}/config', {
    params: { profile: 'pasiva' },
    input: { tzIana: 'UTC', hvacMode: 'free', freeCoolingMaxC: 22, summerComfortTargetC: 24 },
  });
  assert.equal(freeView.windows.action, 'FreeCoolOpen');

  const acView = await hHvac.call('put', '/profiles/{profile}/config', {
    params: { profile: 'con-ac' },
    input: { tzIana: 'UTC', hvacMode: 'ac', freeCoolingMaxC: 22, summerComfortTargetC: 24 },
  });
  assert.notEqual(acView.windows.action, 'FreeCoolOpen');

  // 3) Summer solstice noon South facade (elev ~73 deg): normal recess stays open, flush glass closes
  const solsticeNoon = Math.floor(Date.UTC(2026, 5, 21, 12, 15, 0) / 1000);
  const hSol = await createCustomHarness(solsticeNoon, {
    currentTemp: 26.0,
    tempFn: () => 26.0,
    ghiFn: () => 950,
    dniFn: () => 850,
    dhiFn: () => 120,
    todayMax: 33.0,
    todayMin: 18.0,
  });
  t.after(() => hSol.close());

  const normalSouth = await hSol.call('put', '/profiles/{profile}/config', {
    params: { profile: 'sur-normal' },
    input: { tzIana: 'Europe/Madrid', facadeCounts: [0, 0, 0, 0, 2, 0, 0, 0], facadeShading: [1, 1, 1, 1, 1, 1, 1, 1] },
  });
  assert.equal(normalSouth.blinds.recommendedClosed, false);

  const flushSouth = await hSol.call('put', '/profiles/{profile}/config', {
    params: { profile: 'sur-despejada' },
    input: { tzIana: 'Europe/Madrid', facadeCounts: [0, 0, 0, 0, 2, 0, 0, 0], facadeShading: [1, 1, 1, 1, 0, 1, 1, 1] },
  });
  assert.equal(flushSouth.blinds.recommendedClosed, true);
  assert.equal(flushSouth.blinds.reason, 'Sol en todas');

  // 4) Real-time window-blinds coordination: opening windows in cold dark day keeps cold blinds open ("Ventilando")
  const coldNoon = Math.floor(Date.UTC(2026, 11, 30, 12, 0, 0) / 1000);
  const hCold = await createCustomHarness(coldNoon, {
    currentTemp: 1.0,
    tempFn: () => 1.0,
    ghiFn: () => 20,
    dniFn: () => 0,
    dhiFn: () => 20,
    todayMax: 4.0,
    todayMin: -1.0,
    sunriseOffsetSec: 7 * 3600 + 30 * 60,
    sunsetOffsetSec: 17 * 3600,
  });
  t.after(() => hCold.close());

  const closedWinCold = await hCold.call('put', '/profiles/{profile}/config', {
    params: { profile: 'coord-frio' },
    input: { facadeMask: 1 << 0, blindsDayColdC: 2, insulation: 1 },
  });
  assert.equal(closedWinCold.blinds.recommendedClosed, true);
  assert.equal(closedWinCold.blinds.reason, 'Frío extremo');

  const openWinCold = await hCold.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'coord-frio' },
    input: { action: 'toggle_windows' },
  });
  assert.equal(openWinCold.blinds.recommendedClosed, false);
  assert.equal(openWinCold.blinds.reason, 'Ventilando');
});

test('home-climate (sensor interior): endpoint /indoor, antigüedad y lazo cerrado (CO2, humedad, free-cooling y persianas)', async (t) => {
  // 1) Cool sunny spring afternoon (19 C outside, 12:00 UTC) with direct sun on South facade
  const springNoon = Math.floor(Date.UTC(2026, 3, 15, 12, 0, 0) / 1000);
  const h = await createCustomHarness(springNoon, {
    currentTemp: 19.0,
    currentHum: 45,
    tempFn: () => 19.0,
    humFn: () => 45,
    ghiFn: () => 700,
    dniFn: () => 750,
    dhiFn: () => 100,
    todayMax: 22.0,
    todayMin: 11.0,
  });
  t.after(() => h.close());

  const beforeIndoor = await h.call('put', '/profiles/{profile}/config', {
    params: { profile: 'lazo-cerrado' },
    input: { tzIana: 'Europe/Madrid', facadeCounts: [0, 0, 0, 0, 2, 0, 0, 0], facadeShading: [1, 1, 1, 1, 0, 1, 1, 1] },
  });
  assert.equal(beforeIndoor.indoor.available, false);
  assert.equal(beforeIndoor.indoor.fresh, false);
  // Without indoor sensor, 19 C on a 22 C day lets sun in ("Aprovechar sol")
  assert.equal(beforeIndoor.blinds.recommendedClosed, false);

  // Send indoor telemetry: house is ALREADY overheating at 26.2 C with high CO2 (1350 ppm)
  const withHighCo2 = await h.call('post', '/profiles/{profile}/indoor', {
    params: { profile: 'lazo-cerrado' },
    input: { tempC: 26.2, humidityPct: 52, co2Ppm: 1350, source: 'salon' },
  });
  assert.equal(withHighCo2.indoor.available, true);
  assert.equal(withHighCo2.indoor.fresh, true);
  assert.equal(withHighCo2.indoor.tempC, 26.2);
  assert.equal(withHighCo2.indoor.humidityPct, 52);
  assert.equal(withHighCo2.indoor.co2Ppm, 1350);
  assert.equal(withHighCo2.indoor.co2Label, 'Elevado');
  assert.equal(withHighCo2.indoor.co2Warning, true);
  assert.equal(withHighCo2.indoor.ageText, 'Ahora');
  assert.equal(withHighCo2.indoor.source, 'salon');
  // Closed-loop blinds: shades direct sun immediately because indoor is overheating at 26.2 C
  assert.equal(withHighCo2.blinds.recommendedClosed, true);
  // Closed-loop CO2 urgent demand: opens windows immediately
  assert.equal(withHighCo2.windows.action, 'OpenNow');
  assert.match(withHighCo2.windows.detail, /CO₂ alto/);

  // Open windows, advance 6 min, CO2 drops to 650 ppm & indoor cools to 21.0 C while outside is cold (not comfortable)
  await h.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'lazo-cerrado' },
    input: { action: 'toggle_windows' },
  });
  h.setNowSec(springNoon + 6 * 60);
  const afterDrop = await h.call('post', '/profiles/{profile}/indoor', {
    params: { profile: 'lazo-cerrado' },
    input: { tempC: 21.0, humidityPct: 48, co2Ppm: 650 },
  });
  assert.equal(afterDrop.indoor.co2Ppm, 650);
  assert.equal(afterDrop.indoor.co2Label, 'Óptimo');
  assert.equal(afterDrop.indoor.co2Warning, false);

  // Advance 50 minutes without new sensor readings -> stale (>45 min), still displayed with ageText, excluded from physics
  h.setNowSec(springNoon + 56 * 60);
  const staleView = await h.call('get', '/profiles/{profile}/view', {
    params: { profile: 'lazo-cerrado' },
  });
  assert.equal(staleView.indoor.available, true);
  assert.equal(staleView.indoor.fresh, false);
  assert.equal(staleView.indoor.ageText, 'Hace 50 min');

  // 2) Coastal free-running night (23.5 C, 80% RH -> Td=19.8 C, h=61.2 kJ/kg):
  //    open-loop blocks FreeCoolOpen, but closed-loop with hot humid house (28 C, 65% RH -> Td=20.8 C, h=67.5 kJ/kg) allows it!
  const coastNight = Math.floor(Date.UTC(2026, 6, 15, 22, 0, 0) / 1000);
  const hCoast = await createCustomHarness(coastNight, {
    currentTemp: 23.5,
    currentHum: 80,
    tempFn: () => 23.5,
    humFn: () => 80,
    ghiFn: () => 0,
    dniFn: () => 0,
    dhiFn: () => 0,
    isDay: 0,
    todayMax: 33.0,
    todayMin: 22.0,
  });
  t.after(() => hCoast.close());

  const openLoopCoast = await hCoast.call('put', '/profiles/{profile}/config', {
    params: { profile: 'costa-lazo' },
    input: { tzIana: 'UTC', hvacMode: 'free', freeCoolingMaxC: 22 },
  });
  assert.notEqual(openLoopCoast.windows.action, 'FreeCoolOpen');

  const closedLoopCoast = await hCoast.call('post', '/profiles/{profile}/indoor', {
    params: { profile: 'costa-lazo' },
    input: { tempC: 28.0, humidityPct: 65 },
  });
  assert.equal(closedLoopCoast.indoor.co2Ppm, null);
  assert.equal(closedLoopCoast.windows.action, 'FreeCoolOpen');
  assert.match(closedLoopCoast.windows.detail, /28\.0°→23\.5°/);

  // 3) Winter CO2 early close & high indoor humidity drying
  const winterNoon = Math.floor(Date.UTC(2026, 11, 30, 12, 0, 0) / 1000);
  const hWin = await createCustomHarness(winterNoon, {
    currentTemp: 6.0,
    currentHum: 55,
    tempFn: () => 6.0,
    humFn: () => 55,
    ghiFn: () => 200,
    dniFn: () => 300,
    dhiFn: () => 70,
    todayMax: 9.0,
    todayMin: 1.0,
  });
  t.after(() => hWin.close());

  // High indoor humidity (74% at 21 C -> W=11.5 g/kg vs outdoor 6 C 55% -> W=3.2 g/kg) triggers drying OpenNow
  await hWin.call('put', '/profiles/{profile}/config', {
    params: { profile: 'invierno-sensor' },
    input: { tzIana: 'Europe/Madrid' },
  });
  const dampHome = await hWin.call('post', '/profiles/{profile}/indoor', {
    params: { profile: 'invierno-sensor' },
    input: { tempC: 21.0, humidityPct: 74 },
  });
  assert.equal(dampHome.windows.action, 'OpenNow');
  assert.match(dampHome.windows.detail, /Hum\. int\. 74%/);

  // Open windows, after 5 min CO2 is 620 ppm and humidity dropped to 54% -> early close before 8 min timer!
  await hWin.call('post', '/profiles/{profile}/actions', {
    params: { profile: 'invierno-sensor' },
    input: { action: 'toggle_windows' },
  });
  hWin.setNowSec(winterNoon + 5 * 60);
  const earlyClose = await hWin.call('post', '/profiles/{profile}/indoor', {
    params: { profile: 'invierno-sensor' },
    input: { tempC: 20.2, humidityPct: 54, co2Ppm: 620 },
  });
  assert.equal(earlyClose.windows.action, 'CloseNow');
  assert.match(earlyClose.windows.detail, /CO₂ OK \(620 ppm\)/);

  // 4) Manual entry (temp + humidity without CO2, source='manual') and DELETE /indoor resets to open-loop
  const manualSaved = await hWin.call('post', '/profiles/{profile}/indoor', {
    params: { profile: 'invierno-sensor' },
    input: { tempC: 21.4, humidityPct: 72.6, source: 'manual' },
  });
  assert.equal(manualSaved.indoor.available, true);
  assert.equal(manualSaved.indoor.fresh, true);
  assert.equal(manualSaved.indoor.tempC, 21.4);
  assert.equal(manualSaved.indoor.humidityPct, 73);
  assert.equal(manualSaved.indoor.co2Ppm, null);
  assert.equal(manualSaved.indoor.source, 'manual');

  const cleared = await hWin.call('delete', '/profiles/{profile}/indoor', {
    params: { profile: 'invierno-sensor' },
  });
  assert.equal(cleared.indoor.available, false);
  assert.equal(cleared.indoor.fresh, false);
  assert.equal(cleared.indoor.tempC, null);
  assert.equal(cleared.indoor.humidityPct, null);
  assert.equal(cleared.state.indoor, undefined);

  // DELETE /indoor on non-existent profile stays read-only and returns open-loop view
  const nonExistentCleared = await hWin.call('delete', '/profiles/{profile}/indoor', {
    params: { profile: 'no-creado' },
  });
  assert.equal(nonExistentCleared.profile.exists, false);
  assert.equal(nonExistentCleared.indoor.available, false);
});
