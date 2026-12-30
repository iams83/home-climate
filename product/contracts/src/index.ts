import { z } from 'zod';

export const DAY_COLD_OFF = -6;
export const MAX_FACADES = 3;
export const DEFAULT_MAX_PROFILES = 10;

export const FACADE_BITS = {
  N: 1 << 0,
  NE: 1 << 1,
  E: 1 << 2,
  SE: 1 << 3,
  S: 1 << 4,
  SW: 1 << 5,
  W: 1 << 6,
  NW: 1 << 7,
} as const;

export const FACADE_NAMES_ES = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'] as const;

export const TZ_POSIX_MAP: Record<string, string> = {
  UTC: 'UTC0',
  'Etc/UTC': 'UTC0',
  'Europe/Madrid': 'CET-1CEST,M3.5.0/2,M10.5.0/3',
  'Atlantic/Canary': 'WET0WEST,M3.5.0/1,M10.5.0/2',
  'Europe/London': 'GMT0BST,M3.5.0/1,M10.5.0/2',
  'Europe/Lisbon': 'WET0WEST,M3.5.0/1,M10.5.0/2',
  'Europe/Paris': 'CET-1CEST,M3.5.0/2,M10.5.0/3',
  'Europe/Berlin': 'CET-1CEST,M3.5.0/2,M10.5.0/3',
  'Europe/Rome': 'CET-1CEST,M3.5.0/2,M10.5.0/3',
  'America/New_York': 'EST5EDT,M3.2.0,M11.1.0',
  'America/Chicago': 'CST6CDT,M3.2.0,M11.1.0',
  'America/Denver': 'MST7MDT,M3.2.0,M11.1.0',
  'America/Los_Angeles': 'PST8PDT,M3.2.0,M11.1.0',
  'America/Mexico_City': 'CST6',
  'America/Bogota': 'COT5',
  'America/Argentina/Buenos_Aires': 'ART3',
  'America/Santiago': 'CLT4CLST,M9.1.6/24,M4.1.6/24',
};

export const COMMON_TIMEZONES = [
  'UTC',
  'Europe/Madrid',
  'Atlantic/Canary',
  'Europe/London',
  'Europe/Lisbon',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Rome',
  'America/New_York',
  'America/Mexico_City',
  'America/Bogota',
  'America/Argentina/Buenos_Aires',
  'America/Santiago',
] as const;

export type CityPreset = {
  name: string;
  latitude: number;
  longitude: number;
  tzIana: string;
  tzPosix: string;
};

export const CITY_PRESETS: readonly CityPreset[] = [
  { name: 'Coslada', latitude: 40.4238, longitude: -3.5613, tzIana: 'Europe/Madrid', tzPosix: TZ_POSIX_MAP['Europe/Madrid']! },
  { name: 'Madrid', latitude: 40.4168, longitude: -3.7038, tzIana: 'Europe/Madrid', tzPosix: TZ_POSIX_MAP['Europe/Madrid']! },
  { name: 'Barcelona', latitude: 41.3874, longitude: 2.1686, tzIana: 'Europe/Madrid', tzPosix: TZ_POSIX_MAP['Europe/Madrid']! },
  { name: 'Valencia', latitude: 39.4699, longitude: -0.3763, tzIana: 'Europe/Madrid', tzPosix: TZ_POSIX_MAP['Europe/Madrid']! },
  { name: 'Sevilla', latitude: 37.3891, longitude: -5.9845, tzIana: 'Europe/Madrid', tzPosix: TZ_POSIX_MAP['Europe/Madrid']! },
  { name: 'Zaragoza', latitude: 41.6488, longitude: -0.8891, tzIana: 'Europe/Madrid', tzPosix: TZ_POSIX_MAP['Europe/Madrid']! },
  { name: 'Málaga', latitude: 36.7213, longitude: -4.4214, tzIana: 'Europe/Madrid', tzPosix: TZ_POSIX_MAP['Europe/Madrid']! },
  { name: 'Bilbao', latitude: 43.263, longitude: -2.935, tzIana: 'Europe/Madrid', tzPosix: TZ_POSIX_MAP['Europe/Madrid']! },
  { name: 'A Coruña', latitude: 43.3623, longitude: -8.4115, tzIana: 'Europe/Madrid', tzPosix: TZ_POSIX_MAP['Europe/Madrid']! },
  { name: 'Granada', latitude: 37.1773, longitude: -3.5986, tzIana: 'Europe/Madrid', tzPosix: TZ_POSIX_MAP['Europe/Madrid']! },
  { name: 'Palma', latitude: 39.5696, longitude: 2.6502, tzIana: 'Europe/Madrid', tzPosix: TZ_POSIX_MAP['Europe/Madrid']! },
  { name: 'Las Palmas', latitude: 28.1235, longitude: -15.4363, tzIana: 'Atlantic/Canary', tzPosix: TZ_POSIX_MAP['Atlantic/Canary']! },
];

