import {
  DAY_COLD_OFF,
  FACADE_BITS,
  type BlindsAction,
  type ClimateSettings,
  type HomeState,
  type WeatherIcon,
  type WindowAction,
} from '@project/contracts';
import { formatHm, isWeekendAt, localDayKey, localMinutesOfDay } from './timezone.js';

export type CurrentWeather = {
  valid: boolean;
  tempC: number;
  apparentC: number;
  humidityPct: number;
  windKmh: number;
  precipMm: number;
  radiationWm2: number;
  weatherCode: number;
  isDay: boolean;
  timestamp: number;
  airQualityValid: boolean;
  europeanAqi: number;
  pm25: number;
  pollenMax: number;
};

export type ForecastSlot = {
  timestamp: number;
  tempC: number;
  humidityPct: number;
  precipMm: number;
  windKmh: number;
  radiationWm2: number;
  weatherCode: number;
  europeanAqi: number; // -1 = unavailable
  pollenMax: number; // -1 = unavailable
};

export type DailySummary = {
  valid: boolean;
  dayKey: number;
  minTempC: number;
  maxTempC: number;
  sunrise: number;
  sunset: number;
};

export type WeatherForecast = {
  available: boolean;
  lastFetchOk: boolean;
  fetchedAt: number;
  current: CurrentWeather;
  days: DailySummary[];
  slots: ForecastSlot[];
};

export type VentSlotWindow = {
  valid: boolean;
  start: number;
  end: number;
  meanTempC: number;
  maxPrecipMm: number;
  maxWindKmh: number;
  rainWarning: boolean;
  windWarning: boolean;
  airWarning: boolean;
  pollenWarning: boolean;
  score: number;
};

export type ClimateAdvice = {
  valid: boolean;
  targetTempC: number;
  comfortableMarginToday: boolean;
  earlyWakeActiveToday: boolean;
  effectiveVentStartTodayMin: number;
  effectiveVentEndTodayMin: number;
  effectiveVentTargetMin: number;
  windowAction: WindowAction;
  ventilatedTodayMin: number;
  openSessionMin: number;
  remainingVentMin: number;
  bestToday: VentSlotWindow;
  bestRemainingToday: VentSlotWindow;
  bestTomorrow: VentSlotWindow;
  windowHeadline: string;
  windowDetail: string;
  recommendedBlindsClosed: boolean;
  blindsAction: BlindsAction;
  blindsReason: string;
  blindsNextChange: string;
  hasNextBlindsChange: boolean;
  nextBlindsChangeAt: number;
  nextBlindsClosed: boolean;
};

export function isStormOrHeavyRainCode(code: number): boolean {
  return (
    code === 63 ||
    code === 65 ||
    code === 67 ||
    code === 81 ||
    code === 82 ||
    code === 95 ||
    code === 96 ||
    code === 99
  );
}

export function isRainOrSnowCode(code: number): boolean {
  return (code >= 51 && code <= 86) || (code >= 95 && code <= 99);
}

export function weatherDescriptionEs(code: number): string {
  switch (code) {
    case 0:
      return 'Despejado';
    case 1:
      return 'Poco nuboso';
    case 2:
      return 'Parcial nub.';
    case 3:
      return 'Cubierto';
    case 45:
    case 48:
      return 'Niebla';
    case 51:
    case 53:
    case 55:
      return 'Llovizna';
    case 56:
    case 57:
      return 'Lloviz. hel.';
    case 61:
    case 63:
    case 65:
      return 'Lluvia';
    case 66:
    case 67:
      return 'Lluvia hel.';
    case 71:
    case 73:
    case 75:
    case 77:
      return 'Nieve';
    case 80:
    case 81:
    case 82:
      return 'Chubascos';
    case 85:
    case 86:
      return 'Chub. nieve';
    case 95:
      return 'Tormenta';
    case 96:
    case 99:
      return 'Granizo';
    default:
      return 'Sin detalle';
  }
}

export function weatherIconKey(code: number, isDay: boolean): WeatherIcon {
  if (code === 0) return isDay ? 'clear_day' : 'clear_night';
  if (code === 1 || code === 2) return isDay ? 'partly_cloudy_day' : 'partly_cloudy_night';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 95) return 'storm';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 51) return 'rain';
  return isDay ? 'clear_day' : 'clear_night';
}

export function aqiLabelEs(aqi: number): string {
  if (aqi < 20) return 'Bueno';
  if (aqi < 40) return 'Bien';
  if (aqi < 60) return 'Mod.';
  if (aqi < 80) return 'Malo';
  return 'Muy malo';
}

export const WINTER_VENT_TARGET_MIN = 8;

