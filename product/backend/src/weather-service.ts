import { resolveTzPosix, type ClimateSettings } from '@project/contracts';
import type { CurrentWeather, DailySummary, ForecastSlot, WeatherForecast } from './advisor.js';
import { localDayKey } from './timezone.js';

export type GeocodeResult = {
  name: string;
  admin1?: string;
  countryCode: string;
  latitude: number;
  longitude: number;
  tzIana: string;
  tzPosix: string;
};

type CacheEntry = {
  forecast?: WeatherForecast;
  expiresAtMs: number;
  pending?: Promise<WeatherForecast>;
};

export type WeatherServiceOptions = {
  cacheSeconds?: number;
  retrySeconds?: number;
  timeoutMs?: number;
  fetcher?: typeof fetch;
  nowMs?: () => number;
};

function emptyForecast(): WeatherForecast {
  return {
    available: false,
    lastFetchOk: false,
    fetchedAt: 0,
    current: {
      valid: false,
      tempC: 0,
      apparentC: 0,
      humidityPct: 0,
      windKmh: 0,
      precipMm: 0,
      radiationWm2: 0,
      dniWm2: -1,
      dhiWm2: -1,
      weatherCode: -1,
      isDay: true,
      timestamp: 0,
      airQualityValid: false,
      europeanAqi: 0,
      pm25: 0,
      pollenMax: 0,
    },
    days: [],
    slots: [],
  };
}

function readNum(arr: unknown, idx: number, fallback: number): { ok: boolean; value: number } {
  if (!Array.isArray(arr)) return { ok: false, value: fallback };
  const raw = arr[idx];
  if (typeof raw === 'number' && Number.isFinite(raw)) return { ok: true, value: raw };
  return { ok: false, value: fallback };
}

function parseForecastJson(raw: unknown, tzIana: string, nowSec: number): WeatherForecast | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const curObj = obj.current as Record<string, unknown> | undefined;
  const min15 = obj.minutely_15 as Record<string, unknown> | undefined;
  const daily = obj.daily as Record<string, unknown> | undefined;

  if (!curObj || typeof curObj !== 'object') return undefined;
  const temp = curObj.temperature_2m;
  const hum = curObj.relative_humidity_2m;
  const wind = curObj.wind_speed_10m;
  const code = curObj.weather_code;
  const ts = curObj.time;
  if (
    typeof temp !== 'number' ||
    !Number.isFinite(temp) ||
    temp < -60 ||
    temp > 65 ||
    typeof hum !== 'number' ||
    typeof wind !== 'number' ||
    typeof code !== 'number' ||
    typeof ts !== 'number'
  ) {
    return undefined;
  }

  const current: CurrentWeather = {
    valid: true,
    tempC: temp,
    apparentC: typeof curObj.apparent_temperature === 'number' ? curObj.apparent_temperature : temp,
    humidityPct: hum,
    windKmh: wind,
    precipMm: typeof curObj.precipitation === 'number' ? curObj.precipitation : 0,
    radiationWm2: 0,
    dniWm2: -1,
    dhiWm2: -1,
    weatherCode: Math.trunc(code),
    isDay: typeof curObj.is_day === 'number' ? curObj.is_day !== 0 : true,
    timestamp: Math.trunc(ts),
    airQualityValid: false,
    europeanAqi: 0,
    pm25: 0,
    pollenMax: 0,
  };

  if (!min15 || !Array.isArray(min15.time) || !Array.isArray(min15.temperature_2m)) return undefined;
  const totalSlots = Math.min(min15.time.length, 1000);
  if (totalSlots < 8) return undefined;

  // Keep slots from 26h before nowSec (covers full today + tomorrow even with past_days=7)
  // while keeping all slots when the response already contains <= 200 entries.
  const keepFromTs = totalSlots > 200 ? nowSec - 26 * 3600 : 0;

  let prevTemp = current.tempC;
  let prevHum = current.humidityPct;
  let prevWind = current.windKmh;
  let prevRad = 0;
  let prevDni = -1;
  let prevDhi = -1;
  let prevCode = current.weatherCode >= 0 ? current.weatherCode : 0;

  const hasDni = Array.isArray(min15.direct_normal_irradiance);
  const hasDhi = Array.isArray(min15.diffuse_radiation);

  const slots: ForecastSlot[] = [];
  for (let i = 0; i < totalSlots; i++) {
    const t = min15.time[i];
    if (typeof t !== 'number' || t < 1577836800) continue;
    const tempR = readNum(min15.temperature_2m, i, prevTemp);
    const humR = readNum(min15.relative_humidity_2m, i, prevHum);
    const precipR = readNum(min15.precipitation, i, 0);
    const windR = readNum(min15.wind_speed_10m, i, prevWind);
    const radR = readNum(min15.shortwave_radiation, i, prevRad);
    const dniR = hasDni ? readNum(min15.direct_normal_irradiance, i, prevDni) : { ok: false, value: -1 };
    const dhiR = hasDhi ? readNum(min15.diffuse_radiation, i, prevDhi) : { ok: false, value: -1 };
    const codeRaw = Array.isArray(min15.weather_code) ? min15.weather_code[i] : undefined;
    const slotCode = typeof codeRaw === 'number' ? Math.trunc(codeRaw) : prevCode;

    prevTemp = tempR.value;
    prevHum = humR.value;
    prevWind = windR.value;
    prevRad = radR.value;
    prevDni = dniR.value;
    prevDhi = dhiR.value;
    prevCode = slotCode;

    if (t < keepFromTs) continue;

    slots.push({
      timestamp: Math.trunc(t),
      tempC: tempR.value,
      humidityPct: humR.value,
      precipMm: precipR.value,
      windKmh: windR.value,
      radiationWm2: radR.value,
      dniWm2: hasDni ? dniR.value : -1,
      dhiWm2: hasDhi ? dhiR.value : -1,
      weatherCode: slotCode,
      europeanAqi: -1,
      pollenMax: -1,
    });
  }

  if (slots.length < 8) return undefined;

  const days: DailySummary[] = [];
  if (
    daily &&
    Array.isArray(daily.time) &&
    Array.isArray(daily.temperature_2m_max) &&
    Array.isArray(daily.temperature_2m_min)
  ) {
    const dCount = Math.min(daily.time.length, 10);
    for (let i = 0; i < dCount; i++) {
      const t = daily.time[i];
      const hi = daily.temperature_2m_max[i];
      const lo = daily.temperature_2m_min[i];
      if (typeof t !== 'number' || typeof hi !== 'number' || typeof lo !== 'number') continue;
      const sr = Array.isArray(daily.sunrise) && typeof daily.sunrise[i] === 'number' ? Math.trunc(daily.sunrise[i]) : 0;
      const ss = Array.isArray(daily.sunset) && typeof daily.sunset[i] === 'number' ? Math.trunc(daily.sunset[i]) : 0;
      days.push({
        valid: true,
        dayKey: localDayKey(Math.trunc(t) + 12 * 3600, tzIana),
        maxTempC: hi,
        minTempC: lo,
        sunrise: sr,
        sunset: ss,
      });
    }
  }

  return {
    available: true,
    lastFetchOk: true,
    fetchedAt: nowSec,
    current,
    days,
    slots,
  };
}