export const profileIdSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_-]{0,47}$/, 'PROFILE_ID_INVALID');

export function normalizeProfileId(raw: string): string | undefined {
  const parsed = profileIdSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function countFacades(mask: number): number {
  let count = 0;
  for (let i = 0; i < 8; i++) {
    if ((mask & (1 << i)) !== 0) count++;
  }
  return count;
}

export function normalizeFacadeCounts(mask: number, counts?: readonly number[]): number[] {
  const out = [0, 0, 0, 0, 0, 0, 0, 0];
  if (Array.isArray(counts) && counts.length === 8) {
    for (let i = 0; i < 8; i++) {
      const v = counts[i];
      out[i] = typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(20, Math.trunc(v))) : 0;
    }
    // Enforce MAX_FACADES by keeping the orientations with most windows
    const active = out
      .map((count, idx) => ({ idx, count }))
      .filter((x) => x.count > 0);
    if (active.length > MAX_FACADES) {
      active.sort((a, b) => b.count - a.count || a.idx - b.idx);
      const keep = new Set(active.slice(0, MAX_FACADES).map((x) => x.idx));
      for (let i = 0; i < 8; i++) {
        if (!keep.has(i)) out[i] = 0;
      }
    }
    return out;
  }

  let kept = 0;
  for (let i = 0; i < 8 && kept < MAX_FACADES; i++) {
    if ((mask & (1 << i)) !== 0) {
      out[i] = 1;
      kept++;
    }
  }
  return out;
}

export function facadeMaskFromCounts(counts: readonly number[]): number {
  let mask = 0;
  for (let i = 0; i < 8; i++) {
    if ((counts[i] ?? 0) > 0) mask |= 1 << i;
  }
  return mask;
}

export function hasWeightedFacadeCounts(counts?: readonly number[]): boolean {
  if (!Array.isArray(counts) || counts.length !== 8) return false;
  return counts.some((c) => c > 1);
}

export function normalizeFacadeShading(shading?: readonly number[]): number[] {
  const out = [1, 1, 1, 1, 1, 1, 1, 1];
  if (!Array.isArray(shading) || shading.length !== 8) return out;
  for (let i = 0; i < 8; i++) {
    const v = shading[i];
    out[i] = v === 0 || v === 2 ? v : 1;
  }
  return out;
}

export const hvacModeSchema = z.enum(['free', 'ac']);
export type HvacMode = z.infer<typeof hvacModeSchema>;

export function formatFacadeMaskEs(mask: number, counts?: readonly number[]): string {
  const weighted = hasWeightedFacadeCounts(counts);
  const parts: string[] = [];
  for (let i = 0; i < 8; i++) {
    if ((mask & (1 << i)) !== 0) {
      const n = counts?.[i] ?? 1;
      parts.push(weighted ? `${n}${FACADE_NAMES_ES[i]!}` : FACADE_NAMES_ES[i]!);
    }
  }
  return parts.length ? parts.join('/') : 'Sin sol';
}