export function dynamicVentTargetMin(dayMaxC: number, settings: ClimateSettings): number {
  const configured = settings.ventTargetMin;
  if (configured <= WINTER_VENT_TARGET_MIN) return configured;
  if (dayMaxC <= 13.0) return WINTER_VENT_TARGET_MIN;
  if (dayMaxC >= 18.0) return configured;
  const ratio = (dayMaxC - 13.0) / 5.0;
  return Math.round(WINTER_VENT_TARGET_MIN + ratio * (configured - WINTER_VENT_TARGET_MIN));
}

export function dynamicTargetTemp(dayMaxC: number, settings: ClimateSettings): number {
  const base = settings.comfortTargetC;
  const excess = Math.max(0, dayMaxC - (base + 3.5));
  const adjusted = base - 0.5 * excess;
  return Math.max(16, Math.min(base, adjusted));
}

export function isEarlyWakeActive(dayKey: number, state: HomeState): boolean {
  return state.earlyWakeDayKey === dayKey && state.earlyWakeMin >= 0;
}

export function scheduleForTimestamp(
  ts: number,
  state: HomeState,
  settings: ClimateSettings,
): { startMin: number; endMin: number } {
  const weekend = isWeekendAt(ts, settings.tzIana);
  let startMin = weekend ? settings.weekendVentStartMin : settings.ventStartMin;
  const endMin = weekend ? settings.weekendVentEndMin : settings.ventEndMin;
  const dayKey = localDayKey(ts, settings.tzIana);
  if (isEarlyWakeActive(dayKey, state)) {
    startMin = Math.min(startMin, state.earlyWakeMin);
  }
  return { startMin, endMin };
}

export function canTriggerEarlyWake(
  now: number,
  state: HomeState,
  settings: ClimateSettings,
): boolean {
  const today = localDayKey(now, settings.tzIana);
  if (isEarlyWakeActive(today, state)) return false;
  const minOfDay = localMinutesOfDay(now, settings.tzIana);
  const baseStart = isWeekendAt(now, settings.tzIana)
    ? settings.weekendVentStartMin
    : settings.ventStartMin;
  const morningCutoff = Math.max(baseStart, settings.nightSleepEnabled ? settings.sleepEndMin : 0);
  return minOfDay < morningCutoff;
}

export function syncDayRollover(state: HomeState, now: number, tzIana: string): boolean {
  const today = localDayKey(now, tzIana);
  let changed = false;
  if (state.earlyWakeDayKey !== 0 && state.earlyWakeDayKey !== today) {
    state.earlyWakeDayKey = 0;
    state.earlyWakeMin = -1;
    changed = true;
  }
  if (state.ventilatedDayKey !== today) {
    state.ventilatedDayKey = today;
    state.ventilatedTodaySec = 0;
    if (state.windowsOpen) state.windowsChangedAt = now;
    changed = true;
  }
  return changed;
}

export function triggerEarlyWake(state: HomeState, now: number, tzIana: string): void {
  syncDayRollover(state, now, tzIana);
  state.earlyWakeDayKey = localDayKey(now, tzIana);
  state.earlyWakeMin = Math.floor(localMinutesOfDay(now, tzIana) / 15) * 15;
}

export function clearEarlyWake(state: HomeState): void {
  state.earlyWakeDayKey = 0;
  state.earlyWakeMin = -1;
}

export function isNightSleepNow(
  now: number,
  state: HomeState,
  settings: ClimateSettings,
): boolean {
  if (!settings.nightSleepEnabled) return false;
  const minOfDay = localMinutesOfDay(now, settings.tzIana);
  const start = settings.sleepStartMin;
  const end = settings.sleepEndMin;
  if (start === end) return false;
  if (
    isEarlyWakeActive(localDayKey(now, settings.tzIana), state) &&
    minOfDay >= state.earlyWakeMin &&
    minOfDay < end
  ) {
    return false;
  }
  if (start < end) return minOfDay >= start && minOfDay < end;
  return minOfDay >= start || minOfDay < end;
}

export function toggleWindows(state: HomeState, now: number, tzIana: string): void {
  syncDayRollover(state, now, tzIana);
  if (state.windowsOpen) {
    if (state.windowsChangedAt > 0 && now > state.windowsChangedAt) {
      const delta = Math.min(now - state.windowsChangedAt, 12 * 3600);
      state.ventilatedTodaySec += delta;
    }
    state.windowsOpen = false;
    state.windowsChangedAt = now;
  } else {
    state.windowsOpen = true;
    state.windowsChangedAt = now;
  }
}

export function toggleBlinds(state: HomeState, now: number): void {
  state.blindsClosed = !state.blindsClosed;
  state.blindsChangedAt = now;
}

