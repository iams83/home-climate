const formatterCache = new Map<string, Intl.DateTimeFormat>();

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function isValidIanaTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 48) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function normalizeTimeZone(timeZone: string | undefined): string {
  if (timeZone && isValidIanaTimeZone(timeZone)) return timeZone;
  return 'UTC';
}

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  const safe = normalizeTimeZone(timeZone);
  let fmt = formatterCache.get(safe);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: safe,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    });
    formatterCache.set(safe, fmt);
  }
  return fmt;
}

export type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sun, 6 = Sat
  dayKey: number; // YYYYMMDD
  minutesOfDay: number; // 0..1439
};

export function getZonedParts(epochSec: number, timeZone: string): ZonedParts {
  const parts = getFormatter(timeZone).formatToParts(new Date(epochSec * 1000));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let weekday = 0;
  for (const part of parts) {
    switch (part.type) {
      case 'year':
        year = Number.parseInt(part.value, 10);
        break;
      case 'month':
        month = Number.parseInt(part.value, 10);
        break;
      case 'day':
        day = Number.parseInt(part.value, 10);
        break;
      case 'hour':
        hour = Number.parseInt(part.value, 10) % 24;
        break;
      case 'minute':
        minute = Number.parseInt(part.value, 10);
        break;
      case 'weekday':
        weekday = WEEKDAY_MAP[part.value] ?? 0;
        break;
    }
  }
  return {
    year,
    month,
    day,
    hour,
    minute,
    weekday,
    dayKey: year * 10000 + month * 100 + day,
    minutesOfDay: hour * 60 + minute,
  };
}

export function localDayKey(epochSec: number, timeZone: string): number {
  return getZonedParts(epochSec, timeZone).dayKey;
}

export function localMinutesOfDay(epochSec: number, timeZone: string): number {
  return getZonedParts(epochSec, timeZone).minutesOfDay;
}

export function isWeekendAt(epochSec: number, timeZone: string): boolean {
  const wd = getZonedParts(epochSec, timeZone).weekday;
  return wd === 0 || wd === 6;
}

export function formatHm(epochSec: number, timeZone: string): string {
  const { hour, minute } = getZonedParts(epochSec, timeZone);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function formatDateDm(epochSec: number, timeZone: string): string {
  const { day, month } = getZonedParts(epochSec, timeZone);
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}`;
}

export function formatMinutesHm(minutes: number): string {
  const clamped = ((minutes % (24 * 60)) + 24 * 60) % (24 * 60);
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
}