export function resolveTzPosix(tzIana: string, fallback = 'UTC0'): string {
  return TZ_POSIX_MAP[tzIana] ?? fallback;
}

export const climateSettingsSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    cityName: z.string().trim().min(1).max(31).default('Coslada'),
    latitude: z.number().finite().min(-90).max(90).default(40.4238),
    longitude: z.number().finite().min(-180).max(180).default(-3.5613),
    tzIana: z.string().trim().min(1).max(48).default('UTC'),
    tzPosix: z.string().trim().min(1).max(64).default('UTC0'),
    facadeMask: z.number().int().min(0).max(255).default(FACADE_BITS.NE | FACADE_BITS.NW),
    facadeCounts: z
      .array(z.number().int().min(0).max(20))
      .length(8)
      .optional(),
    facadeShading: z
      .array(z.number().int().min(0).max(2))
      .length(8)
      .optional(),
    daylightPriority: z.number().int().min(0).max(2).default(0),
    insulation: z.number().int().min(0).max(2).default(1),
    hvacMode: hvacModeSchema.default('free'),
    ventStartMin: z.number().int().min(0).max(1439).default(8 * 60 + 30),
    ventEndMin: z.number().int().min(0).max(1439).default(23 * 60),
    weekendVentStartMin: z.number().int().min(0).max(1439).default(9 * 60 + 30),
    weekendVentEndMin: z.number().int().min(0).max(1439).default(23 * 60),
    ventTargetMin: z.number().int().min(5).max(60).default(30),
    ventSplitEnabled: z.boolean().default(true),
    freeCoolingEnabled: z.boolean().default(true),
    freeCoolingMaxC: z.number().int().min(18).max(25).default(22),
    comfortTargetC: z.number().int().min(18).max(24).default(21),
    summerComfortTargetC: z.number().int().min(20).max(28).default(24),
    blindsNightColdC: z.number().int().min(0).max(18).default(15),
    blindsDayColdC: z.number().int().min(DAY_COLD_OFF).max(10).default(2),
    blindsDayHotC: z.number().int().min(24).max(36).default(29),
    weatherSensitivity: z.number().int().min(0).max(2).default(1),
    airQualityEnabled: z.boolean().default(true),
    pollenAlertEnabled: z.boolean().default(true),
    nightSleepEnabled: z.boolean().default(true),
    sleepStartMin: z.number().int().min(0).max(1439).default(23 * 60 + 30),
    sleepEndMin: z.number().int().min(0).max(1439).default(7 * 60 + 30),
    nightWakeSec: z.union([z.literal(30), z.literal(120), z.literal(300)]).default(30),
    updatedAt: z.number().int().nonnegative().default(0),
  })
  .strict();

export type ClimateSettings = z.infer<typeof climateSettingsSchema>;