export function resetTodayVentilation(state: HomeState, now: number, tzIana: string): void {
  state.ventilatedDayKey = localDayKey(now, tzIana);
  state.ventilatedTodaySec = 0;
  if (state.windowsOpen) state.windowsChangedAt = now;
}

export type BlindsDecision = {
  close: boolean;
  reason: string;
};

export function evaluateBlinds(
  tempC: number,
  radiationWm2: number,
  isDay: boolean,
  localMinOfDay: number,
  dayMaxC: number,
  prevClosed: boolean,
  settings: ClimateSettings,
): BlindsDecision {
  const h = prevClosed ? 1.0 : 0.0;

  let insColdOff = 0.0;
  let insHotOff = 0.0;
  if (settings.insulation === 0) {
    insColdOff = 2.0;
    insHotOff = -1.0;
  } else if (settings.insulation === 2) {
    insColdOff = -2.0;
    insHotOff = 1.0;
  }

  let dayColdPriOff = 0.0;
  let dayHotPriOff = 0.0;
  let baseRadTrigger = 280.0;
  if (settings.daylightPriority === 1) {
    dayColdPriOff = 2.0;
    dayHotPriOff = -1.0;
    baseRadTrigger = 230.0;
  } else if (settings.daylightPriority === 2) {
    dayColdPriOff = 4.0;
    dayHotPriOff = -2.0;
    baseRadTrigger = 180.0;
  }

  const hotC = settings.blindsDayHotC + insHotOff + dayHotPriOff;
  const nightColdC = settings.blindsNightColdC + insColdOff;
  const dayColdC = settings.blindsDayColdC + insColdOff + dayColdPriOff;
  const radTrig = prevClosed ? baseRadTrigger - 40.0 : baseRadTrigger;

  if (!isDay) {
    if (tempC <= nightColdC + h) return { close: true, reason: 'Frío nocturno' };
    if (tempC >= hotC - h) return { close: true, reason: 'Noche muy cálida' };
    if (dayMaxC >= 27.0) return { close: false, reason: 'Refrescar noche' };
    return { close: false, reason: 'Noche templada' };
  }

  if (tempC >= hotC - h) return { close: true, reason: 'Calor exterior' };

  const southHem = settings.latitude < 0.0;
  const m = settings.facadeMask;
  const hasSunnyPole = southHem
    ? (m & (FACADE_BITS.NW | FACADE_BITS.N | FACADE_BITS.NE)) !== 0
    : (m & (FACADE_BITS.SE | FACADE_BITS.S | FACADE_BITS.SW)) !== 0;
  const hasMiddaySun = southHem ? (m & FACADE_BITS.N) !== 0 : (m & FACADE_BITS.S) !== 0;
  const hasMorningSun = (m & (FACADE_BITS.E | (southHem ? FACADE_BITS.NE : FACADE_BITS.SE))) !== 0;
  const hasEarlyNE = !southHem && (m & FACADE_BITS.NE) !== 0;
  const hasAfternoonSun =
    (m & (FACADE_BITS.W | (southHem ? FACADE_BITS.NW : FACADE_BITS.SW))) !== 0;
  const hasLateNW = !southHem && (m & FACADE_BITS.NW) !== 0;

  if (radiationWm2 >= radTrig) {
    if (
      hasMiddaySun &&
      localMinOfDay >= 11 * 60 &&
      localMinOfDay < 16 * 60 + 30 &&
      tempC >= hotC - 4.0 - h
    ) {
      return { close: true, reason: 'Sol mediodía' };
    }
    if (
      hasAfternoonSun &&
      localMinOfDay >= 13 * 60 + 30 &&
      localMinOfDay < 20 * 60 &&
      tempC >= hotC - 3.0 - h
    ) {
      return { close: true, reason: 'Sol tarde' };
    }
    if (hasLateNW && localMinOfDay >= 16 * 60 + 30 && tempC >= hotC - 3.0 - h) {
      return { close: true, reason: 'Sol tarde (NO)' };
    }
    if (
      hasMorningSun &&
      localMinOfDay >= 8 * 60 + 30 &&
      localMinOfDay < 13 * 60 &&
      tempC >= hotC - 3.0 - h
    ) {
      return { close: true, reason: 'Sol mañana' };
    }
    if (
      hasEarlyNE &&
      localMinOfDay >= 7 * 60 + 30 &&
      localMinOfDay < 10 * 60 + 30 &&
      tempC >= hotC - 2.0 - h
    ) {
      return { close: true, reason: 'Sol mañana (NE)' };
    }
  }

  if (
    hasSunnyPole &&
    tempC < settings.comfortTargetC &&
    localMinOfDay >= 10 * 60 &&
    localMinOfDay < 16 * 60 + 30 &&
    radiationWm2 >= 180.0
  ) {
    return { close: false, reason: 'Aprovechar sol' };
  }

  if (settings.blindsDayColdC > DAY_COLD_OFF && tempC <= dayColdC + h) {
    return { close: true, reason: 'Frío extremo' };
  }

  if (dayMaxC >= 27.0 && tempC < hotC - 2.0) return { close: false, reason: 'Luz y refrescar' };
  return { close: false, reason: 'Luz natural' };
}