function mergeAirQualityJson(raw: unknown, out: WeatherForecast): void {
  if (!raw || typeof raw !== 'object') return;
  const obj = raw as Record<string, unknown>;
  const cur = obj.current as Record<string, unknown> | undefined;
  if (cur && typeof cur === 'object' && typeof cur.european_aqi === 'number') {
    out.current.airQualityValid = true;
    out.current.europeanAqi = Math.trunc(cur.european_aqi);
    out.current.pm25 = typeof cur.pm2_5 === 'number' ? cur.pm2_5 : 0;
    const g = typeof cur.grass_pollen === 'number' ? cur.grass_pollen : 0;
    const o = typeof cur.olive_pollen === 'number' ? cur.olive_pollen : 0;
    const b = typeof cur.birch_pollen === 'number' ? cur.birch_pollen : 0;
    out.current.pollenMax = Math.max(0, g, o, b);
  }

  const hourly = obj.hourly as Record<string, unknown> | undefined;
  if (hourly && Array.isArray(hourly.time) && Array.isArray(hourly.european_aqi)) {
    for (let h = 0; h < hourly.time.length; h++) {
      const hourStart = hourly.time[h];
      if (typeof hourStart !== 'number') continue;
      const hourEnd = hourStart + 3600;
      const aqiR = readNum(hourly.european_aqi, h, -1);
      const gR = readNum(hourly.grass_pollen, h, 0);
      const oR = readNum(hourly.olive_pollen, h, 0);
      const bR = readNum(hourly.birch_pollen, h, 0);
      const polVal = gR.ok || oR.ok || bR.ok ? Math.trunc(Math.max(gR.value, oR.value, bR.value)) : -1;

      for (const slot of out.slots) {
        if (slot.timestamp >= hourStart && slot.timestamp < hourEnd) {
          if (aqiR.ok && aqiR.value >= 0) slot.europeanAqi = Math.trunc(aqiR.value);
          if (polVal >= 0) slot.pollenMax = polVal;
        }
      }
    }
  }
}

export class WeatherService {
  private cache = new Map<string, CacheEntry>();
  private cacheMs: number;
  private retryMs: number;
  private timeoutMs: number;
  private fetcher: typeof fetch;
  private nowMs: () => number;