export const climateSettingsInputSchema = z
  .object({
    cityName: z.string().trim().min(1).max(31).optional(),
    latitude: z.number().finite().min(-90).max(90).optional(),
    longitude: z.number().finite().min(-180).max(180).optional(),
    tzIana: z.string().trim().min(1).max(48).optional(),
    tzPosix: z.string().trim().min(1).max(64).optional(),
    facadeMask: z.number().int().min(0).max(255).optional(),
    facadeCounts: z.array(z.number().int().min(0).max(20)).length(8).optional(),
    facadeShading: z.array(z.number().int().min(0).max(2)).length(8).optional(),
    daylightPriority: z.number().int().min(0).max(2).optional(),
    insulation: z.number().int().min(0).max(2).optional(),
    hvacMode: hvacModeSchema.optional(),
    ventStartMin: z.number().int().min(0).max(1439).optional(),
    ventEndMin: z.number().int().min(0).max(1439).optional(),
    weekendVentStartMin: z.number().int().min(0).max(1439).optional(),
    weekendVentEndMin: z.number().int().min(0).max(1439).optional(),
    ventTargetMin: z.number().int().min(5).max(60).optional(),
    ventSplitEnabled: z.boolean().optional(),
    freeCoolingEnabled: z.boolean().optional(),
    freeCoolingMaxC: z.number().int().min(18).max(25).optional(),
    comfortTargetC: z.number().int().min(18).max(24).optional(),
    summerComfortTargetC: z.number().int().min(20).max(28).optional(),
    blindsNightColdC: z.number().int().min(0).max(18).optional(),
    blindsDayColdC: z.number().int().min(DAY_COLD_OFF).max(10).optional(),
    blindsDayHotC: z.number().int().min(24).max(36).optional(),
    weatherSensitivity: z.number().int().min(0).max(2).optional(),
    airQualityEnabled: z.boolean().optional(),
    pollenAlertEnabled: z.boolean().optional(),
    nightSleepEnabled: z.boolean().optional(),
    sleepStartMin: z.number().int().min(0).max(1439).optional(),
    sleepEndMin: z.number().int().min(0).max(1439).optional(),
    nightWakeSec: z.number().int().optional(),
  })
  .strict();

export type ClimateSettingsInput = z.infer<typeof climateSettingsInputSchema>;

export function defaultClimateSettings(): ClimateSettings {
  return clampClimateSettings({
    schemaVersion: 1,
    cityName: 'Coslada',
    latitude: 40.4238,
    longitude: -3.5613,
    tzIana: 'UTC',
    tzPosix: 'UTC0',
    facadeMask: FACADE_BITS.NE | FACADE_BITS.NW,
    facadeCounts: [0, 1, 0, 0, 0, 0, 0, 1],
    facadeShading: [1, 1, 1, 1, 1, 1, 1, 1],
    daylightPriority: 0,
    insulation: 1,
    hvacMode: 'free',
    ventStartMin: 8 * 60 + 30,
    ventEndMin: 23 * 60,
    weekendVentStartMin: 9 * 60 + 30,
    weekendVentEndMin: 23 * 60,
    ventTargetMin: 30,
    ventSplitEnabled: true,
    freeCoolingEnabled: true,
    freeCoolingMaxC: 22,
    comfortTargetC: 21,
    summerComfortTargetC: 24,
    blindsNightColdC: 15,
    blindsDayColdC: 2,
    blindsDayHotC: 29,
    weatherSensitivity: 1,
    airQualityEnabled: true,
    pollenAlertEnabled: true,
    nightSleepEnabled: true,
    sleepStartMin: 23 * 60 + 30,
    sleepEndMin: 7 * 60 + 30,
    nightWakeSec: 30,
    updatedAt: 0,
  });
}