export function isDaylightAt(ts: number, forecast: WeatherForecast, tzIana: string): boolean {
  const key = localDayKey(ts, tzIana);
  for (const day of forecast.days) {
    if (day.valid && day.dayKey === key && day.sunrise > 0 && day.sunset > 0) {
      return ts >= day.sunrise && ts < day.sunset;
    }
  }
  const m = localMinutesOfDay(ts, tzIana);
  return m >= 8 * 60 && m < 20 * 60;
}

export function dayMaxForKey(key: number, forecast: WeatherForecast, fallbackC: number): number {
  for (const day of forecast.days) {
    if (day.valid && day.dayKey === key) return day.maxTempC;
  }
  return fallbackC;
}

function weatherThresholds(sens: number) {
  if (sens === 0) {
    return { lightRainMm: 0.4, hardRainMm: 1.0, windPenKmh: 35.0, windUrgKmh: 50.0 };
  }
  if (sens === 2) {
    return { lightRainMm: 0.02, hardRainMm: 0.15, windPenKmh: 18.0, windUrgKmh: 32.0 };
  }
  return { lightRainMm: 0.1, hardRainMm: 0.4, windPenKmh: 25.0, windUrgKmh: 42.0 };
}

function nearestSlotIndex(forecast: WeatherForecast, ts: number): number {
  let best = -1;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = 0; i < forecast.slots.length; i++) {
    const diff = Math.abs(ts - forecast.slots[i]!.timestamp);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = i;
    }
  }
  return best;
}

export function resolveCurrentWeather(
  forecast: WeatherForecast,
  now: number,
  tzIana: string,
): CurrentWeather {
  if (forecast.current.valid && now >= forecast.fetchedAt && now - forecast.fetchedAt < 45 * 60) {
    const cur: CurrentWeather = { ...forecast.current };
    const idx = nearestSlotIndex(forecast, now);
    if (idx >= 0) cur.radiationWm2 = forecast.slots[idx]!.radiationWm2;
    cur.isDay = isDaylightAt(now, forecast, tzIana);
    return cur;
  }
  const idx = nearestSlotIndex(forecast, now);
  if (idx < 0) {
    return {
      valid: false,
      tempC: 0,
      apparentC: 0,
      humidityPct: 0,
      windKmh: 0,
      precipMm: 0,
      radiationWm2: 0,
      weatherCode: -1,
      isDay: true,
      timestamp: now,
      airQualityValid: false,
      europeanAqi: 0,
      pm25: 0,
      pollenMax: 0,
    };
  }
  const s = forecast.slots[idx]!;
  return {
    valid: true,
    tempC: s.tempC,
    apparentC: s.tempC,
    humidityPct: s.humidityPct,
    windKmh: s.windKmh,
    precipMm: s.precipMm,
    radiationWm2: s.radiationWm2,
    weatherCode: s.weatherCode,
    isDay: isDaylightAt(now, forecast, tzIana),
    timestamp: s.timestamp,
    airQualityValid: s.europeanAqi >= 0,
    europeanAqi: s.europeanAqi >= 0 ? s.europeanAqi : 0,
    pm25: 0,
    pollenMax: Math.max(0, s.pollenMax),
  };
}

function emptyVentWindow(): VentSlotWindow {
  return {
    valid: false,
    start: 0,
    end: 0,
    meanTempC: 0,
    maxPrecipMm: 0,
    maxWindKmh: 0,
    rainWarning: false,
    windWarning: false,
    airWarning: false,
    pollenWarning: false,
    score: 1e9,
  };
}