  constructor(options: WeatherServiceOptions = {}) {
    this.cacheMs = (options.cacheSeconds ?? 900) * 1000;
    this.retryMs = (options.retrySeconds ?? 60) * 1000;
    this.timeoutMs = options.timeoutMs ?? 10000;
    this.fetcher = options.fetcher ?? ((input, init) => globalThis.fetch(input, init));
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private cacheKey(settings: ClimateSettings): string {
    const aq = settings.airQualityEnabled || settings.pollenAlertEnabled ? 1 : 0;
    return `${settings.latitude.toFixed(3)},${settings.longitude.toFixed(3)},${settings.tzIana},${aq}`;
  }

  private async fetchJson(url: string): Promise<unknown | undefined> {
    try {
      const response = await this.fetcher(url, {
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return undefined;
      return await response.json();
    } catch {
      return undefined;
    }
  }

  private async fetchRemote(settings: ClimateSettings): Promise<WeatherForecast | undefined> {
    const tzEncoded = encodeURIComponent(settings.tzIana);
    const forecastUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${settings.latitude.toFixed(4)}&longitude=${settings.longitude.toFixed(4)}` +
      '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,precipitation,is_day' +
      '&minutely_15=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,weather_code,shortwave_radiation,direct_normal_irradiance,diffuse_radiation' +
      '&daily=temperature_2m_max,temperature_2m_min,sunrise,sunset' +
      `&past_days=7&forecast_days=2&temperature_unit=celsius&wind_speed_unit=kmh&timeformat=unixtime&timezone=${tzEncoded}`;

    const rawForecast = await this.fetchJson(forecastUrl);
    const nowSec = Math.floor(this.nowMs() / 1000);
    const parsed = parseForecastJson(rawForecast, settings.tzIana, nowSec);
    if (!parsed) return undefined;

    if (settings.airQualityEnabled || settings.pollenAlertEnabled) {
      const aqUrl =
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${settings.latitude.toFixed(4)}&longitude=${settings.longitude.toFixed(4)}` +
        '&current=european_aqi,pm2_5,grass_pollen,olive_pollen,birch_pollen' +
        '&hourly=european_aqi,grass_pollen,olive_pollen,birch_pollen' +
        `&forecast_days=2&timeformat=unixtime&timezone=${tzEncoded}`;
      const rawAq = await this.fetchJson(aqUrl);
      if (rawAq) mergeAirQualityJson(rawAq, parsed);
    }

    return parsed;
  }

  async getForecast(settings: ClimateSettings, forceRefresh = false): Promise<WeatherForecast> {
    const key = this.cacheKey(settings);
    let entry = this.cache.get(key);
    if (!entry) {
      entry = { expiresAtMs: 0 };
      this.cache.set(key, entry);
      if (this.cache.size > 64) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey && oldestKey !== key) this.cache.delete(oldestKey);
      }
    }

    const now = this.nowMs();
    if (!forceRefresh && entry.forecast && entry.expiresAtMs > now) {
      return entry.forecast;
    }

    if (!entry.pending) {
      const currentEntry = entry;
      currentEntry.pending = (async () => {
        const fresh = await this.fetchRemote(settings);
        const doneAt = this.nowMs();
        if (fresh) {
          currentEntry.forecast = fresh;
          currentEntry.expiresAtMs = doneAt + this.cacheMs;
          return fresh;
        }
        if (currentEntry.forecast) {
          currentEntry.forecast = { ...currentEntry.forecast, lastFetchOk: false };
          currentEntry.expiresAtMs = doneAt + this.retryMs;
          return currentEntry.forecast;
        }
        currentEntry.expiresAtMs = doneAt + this.retryMs;
        return emptyForecast();
      })().finally(() => {
        currentEntry.pending = undefined;
      });
    }

    return entry.pending!;
  }

  async searchCities(query: string): Promise<GeocodeResult[]> {
    const trimmed = query.trim();
    if (trimmed.length < 2 || trimmed.length > 80) return [];
    const url =
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}` +
      '&count=6&language=es&format=json';
    const raw = await this.fetchJson(url);
    if (!raw || typeof raw !== 'object') return [];
    const list = (raw as { results?: unknown }).results;
    if (!Array.isArray(list)) return [];
    const out: GeocodeResult[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      if (
        typeof r.name !== 'string' ||
        typeof r.latitude !== 'number' ||
        typeof r.longitude !== 'number'
      ) {
        continue;
      }
      const tzIana = typeof r.timezone === 'string' && r.timezone ? r.timezone : 'UTC';
      out.push({
        name: r.name.slice(0, 31),
        ...(typeof r.admin1 === 'string' && r.admin1 ? { admin1: r.admin1 } : {}),
        countryCode: typeof r.country_code === 'string' ? r.country_code : '',
        latitude: Math.round(r.latitude * 10000) / 10000,
        longitude: Math.round(r.longitude * 10000) / 10000,
        tzIana,
        tzPosix: resolveTzPosix(tzIana, 'UTC0'),
      });
    }
    return out;
  }

  clear(): void {
    this.cache.clear();
  }
}