export function clampClimateSettings(
  input: Partial<Omit<ClimateSettings, 'nightWakeSec'>> & { nightWakeSec?: number },
): ClimateSettings {
  const s: ClimateSettings = {
    schemaVersion: 1,
    cityName: (input.cityName ?? '').trim().slice(0, 31) || 'Coslada',
    latitude:
      typeof input.latitude === 'number' && Number.isFinite(input.latitude) && input.latitude >= -90 && input.latitude <= 90
        ? Math.round(input.latitude * 10000) / 10000
        : 40.4238,
    longitude:
      typeof input.longitude === 'number' && Number.isFinite(input.longitude) && input.longitude >= -180 && input.longitude <= 180
        ? Math.round(input.longitude * 10000) / 10000
        : -3.5613,
    tzIana: (input.tzIana ?? '').trim().slice(0, 48) || 'UTC',
    tzPosix: (input.tzPosix ?? '').trim().slice(0, 64) || resolveTzPosix((input.tzIana ?? '').trim() || 'UTC', 'UTC0'),
    facadeMask: (Number.isInteger(input.facadeMask) ? input.facadeMask! : FACADE_BITS.NE | FACADE_BITS.NW) & 0xff,
    facadeCounts: undefined,
    facadeShading: normalizeFacadeShading(input.facadeShading),
    daylightPriority: input.daylightPriority === 1 || input.daylightPriority === 2 ? input.daylightPriority : 0,
    insulation: input.insulation === 0 || input.insulation === 2 ? input.insulation : 1,
    hvacMode: input.hvacMode === 'ac' ? 'ac' : 'free',
    ventStartMin: Number.isInteger(input.ventStartMin) ? input.ventStartMin! : 8 * 60 + 30,
    ventEndMin: Number.isInteger(input.ventEndMin) ? input.ventEndMin! : 23 * 60,
    weekendVentStartMin: Number.isInteger(input.weekendVentStartMin) ? input.weekendVentStartMin! : 9 * 60 + 30,
    weekendVentEndMin: Number.isInteger(input.weekendVentEndMin) ? input.weekendVentEndMin! : 23 * 60,
    ventTargetMin: Number.isInteger(input.ventTargetMin) ? input.ventTargetMin! : 30,
    ventSplitEnabled: input.ventSplitEnabled ?? true,
    freeCoolingEnabled: input.freeCoolingEnabled ?? true,
    freeCoolingMaxC: Number.isInteger(input.freeCoolingMaxC) ? input.freeCoolingMaxC! : 22,
    comfortTargetC: Number.isInteger(input.comfortTargetC) ? input.comfortTargetC! : 21,
    summerComfortTargetC: Number.isInteger(input.summerComfortTargetC) ? input.summerComfortTargetC! : 24,
    blindsNightColdC: Number.isInteger(input.blindsNightColdC) ? input.blindsNightColdC! : 15,
    blindsDayColdC: Number.isInteger(input.blindsDayColdC) ? input.blindsDayColdC! : 2,
    blindsDayHotC: Number.isInteger(input.blindsDayHotC) ? input.blindsDayHotC! : 29,
    weatherSensitivity: input.weatherSensitivity === 0 || input.weatherSensitivity === 2 ? input.weatherSensitivity : 1,
    airQualityEnabled: input.airQualityEnabled ?? true,
    pollenAlertEnabled: input.pollenAlertEnabled ?? true,
    nightSleepEnabled: input.nightSleepEnabled ?? true,
    sleepStartMin: Number.isInteger(input.sleepStartMin) ? input.sleepStartMin! : 23 * 60 + 30,
    sleepEndMin: Number.isInteger(input.sleepEndMin) ? input.sleepEndMin! : 7 * 60 + 30,
    nightWakeSec: input.nightWakeSec === 120 || input.nightWakeSec === 300 ? input.nightWakeSec : 30,
    updatedAt: Number.isInteger(input.updatedAt) && input.updatedAt! >= 0 ? input.updatedAt! : 0,
  };

  if (Array.isArray(input.facadeCounts) && input.facadeCounts.length === 8) {
    s.facadeCounts = normalizeFacadeCounts(s.facadeMask, input.facadeCounts);
    s.facadeMask = facadeMaskFromCounts(s.facadeCounts);
  } else {
    if (countFacades(s.facadeMask) > MAX_FACADES) {
      let trimmed = 0;
      let kept = 0;
      for (let i = 0; i < 8 && kept < MAX_FACADES; i++) {
        if ((s.facadeMask & (1 << i)) !== 0) {
          trimmed |= 1 << i;
          kept++;
        }
      }
      s.facadeMask = trimmed;
    }
    s.facadeCounts = normalizeFacadeCounts(s.facadeMask);
  }

  s.ventStartMin = Math.max(5 * 60, Math.min(14 * 60, s.ventStartMin));
  s.ventEndMin = Math.max(s.ventStartMin + 60, Math.min(23 * 60 + 30, s.ventEndMin));

  s.weekendVentStartMin = Math.max(5 * 60, Math.min(14 * 60, s.weekendVentStartMin));
  s.weekendVentEndMin = Math.max(s.weekendVentStartMin + 60, Math.min(23 * 60 + 30, s.weekendVentEndMin));

  s.ventTargetMin = Math.max(5, Math.min(60, s.ventTargetMin));
  s.freeCoolingMaxC = Math.max(18, Math.min(25, s.freeCoolingMaxC));

  s.comfortTargetC = Math.max(18, Math.min(24, s.comfortTargetC));
  s.summerComfortTargetC = Math.max(20, Math.min(28, s.summerComfortTargetC));
  s.blindsNightColdC = Math.max(0, Math.min(18, s.blindsNightColdC));
  s.blindsDayColdC = Math.max(DAY_COLD_OFF, Math.min(10, s.blindsDayColdC));
  s.blindsDayHotC = Math.max(24, Math.min(36, s.blindsDayHotC));

  if (s.sleepStartMin < 0 || s.sleepStartMin >= 24 * 60) s.sleepStartMin = 23 * 60 + 30;
  if (s.sleepEndMin < 0 || s.sleepEndMin >= 24 * 60) s.sleepEndMin = 7 * 60 + 30;

  return s;
}