function findBestWindow(
  forecast: WeatherForecast,
  dayKey: number,
  minStart: number,
  slotCount: number,
  targetTempC: number,
  ventStartMin: number,
  ventEndMin: number,
  settings: ClimateSettings,
): VentSlotWindow {
  const best = emptyVentWindow();
  if (forecast.slots.length < slotCount) return best;

  const { lightRainMm, hardRainMm, windPenKmh } = weatherThresholds(settings.weatherSensitivity);

  for (let i = 0; i + slotCount <= forecast.slots.length; i++) {
    const startTs = forecast.slots[i]!.timestamp;
    if (startTs < minStart) continue;
    if (localDayKey(startTs, settings.tzIana) !== dayKey) continue;

    const startMin = localMinutesOfDay(startTs, settings.tzIana);
    const endMin = startMin + slotCount * 15;
    if (startMin < ventStartMin || endMin > ventEndMin) continue;

    let contiguous = true;
    for (let k = 1; k < slotCount; k++) {
      if (forecast.slots[i + k]!.timestamp - forecast.slots[i + k - 1]!.timestamp !== 15 * 60) {
        contiguous = false;
        break;
      }
    }
    if (!contiguous) continue;

    let sumTemp = 0;
    let sumHum = 0;
    let totalPrecip = 0;
    let maxPrecip = 0;
    let maxWind = 0;
    let maxAqi = -1;
    let maxPollen = -1;
    let storm = false;
    let anyRainCode = false;

    for (let k = 0; k < slotCount; k++) {
      const s = forecast.slots[i + k]!;
      sumTemp += s.tempC;
      sumHum += s.humidityPct;
      totalPrecip += s.precipMm;
      if (s.precipMm > maxPrecip) maxPrecip = s.precipMm;
      if (s.windKmh > maxWind) maxWind = s.windKmh;
      if (s.europeanAqi > maxAqi) maxAqi = s.europeanAqi;
      if (s.pollenMax > maxPollen) maxPollen = s.pollenMax;
      if (isStormOrHeavyRainCode(s.weatherCode)) storm = true;
      if (isRainOrSnowCode(s.weatherCode)) anyRainCode = true;
    }

    const meanTemp = sumTemp / slotCount;
    const meanHum = sumHum / slotCount;
    let score = Math.abs(meanTemp - targetTempC);

    let rainWarn = false;
    if (storm || totalPrecip >= hardRainMm) {
      score += 15.0;
      rainWarn = true;
    } else if (totalPrecip >= lightRainMm || (anyRainCode && settings.weatherSensitivity !== 0)) {
      score += 4.5;
      rainWarn = true;
    }

    if (maxWind > windPenKmh) score += 0.25 * (maxWind - windPenKmh);
    if (meanTemp > 24.0 && meanHum > 75.0) score += 2.0;

    let airWarn = false;
    if (settings.airQualityEnabled && maxAqi >= 60) {
      score += maxAqi >= 80 ? 10.0 : 5.0;
      airWarn = true;
    }

    let pollenWarn = false;
    if (settings.pollenAlertEnabled && maxPollen >= 50) {
      score += maxPollen >= 100 ? 8.0 : 4.0;
      pollenWarn = true;
    }

    if (!best.valid || score < best.score) {
      best.valid = true;
      best.start = startTs;
      best.end = startTs + slotCount * 15 * 60;
      best.meanTempC = meanTemp;
      best.maxPrecipMm = maxPrecip;
      best.maxWindKmh = maxWind;
      best.rainWarning = rainWarn;
      best.windWarning = maxWind > windPenKmh + 8.0;
      best.airWarning = airWarn;
      best.pollenWarning = pollenWarn;
      best.score = score;
    }
  }
  return best;
}

function hasComfortableMargin(
  forecast: WeatherForecast,
  dayKey: number,
  ventStartMin: number,
  ventEndMin: number,
  settings: ClimateSettings,
): boolean {
  let consecutive = 0;
  const lo = settings.comfortTargetC - 2.5;
  const hi = settings.comfortTargetC + 2.5;
  for (const s of forecast.slots) {
    if (localDayKey(s.timestamp, settings.tzIana) !== dayKey) continue;
    const m = localMinutesOfDay(s.timestamp, settings.tzIana);
    if (m < ventStartMin || m >= ventEndMin) continue;
    if (s.tempC >= lo && s.tempC <= hi && s.precipMm <= 0.1 && s.windKmh <= 28.0) {
      if (++consecutive >= 12) return true;
    } else {
      consecutive = 0;
    }
  }
  return false;
}

function shortWarningTag(w: VentSlotWindow): string | undefined {
  if (w.rainWarning) return 'Lluvia';
  if (w.windWarning) return 'Viento';
  if (w.airWarning) return 'Aire';
  if (w.pollenWarning) return 'Polen';
  return undefined;
}

