import {
  DAY_COLD_OFF,
  FACADE_NAMES_ES,
  hasWeightedFacadeCounts,
  normalizeFacadeCounts,
  type BlindFacadeAdvice,
  type BlindsAction,
  type ClimateSettings,
  type HomeState,
  type WeatherIcon,
  type WindowAction,
} from '@project/contracts';
import {
  computePsychrometrics,
  equilibriumSolarIrradianceWm2,
  evaluateFacadesSolar,
  runningMeanOutdoorTemp,
} from './climate-physics.js';
import { formatHm, isWeekendAt, localDayKey, localMinutesOfDay } from './timezone.js';

export type CurrentWeather = {
  valid: boolean;
  tempC: number;
  apparentC: number;
  humidityPct: number;
  windKmh: number;
  precipMm: number;
  radiationWm2: number;
  dniWm2: number; // -1 = unavailable
  dhiWm2: number; // -1 = unavailable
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
  dniWm2: number; // -1 = unavailable
  dhiWm2: number; // -1 = unavailable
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

export type ThermalContext = {
  todayMaxC: number;
  prevDayMaxC?: number;
  runningMeanC?: number;
  effectiveWarmthC: number;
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
  humidityWarning: boolean;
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
  recommendedBlindsMask: number;
  blindsAction: BlindsAction;
  blindsReason: string;
  blindsKind: 'none' | 'hot' | 'cold';
  blindsFacades: BlindFacadeAdvice[];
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
export const HEAT_VENT_TARGET_MIN = 10;

export function dynamicVentTargetMin(
  dayMaxC: number,
  settings: ClimateSettings,
  bestSlotTempC?: number,
): number {
  const configured = settings.ventTargetMin;
  let target = configured;

  if (configured > WINTER_VENT_TARGET_MIN) {
    if (dayMaxC <= 13.0) {
      target = WINTER_VENT_TARGET_MIN;
    } else if (dayMaxC < 18.0) {
      const ratio = (dayMaxC - 13.0) / 5.0;
      target = Math.round(WINTER_VENT_TARGET_MIN + ratio * (configured - WINTER_VENT_TARGET_MIN));
    }
  }

  // Symmetric shock-ventilation reduction in heatwaves when even the best slot is hot
  if (bestSlotTempC !== undefined && target > HEAT_VENT_TARGET_MIN) {
    const heatLo = settings.comfortTargetC + 3.5;
    const heatHi = settings.comfortTargetC + 6.0;
    if (bestSlotTempC >= heatHi) {
      target = Math.min(target, HEAT_VENT_TARGET_MIN);
    } else if (bestSlotTempC > heatLo) {
      const ratio = (bestSlotTempC - heatLo) / (heatHi - heatLo);
      const heatTarget = Math.round(target - ratio * (target - HEAT_VENT_TARGET_MIN));
      target = Math.min(target, heatTarget);
    }
  }

  return target;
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

export function resolveBlindsClosedMask(state: HomeState, facadeMask: number): number {
  if (facadeMask === 0) return state.blindsClosed ? 1 : 0;
  if (typeof state.blindsClosedMask === 'number') {
    return state.blindsClosedMask & facadeMask;
  }
  return state.blindsClosed ? facadeMask : 0;
}

export function resolveLastBlindsClosedMask(state: HomeState, facadeMask: number): number {
  if (facadeMask === 0) return state.lastBlindsClosed ? 1 : 0;
  if (typeof state.lastBlindsClosedMask === 'number') {
    return state.lastBlindsClosedMask & facadeMask;
  }
  return state.lastBlindsClosed ? facadeMask : 0;
}

export function toggleBlinds(state: HomeState, now: number, facadeMask = 0): void {
  if (facadeMask === 0) {
    state.blindsClosed = !state.blindsClosed;
    state.blindsClosedMask = state.blindsClosed ? 1 : 0;
    state.blindsChangedAt = now;
    return;
  }
  const currentMask = resolveBlindsClosedMask(state, facadeMask);
  const allClosed = (currentMask & facadeMask) === facadeMask;
  const nextMask = allClosed ? 0 : facadeMask;
  state.blindsClosedMask = nextMask;
  state.blindsClosed = !allClosed;
  state.blindsChangedAt = now;
}

export function toggleBlindsFacade(
  state: HomeState,
  now: number,
  facadeMask: number,
  bitIndex: number,
): void {
  if (bitIndex < 0 || bitIndex > 7) return;
  const bit = 1 << bitIndex;
  if ((facadeMask & bit) === 0) return;
  const currentMask = resolveBlindsClosedMask(state, facadeMask);
  const nextMask = (currentMask ^ bit) & facadeMask;
  state.blindsClosedMask = nextMask;
  state.blindsClosed = facadeMask !== 0 && nextMask === facadeMask;
  state.blindsChangedAt = now;
}

export function syncBlindsToMask(
  state: HomeState,
  now: number,
  facadeMask: number,
  targetMask: number,
  targetClosed: boolean,
): void {
  if (facadeMask === 0) {
    state.blindsClosed = targetClosed;
    state.blindsClosedMask = targetClosed ? 1 : 0;
    state.blindsChangedAt = now;
    return;
  }
  const nextMask = targetMask & facadeMask;
  state.blindsClosedMask = nextMask;
  state.blindsClosed = nextMask === facadeMask;
  state.blindsChangedAt = now;
}

export function resetTodayVentilation(state: HomeState, now: number, tzIana: string): void {
  state.ventilatedDayKey = localDayKey(now, tzIana);
  state.ventilatedTodaySec = 0;
  if (state.windowsOpen) state.windowsChangedAt = now;
}

export type BlindsEvalInput = {
  timestamp: number;
  tempC: number;
  radiationWm2: number;
  dniWm2?: number;
  dhiWm2?: number;
  isDay: boolean;
  dayMaxC: number;
  prevDayMaxC?: number;
  runningMeanC?: number;
  prevClosed: boolean;
  prevClosedMask?: number;
};

export type BlindsDecision = {
  close: boolean;
  recommendedMask: number;
  reason: string;
  kind: 'none' | 'hot' | 'cold';
  hotClosedWeight: number;
  coldClosedWeight: number;
  facades: BlindFacadeAdvice[];
};

function buildUniformFacades(
  settings: ClimateSettings,
  close: boolean,
  kind: 'none' | 'hot' | 'cold',
  reason: string,
): BlindFacadeAdvice[] {
  const counts = normalizeFacadeCounts(settings.facadeMask, settings.facadeCounts);
  const out: BlindFacadeAdvice[] = [];
  for (let i = 0; i < 8; i++) {
    const count = counts[i] ?? 0;
    if ((settings.facadeMask & (1 << i)) === 0 || count <= 0) continue;
    out.push({
      bitIndex: i,
      name: FACADE_NAMES_ES[i]!,
      count,
      isClosed: false,
      close,
      kind,
      reason,
    });
  }
  return out;
}

function formatFacadeListShort(
  items: { name: string; count: number }[],
  weighted: boolean,
): string {
  return items.map((f) => (weighted ? `${f.count} ${f.name}` : f.name)).join('/');
}

function computeEffectiveWarmthC(
  dayMaxC: number,
  prevDayMaxC?: number,
  runningMeanC?: number,
): number {
  let warmth = dayMaxC;
  if (prevDayMaxC !== undefined) {
    warmth = Math.max(warmth, 0.65 * dayMaxC + 0.35 * prevDayMaxC);
  }
  if (runningMeanC !== undefined && runningMeanC >= 23.0) {
    warmth = Math.max(warmth, runningMeanC + 4.5);
  }
  return warmth;
}

export function evaluateBlinds(
  input: BlindsEvalInput,
  settings: ClimateSettings,
): BlindsDecision {
  const { tempC, radiationWm2, isDay, prevClosed } = input;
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
  let baseVertSolarTrig = 220.0;
  let coldSolarFactor = 1.0;
  if (settings.daylightPriority === 1) {
    dayColdPriOff = 1.5;
    dayHotPriOff = -1.0;
    baseVertSolarTrig = 180.0;
    coldSolarFactor = 1.15;
  } else if (settings.daylightPriority === 2) {
    dayColdPriOff = 3.0;
    dayHotPriOff = -2.0;
    baseVertSolarTrig = 140.0;
    coldSolarFactor = 1.35;
  }

  const hotC = settings.blindsDayHotC + insHotOff + dayHotPriOff;
  const nightColdC = settings.blindsNightColdC + insColdOff;
  const dayColdC = settings.blindsDayColdC + insColdOff + dayColdPriOff;
  const prevMask =
    input.prevClosedMask !== undefined
      ? input.prevClosedMask & settings.facadeMask
      : prevClosed
        ? settings.facadeMask
        : 0;

  const effectiveWarmthC = computeEffectiveWarmthC(
    input.dayMaxC,
    input.prevDayMaxC,
    input.runningMeanC,
  );
  const warmDay = effectiveWarmthC >= 26.5;
  const prevWasHot = (input.prevDayMaxC ?? 0) >= 28.0;

  if (!isDay) {
    if (tempC >= hotC - h) {
      return {
        close: true,
        recommendedMask: settings.facadeMask,
        reason: 'Noche muy cálida',
        kind: 'hot',
        hotClosedWeight: 1,
        coldClosedWeight: 0,
        facades: buildUniformFacades(settings, true, 'hot', 'Noche cálida'),
      };
    }
    if (warmDay || prevWasHot) {
      const summerNightColdC = Math.min(nightColdC, 12.0);
      if (tempC <= summerNightColdC + h) {
        return {
          close: true,
          recommendedMask: settings.facadeMask,
          reason: 'Frío nocturno',
          kind: 'cold',
          hotClosedWeight: 0,
          coldClosedWeight: 1,
          facades: buildUniformFacades(settings, true, 'cold', 'Frío nocturno'),
        };
      }
      return {
        close: false,
        recommendedMask: 0,
        reason: 'Refrescar noche',
        kind: 'none',
        hotClosedWeight: 0,
        coldClosedWeight: 0,
        facades: buildUniformFacades(settings, false, 'none', 'Refrescar'),
      };
    }
    if (tempC <= nightColdC + h) {
      return {
        close: true,
        recommendedMask: settings.facadeMask,
        reason: 'Frío nocturno',
        kind: 'cold',
        hotClosedWeight: 0,
        coldClosedWeight: 1,
        facades: buildUniformFacades(settings, true, 'cold', 'Frío nocturno'),
      };
    }
    return {
      close: false,
      recommendedMask: 0,
      reason: 'Noche templada',
      kind: 'none',
      hotClosedWeight: 0,
      coldClosedWeight: 0,
      facades: buildUniformFacades(settings, false, 'none', 'Templada'),
    };
  }

  // Daytime: extreme ambient heat closes all blinds
  if (tempC >= hotC - h) {
    return {
      close: true,
      recommendedMask: settings.facadeMask,
      reason: 'Calor exterior',
      kind: 'hot',
      hotClosedWeight: 1,
      coldClosedWeight: 0,
      facades: buildUniformFacades(settings, true, 'hot', 'Calor exterior'),
    };
  }

  const counts = normalizeFacadeCounts(settings.facadeMask, settings.facadeCounts);
  const weighted = hasWeightedFacadeCounts(counts);

  // Astronomical vertical irradiance on each configured facade (weighted by window counts)
  const solar = evaluateFacadesSolar(
    input.timestamp,
    settings.latitude,
    settings.longitude,
    settings.facadeMask,
    radiationWm2,
    input.dniWm2 ?? -1,
    input.dhiWm2 ?? -1,
    counts,
  );

  // Direct solar shading threshold depends on expected daily overheating
  let baseSolarMinTempC = hotC - 4.0;
  if (effectiveWarmthC >= 31.0) {
    baseSolarMinTempC = Math.min(baseSolarMinTempC, settings.comfortTargetC);
  } else if (effectiveWarmthC >= 27.0) {
    baseSolarMinTempC = Math.min(baseSolarMinTempC, settings.comfortTargetC + 1.0);
  }

  const iEq = equilibriumSolarIrradianceWm2(settings.comfortTargetC, tempC, settings.insulation);

  // Fallback when no facades are configured (facadeMask === 0)
  if (solar.facades.length === 0) {
    if (settings.blindsDayColdC > DAY_COLD_OFF && tempC <= dayColdC + h) {
      if (solar.shadedVerticalWm2 < iEq * coldSolarFactor) {
        return {
          close: true,
          recommendedMask: 1,
          reason: 'Frío extremo',
          kind: 'cold',
          hotClosedWeight: 0,
          coldClosedWeight: 1,
          facades: [],
        };
      }
      return {
        close: false,
        recommendedMask: 0,
        reason: 'Ganancia solar',
        kind: 'none',
        hotClosedWeight: 0,
        coldClosedWeight: 0,
        facades: [],
      };
    }
    return {
      close: false,
      recommendedMask: 0,
      reason: warmDay && tempC < hotC - 2.0 ? 'Luz y refrescar' : 'Luz natural',
      kind: 'none',
      hotClosedWeight: 0,
      coldClosedWeight: 0,
      facades: [],
    };
  }

  // Evaluate each facade independently with per-facade hysteresis
  const facadeDecisions: (BlindFacadeAdvice & { weight: number; totalWm2: number })[] = [];
  let recommendedMask = 0;
  let hotClosedWeight = 0;
  let coldClosedWeight = 0;
  let solarGainOpenWeight = 0;
  let anyColdCheckActive = false;

  for (const f of solar.facades) {
    const facadeWasClosed = (prevMask & (1 << f.bitIndex)) !== 0;
    const fh = facadeWasClosed ? 1.0 : 0.0;
    const facadeVertTrig = facadeWasClosed ? baseVertSolarTrig - 35.0 : baseVertSolarTrig;

    // Dominant facade (>= 50% of windows, e.g. 4 NE) starts shading 2 C earlier on very hot days
    const dominantAnticipation = effectiveWarmthC >= 31.0 && f.weight >= 0.5 ? 2.0 : 0.0;
    const facadeSolarMinTempC = baseSolarMinTempC - dominantAnticipation;

    if (f.directWm2 >= 80.0 && f.totalWm2 >= facadeVertTrig && tempC >= facadeSolarMinTempC - fh) {
      hotClosedWeight += f.weight;
      recommendedMask |= 1 << f.bitIndex;
      facadeDecisions.push({
        bitIndex: f.bitIndex,
        name: f.nameEs,
        count: f.count,
        isClosed: false,
        close: true,
        kind: 'hot',
        reason: 'Sol directo',
        weight: f.weight,
        totalWm2: f.totalWm2,
      });
      continue;
    }

    if (tempC < settings.comfortTargetC && f.totalWm2 >= Math.max(120.0, iEq * 1.5)) {
      solarGainOpenWeight += f.weight;
      facadeDecisions.push({
        bitIndex: f.bitIndex,
        name: f.nameEs,
        count: f.count,
        isClosed: false,
        close: false,
        kind: 'none',
        reason: 'Aprovechar sol',
        weight: f.weight,
        totalWm2: f.totalWm2,
      });
      continue;
    }

    if (settings.blindsDayColdC > DAY_COLD_OFF && tempC <= dayColdC + fh) {
      anyColdCheckActive = true;
      if (f.totalWm2 < iEq * coldSolarFactor) {
        coldClosedWeight += f.weight;
        recommendedMask |= 1 << f.bitIndex;
        facadeDecisions.push({
          bitIndex: f.bitIndex,
          name: f.nameEs,
          count: f.count,
          isClosed: false,
          close: true,
          kind: 'cold',
          reason: 'Frío extremo',
          weight: f.weight,
          totalWm2: f.totalWm2,
        });
      } else {
        facadeDecisions.push({
          bitIndex: f.bitIndex,
          name: f.nameEs,
          count: f.count,
          isClosed: false,
          close: false,
          kind: 'none',
          reason: 'Ganancia solar',
          weight: f.weight,
          totalWm2: f.totalWm2,
        });
      }
      continue;
    }

    facadeDecisions.push({
      bitIndex: f.bitIndex,
      name: f.nameEs,
      count: f.count,
      isClosed: false,
      close: false,
      kind: 'none',
      reason: warmDay && tempC < hotC - 2.0 ? 'Refrescar' : 'Luz natural',
      weight: f.weight,
      totalWm2: f.totalWm2,
    });
  }

  const publicFacades: BlindFacadeAdvice[] = facadeDecisions.map(
    ({ bitIndex, name, count, isClosed, close, kind, reason }) => ({
      bitIndex,
      name,
      count,
      isClosed,
      close,
      kind,
      reason,
    }),
  );

  const hotFacades = facadeDecisions
    .filter((f) => f.close && f.kind === 'hot')
    .sort((a, b) => b.count - a.count || b.totalWm2 - a.totalWm2);

  if (hotFacades.length > 0) {
    const label =
      hotFacades.length === facadeDecisions.length && weighted
        ? 'Sol en todas'
        : `Sol en ${formatFacadeListShort(hotFacades, weighted)}`;
    return {
      close: true,
      recommendedMask,
      reason: label,
      kind: 'hot',
      hotClosedWeight,
      coldClosedWeight,
      facades: publicFacades,
    };
  }

  const coldFacades = facadeDecisions
    .filter((f) => f.close && f.kind === 'cold')
    .sort((a, b) => b.count - a.count);

  if (coldFacades.length > 0) {
    if (coldFacades.length === facadeDecisions.length) {
      return {
        close: true,
        recommendedMask,
        reason: 'Frío extremo',
        kind: 'cold',
        hotClosedWeight: 0,
        coldClosedWeight,
        facades: publicFacades,
      };
    }
    if (coldClosedWeight >= 0.5) {
      return {
        close: true,
        recommendedMask,
        reason: `Frío ${formatFacadeListShort(coldFacades, weighted)}`,
        kind: 'cold',
        hotClosedWeight: 0,
        coldClosedWeight,
        facades: publicFacades,
      };
    }
  }

  if (solarGainOpenWeight > 0) {
    return {
      close: false,
      recommendedMask,
      reason: 'Aprovechar sol',
      kind: 'none',
      hotClosedWeight: 0,
      coldClosedWeight,
      facades: publicFacades,
    };
  }

  if (anyColdCheckActive) {
    return {
      close: false,
      recommendedMask,
      reason: 'Ganancia solar',
      kind: 'none',
      hotClosedWeight: 0,
      coldClosedWeight,
      facades: publicFacades,
    };
  }

  return {
    close: false,
    recommendedMask,
    reason: warmDay && tempC < hotC - 2.0 ? 'Luz y refrescar' : 'Luz natural',
    kind: 'none',
    hotClosedWeight: 0,
    coldClosedWeight: 0,
    facades: publicFacades,
  };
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

export function computeThermalContext(
  dayKey: number,
  forecast: WeatherForecast,
  fallbackMaxC: number,
): ThermalContext {
  const todayMaxC = dayMaxForKey(dayKey, forecast, fallbackMaxC);
  const pastDays = forecast.days
    .filter((d) => d.valid && d.dayKey < dayKey)
    .sort((a, b) => b.dayKey - a.dayKey);

  const prevDayMaxC = pastDays.length > 0 ? pastDays[0]!.maxTempC : undefined;
  const pastMeans = pastDays.map((d) => (d.maxTempC + d.minTempC) * 0.5);
  const runningMeanC = runningMeanOutdoorTemp(pastMeans);
  const effectiveWarmthC = computeEffectiveWarmthC(todayMaxC, prevDayMaxC, runningMeanC);

  return {
    todayMaxC,
    ...(prevDayMaxC !== undefined ? { prevDayMaxC } : {}),
    ...(runningMeanC !== undefined ? { runningMeanC } : {}),
    effectiveWarmthC,
  };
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
    if (idx >= 0) {
      const slot = forecast.slots[idx]!;
      cur.radiationWm2 = slot.radiationWm2;
      cur.dniWm2 = slot.dniWm2;
      cur.dhiWm2 = slot.dhiWm2;
    }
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
      dniWm2: -1,
      dhiWm2: -1,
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
    dniWm2: s.dniWm2,
    dhiWm2: s.dhiWm2,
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
    humidityWarning: false,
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
  thermal: ThermalContext,
  settings: ClimateSettings,
): VentSlotWindow {
  const best = emptyVentWindow();
  if (forecast.slots.length < slotCount) return best;

  const { lightRainMm, hardRainMm, windPenKmh } = weatherThresholds(settings.weatherSensitivity);
  const hotDay = thermal.effectiveWarmthC >= settings.comfortTargetC + 5.0;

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
      if (s.precipMm > maxPrecip) maxPrecip = s.precipMm;
      if (s.windKmh > maxWind) maxWind = s.windKmh;
      if (s.europeanAqi > maxAqi) maxAqi = s.europeanAqi;
      if (s.pollenMax > maxPollen) maxPollen = s.pollenMax;
      if (isStormOrHeavyRainCode(s.weatherCode)) storm = true;
      if (isRainOrSnowCode(s.weatherCode)) anyRainCode = true;
    }

    const meanTemp = sumTemp / slotCount;
    const meanHum = sumHum / slotCount;

    // Asymmetric thermal cost on hot days: penalize warm air more than cool pre-cooling air
    let score: number;
    if (hotDay) {
      if (meanTemp >= targetTempC) {
        score = 1.25 * (meanTemp - targetTempC);
      } else if (meanTemp >= 14.5) {
        score = 0.75 * (targetTempC - meanTemp);
      } else {
        score = targetTempC - meanTemp;
      }
      // Slight morning preference to pre-cool thermal mass before daytime solar load
      if (startMin < 12 * 60) score -= 0.4;
    } else {
      score = Math.abs(meanTemp - targetTempC);
    }

    // Rain penalty evaluated per 15-min peak intensity (consistent with evaluateWindowAdvice)
    let rainWarn = false;
    if (storm || maxPrecip >= hardRainMm) {
      score += 18.0;
      rainWarn = true;
    } else if (maxPrecip >= lightRainMm || (anyRainCode && settings.weatherSensitivity !== 0)) {
      score += 5.0;
      rainWarn = true;
    }

    if (maxWind > windPenKmh) score += 0.25 * (maxWind - windPenKmh);

    // Psychrometric penalty (dew point / latent heat load)
    const psych = computePsychrometrics(meanTemp, meanHum);
    let humidityWarn = false;
    if (psych.dewPointC > 17.5) {
      score += 1.2 * (psych.dewPointC - 17.5);
      if (psych.dewPointC >= 20.0) {
        score += 4.0;
        humidityWarn = true;
      }
    } else if (meanTemp >= 14.0 && meanTemp <= 22.0 && meanHum >= 88.0 && psych.dewPointC >= 14.0) {
      score += 1.5;
    }

    // Health-prioritized AQI & pollen penalties
    let airWarn = false;
    if (settings.airQualityEnabled && maxAqi >= 60) {
      score += maxAqi >= 80 ? 25.0 : 10.0;
      airWarn = true;
    }

    let pollenWarn = false;
    if (settings.pollenAlertEnabled && maxPollen >= 50) {
      score += maxPollen >= 100 ? 14.0 : 6.0;
      pollenWarn = true;
    }

    // Window-blinds coordination: avoid ventilating when blinds must stay shut against solar heat
    const midSlot = forecast.slots[i + Math.floor(slotCount / 2)]!;
    const midBlinds = evaluateBlinds(
      {
        timestamp: midSlot.timestamp,
        tempC: midSlot.tempC,
        radiationWm2: midSlot.radiationWm2,
        dniWm2: midSlot.dniWm2,
        dhiWm2: midSlot.dhiWm2,
        isDay: isDaylightAt(midSlot.timestamp, forecast, settings.tzIana),
        dayMaxC: thermal.todayMaxC,
        prevDayMaxC: thermal.prevDayMaxC,
        runningMeanC: thermal.runningMeanC,
        prevClosed: false,
      },
      settings,
    );
    if (midBlinds.hotClosedWeight > 0) {
      score += 4.0 * midBlinds.hotClosedWeight;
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
      best.humidityWarning = humidityWarn;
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
    const psych = computePsychrometrics(s.tempC, s.humidityPct);
    if (
      s.tempC >= lo &&
      s.tempC <= hi &&
      psych.dewPointC <= 18.5 &&
      s.precipMm <= 0.1 &&
      s.windKmh <= 28.0
    ) {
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
  if (w.humidityWarning) return 'Bochorno';
  return undefined;
}

function evaluateWindowAdvice(
  cur: CurrentWeather,
  thermal: ThermalContext,
  state: HomeState,
  settings: ClimateSettings,
  now: number,
  advice: ClimateAdvice,
): void {
  const { hardRainMm, windUrgKmh } = weatherThresholds(settings.weatherSensitivity);
  const comfortLo = settings.comfortTargetC - 2.5;
  const comfortHi = settings.comfortTargetC + 2.5;

  const psych = computePsychrometrics(cur.tempC, cur.humidityPct);
  const humidForCooling = psych.dewPointC > 18.0 || psych.enthalpyKjKg > 55.0;
  const humidUncomfortable = psych.dewPointC > 18.5;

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
    !humidUncomfortable &&
    !rainingHard &&
    !windyUrgent &&
    !badAirNow &&
    !highPollenNow;

  const minOfDay = localMinutesOfDay(now, settings.tzIana);
  const isEvening = minOfDay >= 19 * 60;
  const isEarlyMorning = minOfDay < 9 * 60;

  // Multi-day thermal memory for night free-cooling across midnight
  let houseHotForFreeCooling = false;
  if (isEvening) {
    houseHotForFreeCooling =
      thermal.todayMaxC >= 28.0 ||
      (thermal.runningMeanC !== undefined &&
        thermal.runningMeanC >= 23.0 &&
        thermal.todayMaxC >= 26.5);
  } else if (isEarlyMorning) {
    if (thermal.prevDayMaxC !== undefined) {
      houseHotForFreeCooling =
        thermal.prevDayMaxC >= 28.0 ||
        (thermal.runningMeanC !== undefined &&
          thermal.runningMeanC >= 23.0 &&
          thermal.prevDayMaxC >= 26.5);
    } else {
      houseHotForFreeCooling = thermal.todayMaxC >= 28.0;
    }
  }

  const freeCoolingNow =
    settings.freeCoolingEnabled &&
    houseHotForFreeCooling &&
    (!cur.isDay || minOfDay >= 21 * 60) &&
    cur.tempC <= settings.freeCoolingMaxC &&
    cur.tempC >= 16.0 &&
    !humidForCooling &&
    !rainingHard &&
    !windyUrgent &&
    !badAirNow &&
    !highPollenNow;

  const coldShockLimit = Math.min(WINTER_VENT_TARGET_MIN, advice.effectiveVentTargetMin);
  const heatShockLimit = Math.min(HEAT_VENT_TARGET_MIN, advice.effectiveVentTargetMin);

  if (state.windowsOpen) {
    if (rainingHard) {
      advice.windowAction = 'CloseNow';
      advice.windowHeadline = '¡CIERRA!';
      advice.windowDetail = `Llueve · ${advice.openSessionMin} min · ${cur.tempC.toFixed(1)} °C`;
      return;
    }
    if (windyUrgent) {
      advice.windowAction = 'CloseNow';
      advice.windowHeadline = '¡CIERRA!';
      advice.windowDetail = `Viento ${cur.windKmh.toFixed(0)} km/h · ${advice.openSessionMin} min`;
      return;
    }
    if (badAirNow && (advice.remainingVentMin <= 0 || advice.openSessionMin >= 8)) {
      advice.windowAction = 'CloseNow';
      advice.windowHeadline = '¡CIERRA!';
      advice.windowDetail = `Aire malo (AQI ${cur.europeanAqi}) · ${advice.openSessionMin}m`;
      return;
    }
    if (freeCoolingNow) {
      advice.windowAction = 'OpenComfortable';
      advice.windowHeadline = 'Refresco';
      advice.windowDetail = `Deja abiertas · ${cur.tempC.toFixed(1)} °C`;
      return;
    }
    if (advice.remainingVentMin <= 0) {
      if (comfortableNow) {
        advice.windowAction = 'OpenComfortable';
        advice.windowHeadline = `${advice.ventilatedTodayMin}m OK`;
        advice.windowDetail = 'Confort · Puedes dejarlas';
      } else {
        advice.windowAction = 'CloseNow';
        advice.windowHeadline = '¡CIERRA!';
        if (cur.tempC < comfortLo) {
          advice.windowDetail = `Listo (${advice.ventilatedTodayMin}m) · Hace frío`;
        } else if (cur.tempC > comfortHi) {
          advice.windowDetail = `Listo (${advice.ventilatedTodayMin}m) · Hace calor`;
        } else if (humidUncomfortable) {
          advice.windowDetail = `Listo (${advice.ventilatedTodayMin}m) · Humedad alta`;
        } else {
          advice.windowDetail = `Listo (${advice.ventilatedTodayMin}m) · Calidad aire`;
        }
      }
      return;
    }
    if (cur.tempC <= 4.0 && advice.openSessionMin >= coldShockLimit) {
      advice.windowAction = 'CloseNow';
      advice.windowHeadline = '¡CIERRA!';
      advice.windowDetail = `Frío · ${advice.openSessionMin} min · ${cur.tempC.toFixed(1)} °C`;
      return;
    }
    if (cur.tempC >= settings.blindsDayHotC && advice.openSessionMin >= heatShockLimit) {
      advice.windowAction = 'CloseNow';
      advice.windowHeadline = '¡CIERRA!';
      advice.windowDetail = `Calor · ${advice.openSessionMin} min · ${cur.tempC.toFixed(1)} °C`;
      return;
    }
    advice.windowAction = 'KeepOpen';
    advice.windowHeadline = `${advice.ventilatedTodayMin}/${advice.effectiveVentTargetMin} min`;
    advice.windowDetail = `Cierra en ${advice.remainingVentMin} min`;
    return;
  }

  // Windows are CLOSED.
  const sleepingNow = isNightSleepNow(now, state, settings);
  if (freeCoolingNow && !sleepingNow) {
    advice.windowAction = 'FreeCoolOpen';
    advice.windowHeadline = '¡ABRE!';
    advice.windowDetail = `Refresco noche · ${cur.tempC.toFixed(1)} °C`;
    return;
  }

  if (advice.remainingVentMin <= 0) {
    advice.windowAction = 'DoneToday';
    advice.windowHeadline = `Listo ${advice.ventilatedTodayMin}m`;
    if (advice.bestTomorrow.valid) {
      const s = formatHm(advice.bestTomorrow.start, settings.tzIana);
      const e = formatHm(advice.bestTomorrow.end, settings.tzIana);
      advice.windowDetail = `Mañana ${s}-${e} (${advice.bestTomorrow.meanTempC.toFixed(0)}°)`;
    } else {
      advice.windowDetail = 'Objetivo diario cumplido';
    }
    return;
  }

  // Prevent open/close ping-pong when severe weather or shock limit already met
  const severeNow = rainingHard || windyUrgent;
  const coldShockDone = cur.tempC <= 4.0 && advice.ventilatedTodayMin >= coldShockLimit;
  const heatShockDone =
    cur.tempC >= settings.blindsDayHotC && advice.ventilatedTodayMin >= heatShockLimit;

  const insideTodayBest =
    advice.bestToday.valid && now >= advice.bestToday.start - 5 * 60 && now < advice.bestToday.end;
  const insideRemaining =
    advice.bestRemainingToday.valid &&
    now >= advice.bestRemainingToday.start - 5 * 60 &&
    now < advice.bestRemainingToday.end;

  if ((insideTodayBest || insideRemaining) && !severeNow && !coldShockDone && !heatShockDone) {
    const chosen = insideRemaining ? advice.bestRemainingToday : advice.bestToday;
    advice.windowAction = 'OpenNow';
    advice.windowHeadline = '¡ABRE!';
    const warn = shortWarningTag(chosen);
    advice.windowDetail = warn
      ? `Ventila ${advice.remainingVentMin}m · ${chosen.meanTempC.toFixed(1)}° (${warn})`
      : `Ventila ${advice.remainingVentMin} min · ${chosen.meanTempC.toFixed(1)} °C`;
    return;
  }

  const hasLaterRemaining =
    advice.bestRemainingToday.valid && advice.bestRemainingToday.start > now + 5 * 60;

  if (severeNow && !hasLaterRemaining) {
    advice.windowAction = 'WaitToday';
    advice.windowHeadline = 'Espera';
    advice.windowDetail = rainingHard
      ? `Llueve · ${cur.tempC.toFixed(1)} °C`
      : `Viento ${cur.windKmh.toFixed(0)} km/h`;
    return;
  }

  if ((coldShockDone || heatShockDone) && !hasLaterRemaining) {
    advice.windowAction = 'DoneToday';
    advice.windowHeadline = `Listo ${advice.ventilatedTodayMin}m`;
    advice.windowDetail = heatShockDone
      ? `Calor extremo (${cur.tempC.toFixed(0)}°) · Suficiente`
      : `Frío extremo (${cur.tempC.toFixed(0)}°) · Suficiente`;
    return;
  }

  if (advice.bestRemainingToday.valid) {
    advice.windowAction = 'WaitToday';
    const s = formatHm(advice.bestRemainingToday.start, settings.tzIana);
    const e = formatHm(advice.bestRemainingToday.end, settings.tzIana);
    advice.windowHeadline = `${s}-${e}`;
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
    advice.windowHeadline = `Mañ. ${s}`;
    advice.windowDetail = `${s}-${e} · Previsto ${advice.bestTomorrow.meanTempC.toFixed(1)} °C`;
  } else {
    advice.windowHeadline = 'En espera';
    advice.windowDetail = 'Siguiente día pendiente';
  }
}

function findNextBlindsTransition(
  forecast: WeatherForecast,
  settings: ClimateSettings,
  now: number,
  currentClosed: boolean,
  currentMask: number,
  advice: ClimateAdvice,
): void {
  let simClosed = currentClosed;
  let simMask = currentMask;
  const horizon = now + 24 * 3600;
  for (const s of forecast.slots) {
    if (s.timestamp <= now) continue;
    if (s.timestamp > horizon) break;
    const slotKey = localDayKey(s.timestamp, settings.tzIana);
    const thermal = computeThermalContext(slotKey, forecast, s.tempC);
    const d = evaluateBlinds(
      {
        timestamp: s.timestamp,
        tempC: s.tempC,
        radiationWm2: s.radiationWm2,
        dniWm2: s.dniWm2,
        dhiWm2: s.dhiWm2,
        isDay: isDaylightAt(s.timestamp, forecast, settings.tzIana),
        dayMaxC: thermal.todayMaxC,
        prevDayMaxC: thermal.prevDayMaxC,
        runningMeanC: thermal.runningMeanC,
        prevClosed: simClosed,
        prevClosedMask: simMask,
      },
      settings,
    );
    if (d.recommendedMask !== currentMask || d.close !== currentClosed) {
      advice.hasNextBlindsChange = true;
      advice.nextBlindsChangeAt = s.timestamp;
      advice.nextBlindsClosed = d.close;
      const hm = formatHm(s.timestamp, settings.tzIana);
      const newlyClosed = d.recommendedMask & ~currentMask;
      const newlyOpened = currentMask & ~d.recommendedMask;
      if (newlyClosed !== 0 && newlyOpened === 0) {
        advice.blindsNextChange = `Cerrar a las ${hm}`;
      } else if (newlyOpened !== 0 && newlyClosed === 0) {
        advice.blindsNextChange = `Abrir a las ${hm}`;
      } else {
        advice.blindsNextChange = `Ajustar a las ${hm}`;
      }
      return;
    }
    simClosed = d.close;
    simMask = d.recommendedMask;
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
    recommendedBlindsMask: 0,
    blindsAction: 'NoData',
    blindsReason: 'Sin datos',
    blindsKind: 'none',
    blindsFacades: [],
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
  const todayThermal = computeThermalContext(todayKey, forecast, cur.tempC);
  const tomorrowThermal = computeThermalContext(tomorrowKey, forecast, todayThermal.todayMaxC);

  advice.targetTempC = dynamicTargetTemp(todayThermal.todayMaxC, settings);

  // First pass: base target (cold adjustment) to inspect best available slot today
  const baseTargetMin = dynamicVentTargetMin(todayThermal.todayMaxC, settings);
  const baseSlots = Math.max(1, Math.min(4, Math.ceil(baseTargetMin / 15)));

  const initialBestToday = findBestWindow(
    forecast,
    todayKey,
    0,
    baseSlots,
    advice.targetTempC,
    todayStartMin,
    todayEndMin,
    todayThermal,
    settings,
  );

  // Second pass: adjust duration downward in heatwaves if even the best slot today is hot
  advice.effectiveVentTargetMin = dynamicVentTargetMin(
    todayThermal.todayMaxC,
    settings,
    initialBestToday.valid ? initialBestToday.meanTempC : undefined,
  );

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

  advice.bestToday =
    fullSlots === baseSlots
      ? initialBestToday
      : findBestWindow(
          forecast,
          todayKey,
          0,
          fullSlots,
          advice.targetTempC,
          todayStartMin,
          todayEndMin,
          todayThermal,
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
    todayThermal,
    settings,
  );

  const { startMin: tomStartMin, endMin: tomEndMin } = scheduleForTimestamp(
    tomorrowRef,
    state,
    settings,
  );
  const tomorrowTargetC = dynamicTargetTemp(tomorrowThermal.todayMaxC, settings);
  const tomBaseTargetMin = dynamicVentTargetMin(tomorrowThermal.todayMaxC, settings);
  const tomBaseSlots = Math.max(1, Math.min(4, Math.ceil(tomBaseTargetMin / 15)));
  const tomInitialBest = findBestWindow(
    forecast,
    tomorrowKey,
    0,
    tomBaseSlots,
    tomorrowTargetC,
    tomStartMin,
    tomEndMin,
    tomorrowThermal,
    settings,
  );
  const tomEffectiveMin = dynamicVentTargetMin(
    tomorrowThermal.todayMaxC,
    settings,
    tomInitialBest.valid ? tomInitialBest.meanTempC : undefined,
  );
  const tomFinalSlots = Math.max(1, Math.min(4, Math.ceil(tomEffectiveMin / 15)));
  advice.bestTomorrow =
    tomFinalSlots === tomBaseSlots
      ? tomInitialBest
      : findBestWindow(
          forecast,
          tomorrowKey,
          0,
          tomFinalSlots,
          tomorrowTargetC,
          tomStartMin,
          tomEndMin,
          tomorrowThermal,
          settings,
        );

  advice.comfortableMarginToday = hasComfortableMargin(
    forecast,
    todayKey,
    todayStartMin,
    todayEndMin,
    settings,
  );

  evaluateWindowAdvice(cur, todayThermal, state, settings, now, advice);

  const lastMask = resolveLastBlindsClosedMask(state, settings.facadeMask);
  const blindsNow = evaluateBlinds(
    {
      timestamp: now,
      tempC: cur.tempC,
      radiationWm2: cur.radiationWm2,
      dniWm2: cur.dniWm2,
      dhiWm2: cur.dhiWm2,
      isDay: cur.isDay,
      dayMaxC: todayThermal.todayMaxC,
      prevDayMaxC: todayThermal.prevDayMaxC,
      runningMeanC: todayThermal.runningMeanC,
      prevClosed: state.lastBlindsClosed,
      prevClosedMask: lastMask,
    },
    settings,
  );
  const actualMask = resolveBlindsClosedMask(state, settings.facadeMask);
  const recMask =
    settings.facadeMask !== 0
      ? blindsNow.recommendedMask & settings.facadeMask
      : blindsNow.close
        ? 1
        : 0;

  advice.recommendedBlindsClosed = blindsNow.close;
  advice.recommendedBlindsMask = recMask;
  advice.blindsReason = blindsNow.reason;
  advice.blindsKind = blindsNow.kind;
  advice.blindsFacades = blindsNow.facades.map((f) => ({
    ...f,
    isClosed: (actualMask & (1 << f.bitIndex)) !== 0,
  }));

  if (settings.facadeMask === 0) {
    if (blindsNow.close && !state.blindsClosed) {
      advice.blindsAction = 'CloseNow';
    } else if (!blindsNow.close && state.blindsClosed) {
      advice.blindsAction = 'OpenNow';
    } else if (blindsNow.close) {
      advice.blindsAction = 'SyncedClosed';
    } else {
      advice.blindsAction = 'SyncedOpen';
    }
  } else if (actualMask === recMask) {
    advice.blindsAction = recMask !== 0 ? 'SyncedClosed' : 'SyncedOpen';
  } else {
    const needClose = (recMask & ~actualMask) !== 0;
    advice.blindsAction = needClose ? 'CloseNow' : 'OpenNow';
  }

  findNextBlindsTransition(forecast, settings, now, blindsNow.close, recMask, advice);
  return advice;
}