export const indoorSensorStateSchema = z
  .object({
    tempC: z.number().finite().min(-20).max(60),
    humidityPct: z.number().finite().min(0).max(100),
    co2Ppm: z.number().int().min(300).max(10000).optional(),
    updatedAt: z.number().int().nonnegative(),
    source: z.string().trim().max(32).optional(),
  })
  .strict();

export type IndoorSensorState = z.infer<typeof indoorSensorStateSchema>;

export const indoorReadingInputSchema = z
  .object({
    tempC: z.number().finite().min(-20).max(60),
    humidityPct: z.number().finite().min(0).max(100),
    co2Ppm: z.number().finite().min(300).max(10000).nullable().optional(),
    source: z.string().trim().max(32).optional(),
  })
  .strict();

export type IndoorReadingInput = z.infer<typeof indoorReadingInputSchema>;

export const homeStateSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    windowsOpen: z.boolean().default(false),
    windowsChangedAt: z.number().int().nonnegative().default(0),
    ventilatedTodaySec: z.number().int().nonnegative().default(0),
    ventilatedDayKey: z.number().int().nonnegative().default(0),
    ventSessionsToday: z.number().int().nonnegative().default(0),
    lastVentClosedAt: z.number().int().nonnegative().default(0),
    blindsClosed: z.boolean().default(false),
    blindsClosedMask: z.number().int().min(0).max(255).optional(),
    blindsChangedAt: z.number().int().nonnegative().default(0),
    earlyWakeDayKey: z.number().int().nonnegative().default(0),
    earlyWakeMin: z.number().int().min(-1).max(1439).default(-1),
    lastBlindsClosed: z.boolean().default(false),
    lastBlindsClosedMask: z.number().int().min(0).max(255).optional(),
    indoor: indoorSensorStateSchema.optional(),
    updatedAt: z.number().int().nonnegative().default(0),
  })
  .strict();

export type HomeState = z.infer<typeof homeStateSchema>;

export function defaultHomeState(): HomeState {
  return {
    schemaVersion: 1,
    windowsOpen: false,
    windowsChangedAt: 0,
    ventilatedTodaySec: 0,
    ventilatedDayKey: 0,
    ventSessionsToday: 0,
    lastVentClosedAt: 0,
    blindsClosed: false,
    blindsClosedMask: 0,
    blindsChangedAt: 0,
    earlyWakeDayKey: 0,
    earlyWakeMin: -1,
    lastBlindsClosed: false,
    lastBlindsClosedMask: 0,
    updatedAt: 0,
  };
}