function evaluateWindowAdvice(
  cur: CurrentWeather,
  todayMaxC: number,
  state: HomeState,
  settings: ClimateSettings,
  now: number,
  advice: ClimateAdvice,
): void {
  const { hardRainMm, windUrgKmh } = weatherThresholds(settings.weatherSensitivity);
  const comfortLo = settings.comfortTargetC - 2.5;
  const comfortHi = settings.comfortTargetC + 2.5;

  const rainingHard =
    cur.precipMm >= hardRainMm ||
    isStormOrHeavyRainCode(cur.weatherCode) ||
    (settings.weatherSensitivity === 2 && isRainOrSnowCode(cur.weatherCode));
  const windyUrgent = cur.windKmh >= windUrgKmh;
  const badAirNow = settings.airQualityEnabled && cur.airQualityValid && cur.europeanAqi >= 80;
  const highPollenNow = settings.pollenAlertEnabled && cur.airQualityValid && cur.pollenMax >= 100.0;

  const comfortableNow =
    cur.tempC >= comfortLo &&
    cur.tempC <= comfortHi &&
    !rainingHard &&
    !windyUrgent &&
    !badAirNow &&
    !highPollenNow;

  const minOfDay = localMinutesOfDay(now, settings.tzIana);
  const freeCoolingNow =
    settings.freeCoolingEnabled &&
    todayMaxC >= 28.0 &&
    (!cur.isDay || minOfDay >= 21 * 60) &&
    cur.tempC <= settings.freeCoolingMaxC &&
    cur.tempC >= 15.0 &&
    !rainingHard &&
    !windyUrgent &&
    !badAirNow &&
    !highPollenNow;

  if (state.windowsOpen) {
    if (rainingHard) {
      advice.windowAction = 'CloseNow';
      advice.windowHeadline = '¡CIERRA! Llueve';
      advice.windowDetail = `Abiertas ${advice.openSessionMin} min · ${cur.tempC.toFixed(1)} °C`;
      return;
    }
    if (windyUrgent) {
      advice.windowAction = 'CloseNow';
      advice.windowHeadline = '¡CIERRA! Viento';
      advice.windowDetail = `Rachas ${cur.windKmh.toFixed(0)} km/h · ${advice.openSessionMin} min`;
      return;
    }
    if (freeCoolingNow) {
      advice.windowAction = 'OpenComfortable';
      advice.windowHeadline = 'Refresco noche';
      advice.windowDetail = `Deja abiertas · ${cur.tempC.toFixed(1)} °C`;
      return;
    }
    if (advice.remainingVentMin <= 0) {
      if (comfortableNow) {
        advice.windowAction = 'OpenComfortable';
        advice.windowHeadline = `${advice.ventilatedTodayMin}m OK · Confort`;
        advice.windowDetail = 'Puedes dejarlas abiertas';
      } else {
        advice.windowAction = 'CloseNow';
        advice.windowHeadline = '¡CIERRA VENTANAS!';
        advice.windowDetail =
          cur.tempC < comfortLo
            ? `Listo (${advice.ventilatedTodayMin} m) · Hace frío`
            : `Listo (${advice.ventilatedTodayMin} m) · Hace calor`;
      }
      return;
    }
    if (cur.tempC <= 4.0 && advice.openSessionMin >= Math.min(WINTER_VENT_TARGET_MIN, advice.effectiveVentTargetMin)) {
      advice.windowAction = 'CloseNow';
      advice.windowHeadline = '¡CIERRA! Frío';
      advice.windowDetail = `Llevas ${advice.openSessionMin} min · ${cur.tempC.toFixed(1)} °C`;
      return;
    }
    if (cur.tempC >= settings.blindsDayHotC && advice.openSessionMin >= 10) {
      advice.windowAction = 'CloseNow';
      advice.windowHeadline = '¡CIERRA! Calor';
      advice.windowDetail = `Llevas ${advice.openSessionMin} min · ${cur.tempC.toFixed(1)} °C`;
      return;
    }
    advice.windowAction = 'KeepOpen';
    advice.windowHeadline = `Abiertas ${advice.ventilatedTodayMin}/${advice.effectiveVentTargetMin}m`;
    advice.windowDetail = `Cierra en ${advice.remainingVentMin} min`;
    return;
  }

  // Windows are CLOSED.
  if (freeCoolingNow) {
    advice.windowAction = 'FreeCoolOpen';
    advice.windowHeadline = 'Refresca noche';
    advice.windowDetail = `Abre esta noche · ${cur.tempC.toFixed(1)} °C`;
    return;
  }

  if (advice.remainingVentMin <= 0) {
    advice.windowAction = 'DoneToday';
    advice.windowHeadline = `Ventilado ${advice.ventilatedTodayMin}m`;
    if (advice.bestTomorrow.valid) {
      const s = formatHm(advice.bestTomorrow.start, settings.tzIana);
      const e = formatHm(advice.bestTomorrow.end, settings.tzIana);
      advice.windowDetail = `Mañana ${s}-${e} (${advice.bestTomorrow.meanTempC.toFixed(0)}°)`;
    } else {
      advice.windowDetail = 'Objetivo diario cumplido';
    }
    return;
  }

  const chosen = advice.bestRemainingToday.valid ? advice.bestRemainingToday : advice.bestToday;
  const insideTodayBest =
    advice.bestToday.valid && now >= advice.bestToday.start - 5 * 60 && now < advice.bestToday.end;
  const insideRemaining =
    advice.bestRemainingToday.valid &&
    now >= advice.bestRemainingToday.start - 5 * 60 &&
    now < advice.bestRemainingToday.end;

  if (insideTodayBest || insideRemaining) {
    advice.windowAction = 'OpenNow';
    advice.windowHeadline = '¡VENTILA AHORA!';
    const warn = shortWarningTag(chosen);
    advice.windowDetail = warn
      ? `Faltan ${advice.remainingVentMin}m · ${chosen.meanTempC.toFixed(1)}° (${warn})`
      : `Abrir ${advice.remainingVentMin} min · ${chosen.meanTempC.toFixed(1)} °C`;
    return;
  }

  if (advice.bestRemainingToday.valid) {
    advice.windowAction = 'WaitToday';
    const s = formatHm(advice.bestRemainingToday.start, settings.tzIana);
    const e = formatHm(advice.bestRemainingToday.end, settings.tzIana);
    advice.windowHeadline = `${s} - ${e}`;
    const warn = shortWarningTag(advice.bestRemainingToday);
    if (warn) {
      advice.windowDetail = `${advice.bestRemainingToday.meanTempC.toFixed(1)} °C · Aviso ${warn}`;
    } else if (advice.ventilatedTodayMin > 0) {
      advice.windowDetail = `Faltan ${advice.remainingVentMin} min · ${advice.bestRemainingToday.meanTempC.toFixed(1)} °C`;
    } else if (advice.comfortableMarginToday) {
      advice.windowDetail = `${advice.bestRemainingToday.meanTempC.toFixed(1)} °C · Buen margen`;
    } else {
      advice.windowDetail = `Previsto ${advice.bestRemainingToday.meanTempC.toFixed(1)} °C`;
    }
    return;
  }

  advice.windowAction = 'WaitTomorrow';
  if (advice.bestTomorrow.valid) {
    const s = formatHm(advice.bestTomorrow.start, settings.tzIana);
    const e = formatHm(advice.bestTomorrow.end, settings.tzIana);
    advice.windowHeadline = `Mañ. ${s}-${e}`;
    advice.windowDetail = `Previsto ${advice.bestTomorrow.meanTempC.toFixed(1)} °C`;
  } else {
    advice.windowHeadline = 'Fuera de horario';
    advice.windowDetail = 'Siguiente día pendiente';
  }
}