export const profileActionSchema = z
  .object({
    action: z.enum([
      'toggle_windows',
      'toggle_blinds',
      'toggle_blinds_facade',
      'sync_blinds',
      'wake_early',
      'clear_early_wake',
      'reset_today_vent',
      'reset_defaults',
      'refresh_weather',
    ]),
    facadeBit: z.number().int().min(0).max(7).optional(),
  })
  .strict();

export type ProfileActionInput = z.infer<typeof profileActionSchema>;
export type ProfileAction = ProfileActionInput['action'];

export const windowActionSchema = z.enum([
  'NoData',
  'OpenNow',
  'FreeCoolOpen',
  'WaitToday',
  'WaitTomorrow',
  'DoneToday',
  'KeepOpen',
  'OpenComfortable',
  'CloseNow',
]);

export type WindowAction = z.infer<typeof windowActionSchema>;

export const blindsActionSchema = z.enum([
  'NoData',
  'SyncedOpen',
  'SyncedClosed',
  'OpenNow',
  'CloseNow',
]);

export type BlindsAction = z.infer<typeof blindsActionSchema>;

export const toneSchema = z.enum(['neutral', 'ok', 'info', 'cold', 'warn', 'alert']);
export type Tone = z.infer<typeof toneSchema>;

export const weatherIconSchema = z.enum([
  'clear_day',
  'clear_night',
  'partly_cloudy_day',
  'partly_cloudy_night',
  'cloudy',
  'fog',
  'rain',
  'snow',
  'storm',
]);
export type WeatherIcon = z.infer<typeof weatherIconSchema>;

export const chartPointSchema = z
  .object({
    ts: z.number().int(),
    hm: z.string(),
    tempC: z.number(),
    shade: z.enum(['past', 'none', 'cold', 'hot', 'vent']),
  })
  .strict();

export const blindFacadeAdviceSchema = z
  .object({
    bitIndex: z.number().int().min(0).max(7),
    name: z.string(),
    count: z.number().int().min(1).max(20),
    isClosed: z.boolean(),
    close: z.boolean(),
    kind: z.enum(['none', 'hot', 'cold']),
    reason: z.string(),
  })
  .strict();

export type BlindFacadeAdvice = z.infer<typeof blindFacadeAdviceSchema>;

export const forecastRowSchema = z
  .object({
    ts: z.number().int(),
    hm: z.string(),
    tempC: z.number(),
    weatherCode: z.number().int(),
    description: z.string(),
    metaText: z.string(),
    metaTone: z.enum(['muted', 'info', 'warn']),
    blindsClose: z.boolean(),
    blindsLabel: z.enum(['ABRIR', 'CERRAR']),
  })
  .strict();

export const renderViewSchema = z
  .object({
    schemaVersion: z.literal(1),
    generatedAt: z.number().int(),
    profile: z
      .object({
        id: profileIdSchema,
        exists: z.boolean(),
        configUpdatedAt: z.number().int(),
        stateUpdatedAt: z.number().int(),
      })
      .strict(),
    profileLimit: z
      .object({
        count: z.number().int().nonnegative(),
        max: z.number().int().positive(),
        canCreate: z.boolean(),
      })
      .strict(),
    header: z
      .object({
        cityName: z.string(),
        tzIana: z.string(),
        dateText: z.string(),
        clockText: z.string(),
        stale: z.boolean(),
        earlyWake: z
          .object({
            mode: z.enum(['hidden', 'trigger', 'active']),
            label: z.string(),
          })
          .strict(),
        nightSleep: z
          .object({
            enabled: z.boolean(),
            activeNow: z.boolean(),
            wakeSec: z.number().int(),
          })
          .strict(),
      })
      .strict(),
    current: z
      .object({
        available: z.boolean(),
        fetchedAt: z.number().int(),
        tempC: z.number(),
        apparentC: z.number(),
        humidityPct: z.number(),
        windKmh: z.number(),
        precipMm: z.number(),
        radiationWm2: z.number(),
        weatherCode: z.number().int(),
        description: z.string(),
        icon: weatherIconSchema,
        isDay: z.boolean(),
        facadesText: z.string(),
        todayMinC: z.number().nullable(),
        todayMaxC: z.number().nullable(),
        sunriseText: z.string(),
        sunsetText: z.string(),
        airQuality: z
          .object({
            valid: z.boolean(),
            aqi: z.number().int(),
            label: z.string(),
            pm25: z.number(),
            pollenMax: z.number(),
            warning: z.boolean(),
          })
          .strict(),
      })
      .strict(),
    indoor: z
      .object({
        available: z.boolean(),
        fresh: z.boolean(),
        tempC: z.number().nullable(),
        humidityPct: z.number().nullable(),
        dewPointC: z.number().nullable(),
        co2Ppm: z.number().int().nullable(),
        co2Label: z.string(),
        co2Warning: z.boolean(),
        updatedAt: z.number().int(),
        ageSec: z.number().int(),
        ageText: z.string(),
        source: z.string(),
      })
      .strict(),
    windows: z
      .object({
        isOpen: z.boolean(),
        statusLabel: z.enum(['ABIERTAS', 'CERRADAS']),
        action: windowActionSchema,
        tone: toneSchema,
        headline: z.string(),
        detail: z.string(),
        ventilatedTodayMin: z.number().int(),
        ventTargetMin: z.number().int(),
        openSessionMin: z.number().int(),
        remainingVentMin: z.number().int(),
        progressPct: z.number().int().min(0).max(100),
        buttonLabel: z.enum(['Abrir ventanas', 'Cerrar ventanas']),
      })
      .strict(),
    blinds: z
      .object({
        isClosed: z.boolean(),
        statusLabel: z.enum(['ABIERTAS', 'CERRADAS', 'PARCIAL']),
        recommendedClosed: z.boolean(),
        action: blindsActionSchema,
        tone: toneSchema,
        headline: z.string(),
        reason: z.string(),
        nextChangeText: z.string(),
        hasNextChange: z.boolean(),
        nextChangeAt: z.number().int(),
        nextClosed: z.boolean(),
        buttonLabel: z.enum([
          'Abrir persianas',
          'Cerrar persianas',
          'Aplicar sugerencia',
        ]),
        facades: z.array(blindFacadeAdviceSchema),
      })
      .strict(),
    chart: z
      .object({
        available: z.boolean(),
        minTempC: z.number(),
        maxTempC: z.number(),
        points: z.array(chartPointSchema),
      })
      .strict(),
    forecast: z
      .object({
        available: z.boolean(),
        rows: z.array(forecastRowSchema),
        todayLine: z.string(),
        tomorrowLine: z.string(),
        houseLine: z.string(),
        targetTempC: z.number(),
        effectiveVentStartText: z.string(),
        effectiveVentEndText: z.string(),
      })
      .strict(),
    settings: climateSettingsSchema,
    state: homeStateSchema,
  })
  .strict();

export type RenderView = z.infer<typeof renderViewSchema>;

export const cityPresetSchema = z
  .object({
    name: z.string(),
    latitude: z.number(),
    longitude: z.number(),
    tzIana: z.string(),
    tzPosix: z.string(),
  })
  .strict();

export const citiesResponseSchema = z
  .object({
    cities: z.array(cityPresetSchema),
    timezones: z.array(z.string()),
  })
  .strict();

export const geocodeResultSchema = z
  .object({
    name: z.string(),
    admin1: z.string().optional(),
    countryCode: z.string(),
    latitude: z.number(),
    longitude: z.number(),
    tzIana: z.string(),
    tzPosix: z.string(),
  })
  .strict();

export const geocodeResponseSchema = z
  .object({
    results: z.array(geocodeResultSchema),
  })
  .strict();