function findNextBlindsTransition(
  forecast: WeatherForecast,
  settings: ClimateSettings,
  now: number,
  currentClosed: boolean,
  advice: ClimateAdvice,
): void {
  let simClosed = currentClosed;
  const horizon = now + 24 * 3600;
  for (const s of forecast.slots) {
    if (s.timestamp <= now) continue;
    if (s.timestamp > horizon) break;
    const day = isDaylightAt(s.timestamp, forecast, settings.tzIana);
    const maxC = dayMaxForKey(localDayKey(s.timestamp, settings.tzIana), forecast, s.tempC);
    const d = evaluateBlinds(
      s.tempC,
      s.radiationWm2,
      day,
      localMinutesOfDay(s.timestamp, settings.tzIana),
      maxC,
      simClosed,
      settings,
    );
    if (d.close !== currentClosed) {
      advice.hasNextBlindsChange = true;
      advice.nextBlindsChangeAt = s.timestamp;
      advice.nextBlindsClosed = d.close;
      const hm = formatHm(s.timestamp, settings.tzIana);
      advice.blindsNextChange = `${d.close ? 'Cerrar' : 'Abrir'} a las ${hm}`;
      return;
    }
    simClosed = d.close;
  }
  advice.blindsNextChange = 'Sin cambios 24h';
}

export function evaluateClimateAdvice(
  forecast: WeatherForecast,
  state: HomeState,
  settings: ClimateSettings,
  now: number,
): ClimateAdvice {
  const todayKey = localDayKey(now, settings.tzIana);
  const { startMin: todayStartMin, endMin: todayEndMin } = scheduleForTimestamp(now, state, settings);

  const advice: ClimateAdvice = {
    valid: false,
    targetTempC: settings.comfortTargetC,
    comfortableMarginToday: false,
    earlyWakeActiveToday: isEarlyWakeActive(todayKey, state),
    effectiveVentStartTodayMin: todayStartMin,
    effectiveVentEndTodayMin: todayEndMin,
    effectiveVentTargetMin: settings.ventTargetMin,
    windowAction: 'NoData',
    ventilatedTodayMin: 0,
    openSessionMin: 0,
    remainingVentMin: settings.ventTargetMin,
    bestToday: emptyVentWindow(),
    bestRemainingToday: emptyVentWindow(),
    bestTomorrow: emptyVentWindow(),
    windowHeadline: 'Sin datos',
    windowDetail: 'Esperando previsión',
    recommendedBlindsClosed: false,
    blindsAction: 'NoData',
    blindsReason: 'Sin datos',
    blindsNextChange: '',
    hasNextBlindsChange: false,
    nextBlindsChangeAt: 0,
    nextBlindsClosed: false,
  };

  if (!forecast.available || forecast.slots.length === 0) return advice;

  advice.valid = true;
  const tomorrowRef = now + 24 * 3600;
  const tomorrowKey = localDayKey(tomorrowRef, settings.tzIana);

  const cur = resolveCurrentWeather(forecast, now, settings.tzIana);
  const todayMaxC = dayMaxForKey(todayKey, forecast, cur.tempC);
  const tomorrowMaxC = dayMaxForKey(tomorrowKey, forecast, todayMaxC);

  advice.targetTempC = dynamicTargetTemp(todayMaxC, settings);
  advice.effectiveVentTargetMin = dynamicVentTargetMin(todayMaxC, settings);

  const baseSec = state.ventilatedDayKey === todayKey ? state.ventilatedTodaySec : 0;
  let sessionSec = 0;
  if (state.windowsOpen && state.windowsChangedAt > 0 && now > state.windowsChangedAt) {
    sessionSec = Math.min(now - state.windowsChangedAt, 12 * 3600);
  }
  const totalSec = baseSec + sessionSec;
  const targetSec = advice.effectiveVentTargetMin * 60;

  advice.ventilatedTodayMin = Math.floor(totalSec / 60);
  advice.openSessionMin = Math.floor(sessionSec / 60);
  advice.remainingVentMin = totalSec >= targetSec ? 0 : Math.ceil((targetSec - totalSec) / 60);

  const fullSlots = Math.max(1, Math.min(4, Math.ceil(advice.effectiveVentTargetMin / 15)));
  const remSlots =
    advice.remainingVentMin > 0
      ? Math.max(1, Math.min(4, Math.ceil(advice.remainingVentMin / 15)))
      : fullSlots;
  const tomorrowTargetMin = dynamicVentTargetMin(tomorrowMaxC, settings);
  const tomorrowSlots = Math.max(1, Math.min(4, Math.ceil(tomorrowTargetMin / 15)));

  const { startMin: tomStartMin, endMin: tomEndMin } = scheduleForTimestamp(
    tomorrowRef,
    state,
    settings,
  );

  advice.bestToday = findBestWindow(
    forecast,
    todayKey,
    0,
    fullSlots,
    advice.targetTempC,
    todayStartMin,
    todayEndMin,
    settings,
  );
  advice.bestRemainingToday = findBestWindow(
    forecast,
    todayKey,
    now - 14 * 60,
    remSlots,
    advice.targetTempC,
    todayStartMin,
    todayEndMin,
    settings,
  );
  const tomorrowTargetC = dynamicTargetTemp(tomorrowMaxC, settings);
  advice.bestTomorrow = findBestWindow(
    forecast,
    tomorrowKey,
    0,
    tomorrowSlots,
    tomorrowTargetC,
    tomStartMin,
    tomEndMin,
    settings,
  );
  advice.comfortableMarginToday = hasComfortableMargin(
    forecast,
    todayKey,
    todayStartMin,
    todayEndMin,
    settings,
  );

  evaluateWindowAdvice(cur, todayMaxC, state, settings, now, advice);

  const nowMin = localMinutesOfDay(now, settings.tzIana);
  const blindsNow = evaluateBlinds(
    cur.tempC,
    cur.radiationWm2,
    cur.isDay,
    nowMin,
    todayMaxC,
    state.lastBlindsClosed,
    settings,
  );
  advice.recommendedBlindsClosed = blindsNow.close;
  advice.blindsReason = blindsNow.reason;

  if (blindsNow.close && !state.blindsClosed) {
    advice.blindsAction = 'CloseNow';
  } else if (!blindsNow.close && state.blindsClosed) {
    advice.blindsAction = 'OpenNow';
  } else if (blindsNow.close) {
    advice.blindsAction = 'SyncedClosed';
  } else {
    advice.blindsAction = 'SyncedOpen';
  }

  findNextBlindsTransition(forecast, settings, now, blindsNow.close, advice);
  return advice;
}
