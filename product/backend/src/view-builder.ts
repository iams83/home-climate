import {
  formatFacadeMaskEs,
  type BlindsAction,
  type RenderView,
  type Tone,
  type WindowAction,
} from '@project/contracts';
import {
  aqiLabelEs,
  canTriggerEarlyWake,
  computeThermalContext,
  evaluateBlinds,
  evaluateClimateAdvice,
  isDaylightAt,
  isEarlyWakeActive,
  isNightSleepNow,
  resolveBlindsClosedMask,
  resolveCurrentWeather,
  resolveIndoorTelemetry,
  weatherDescriptionEs,
  weatherIconKey,
  type WeatherForecast,
} from './advisor.js';
import type { LoadedProfile } from './profile-store.js';
import {
  formatDateDm,
  formatHm,
  formatMinutesHm,
  isWeekendAt,
  localDayKey,
  localMinutesOfDay,
} from './timezone.js';

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function windowTone(action: WindowAction): Tone {
  switch (action) {
    case 'OpenNow':
    case 'FreeCoolOpen':
    case 'CloseNow':
      return 'warn';
    case 'KeepOpen':
    case 'OpenComfortable':
    case 'DoneToday':
    case 'WaitToday':
    case 'WaitTomorrow':
      return 'ok';
    default:
      return 'neutral';
  }
}

function blindsUi(
  action: BlindsAction,
  statusLabel: 'ABIERTAS' | 'CERRADAS' | 'PARCIAL',
): { tone: Tone; headline: string } {
  switch (action) {
    case 'CloseNow':
      return { tone: 'warn', headline: '¡CIERRA!' };
    case 'OpenNow':
      return { tone: 'warn', headline: '¡ABRE!' };
    case 'SyncedClosed':
      return { tone: 'ok', headline: statusLabel === 'PARCIAL' ? 'En orden' : 'Cerradas' };
    case 'SyncedOpen':
      return { tone: 'ok', headline: 'Abiertas' };
    default:
      return { tone: 'neutral', headline: 'Sin datos' };
  }
}

export function buildRenderView(
  profile: LoadedProfile,
  forecast: WeatherForecast,
  nowSec: number,
): { view: RenderView; nextLastBlindsClosed: boolean; nextLastBlindsClosedMask: number } {
  const { settings, state } = profile;
  const tz = settings.tzIana;
  const advice = evaluateClimateAdvice(forecast, state, settings, nowSec);
  const indoor = resolveIndoorTelemetry(state, nowSec);
  const cur = forecast.available
    ? resolveCurrentWeather(forecast, nowSec, tz)
    : forecast.current;

  const todayKey = localDayKey(nowSec, tz);
  const baseStart = isWeekendAt(nowSec, tz) ? settings.weekendVentStartMin : settings.ventStartMin;
  const cutoff = Math.max(baseStart, settings.nightSleepEnabled ? settings.sleepEndMin : 0);

  let earlyWake: RenderView['header']['earlyWake'] = { mode: 'hidden', label: '' };
  if (canTriggerEarlyWake(nowSec, state, settings)) {
    earlyWake = { mode: 'trigger', label: 'Desperté' };
  } else if (isEarlyWakeActive(todayKey, state) && localMinutesOfDay(nowSec, tz) < cutoff) {
    earlyWake = { mode: 'active', label: `Hoy ${formatMinutesHm(state.earlyWakeMin)}` };
  }

  const stale =
    forecast.available && (!forecast.lastFetchOk || nowSec - forecast.fetchedAt > 45 * 60);

  const todaySummary =
    forecast.days.find((d) => d.valid && d.dayKey === todayKey) ??
    forecast.days.find((d) => d.valid);

  const facadesText = formatFacadeMaskEs(settings.facadeMask, settings.facadeCounts);

  // Build today's 24h chart (00:00 -> 23:45, 96 slots of 15 min) with hatched past until current time
  let chart: RenderView['chart'] = {
    available: false,
    minTempC: 0,
    maxTempC: 0,
    points: [],
  };
  if (forecast.available && forecast.slots.length >= 8) {
    const todaySlots = new Map<number, (typeof forecast.slots)[number]>();
    for (const s of forecast.slots) {
      if (localDayKey(s.timestamp, tz) !== todayKey) continue;
      const slotIdx = Math.floor(localMinutesOfDay(s.timestamp, tz) / 15);
      if (slotIdx >= 0 && slotIdx < 96 && !todaySlots.has(slotIdx)) {
        todaySlots.set(slotIdx, s);
      }
    }

    if (todaySlots.size >= 4) {
      const nowSlotIdx = Math.max(0, Math.min(95, Math.floor(localMinutesOfDay(nowSec, tz) / 15)));
      let minT = todaySummary ? todaySummary.minTempC : Infinity;
      let maxT = todaySummary ? todaySummary.maxTempC : -Infinity;
      for (const [idx, s] of todaySlots.entries()) {
        if (idx < nowSlotIdx) continue;
        if (s.tempC < minT) minT = s.tempC;
        if (s.tempC > maxT) maxT = s.tempC;
      }
      if (!Number.isFinite(minT) || !Number.isFinite(maxT)) {
        minT = cur.tempC - 2.0;
        maxT = cur.tempC + 2.0;
      } else if (maxT - minT < 4.0) {
        const mid = (maxT + minT) * 0.5;
        minT = mid - 2.0;
        maxT = mid + 2.0;
      }

      const ventWin =
        advice.remainingVentMin > 0 && advice.bestRemainingToday.valid
          ? advice.bestRemainingToday
          : advice.bestToday;

      const todayThermal = computeThermalContext(todayKey, forecast, cur.tempC);
      let simClosed = advice.recommendedBlindsClosed;
      let simMask = advice.recommendedBlindsMask;
      const points: RenderView['chart']['points'] = [];
      for (let idx = 0; idx < 96; idx++) {
        const s = todaySlots.get(idx);
        const hm = formatMinutesHm(idx * 15);
        if (idx < nowSlotIdx || !s) {
          points.push({
            ts: s ? s.timestamp : nowSec - (nowSlotIdx - idx) * 15 * 60,
            hm,
            tempC: s ? round1(s.tempC) : 0,
            shade: 'past',
          });
          continue;
        }

        const isDay = isDaylightAt(s.timestamp, forecast, tz);
        const blinds = evaluateBlinds(
          {
            timestamp: s.timestamp,
            tempC: s.tempC,
            radiationWm2: s.radiationWm2,
            dniWm2: s.dniWm2,
            dhiWm2: s.dhiWm2,
            isDay,
            dayMaxC: todayThermal.todayMaxC,
            prevDayMaxC: todayThermal.prevDayMaxC,
            runningMeanC: todayThermal.runningMeanC,
            prevClosed: simClosed,
            prevClosedMask: simMask,
          },
          settings,
        );
        simClosed = blinds.close;
        simMask = blinds.recommendedMask;

        let shade: 'past' | 'none' | 'cold' | 'hot' | 'vent' = 'none';
        if (blinds.close) {
          shade = blinds.kind === 'hot' ? 'hot' : 'cold';
        }
        if (ventWin.valid && s.timestamp >= ventWin.start && s.timestamp < ventWin.end) {
          shade = 'vent';
        }

        points.push({
          ts: s.timestamp,
          hm,
          tempC: round1(s.tempC),
          shade,
        });
      }

      chart = {
        available: true,
        minTempC: round1(minT),
        maxTempC: round1(maxT),
        points,
      };
    }
  }

  // Build 7-row forecast (every 2 hours = 8 slots) advancing hysteresis every 15 min
  const forecastRows: RenderView['forecast']['rows'] = [];
  if (forecast.available && forecast.slots.length > 0) {
    let startIdx = 0;
    while (startIdx < forecast.slots.length && forecast.slots[startIdx]!.timestamp <= nowSec) {
      startIdx++;
    }
    let simClosed = advice.recommendedBlindsClosed;
    let simMask = advice.recommendedBlindsMask;
    let simCursor = startIdx;
    for (let row = 0; row < 7; row++) {
      const idx = startIdx + row * 8;
      if (idx >= forecast.slots.length) break;

      // Advance hysteresis step-by-step (15 min) so forecast rows stay aligned with chart & nextChange
      let blindsClose = simClosed;
      while (simCursor <= idx) {
        const step = forecast.slots[simCursor]!;
        const stepDayKey = localDayKey(step.timestamp, tz);
        const stepThermal = computeThermalContext(stepDayKey, forecast, step.tempC);
        const d = evaluateBlinds(
          {
            timestamp: step.timestamp,
            tempC: step.tempC,
            radiationWm2: step.radiationWm2,
            dniWm2: step.dniWm2,
            dhiWm2: step.dhiWm2,
            isDay: isDaylightAt(step.timestamp, forecast, tz),
            dayMaxC: stepThermal.todayMaxC,
            prevDayMaxC: stepThermal.prevDayMaxC,
            runningMeanC: stepThermal.runningMeanC,
            prevClosed: simClosed,
            prevClosedMask: simMask,
          },
          settings,
        );
        simClosed = d.close;
        simMask = d.recommendedMask;
        blindsClose = d.close;
        simCursor++;
      }

      const s = forecast.slots[idx]!;
      let metaText = `${Math.round(s.radiationWm2)} W`;
      let metaTone: 'muted' | 'info' | 'warn' = 'muted';
      if (s.precipMm > 0.05) {
        metaText = `${s.precipMm.toFixed(1)}mm`;
        metaTone = 'info';
      } else if (s.europeanAqi >= 60 && settings.airQualityEnabled) {
        metaText = `AQI ${s.europeanAqi}`;
        metaTone = 'warn';
      }

      forecastRows.push({
        ts: s.timestamp,
        hm: formatHm(s.timestamp, tz),
        tempC: round1(s.tempC),
        weatherCode: s.weatherCode,
        description: weatherDescriptionEs(s.weatherCode),
        metaText,
        metaTone,
        blindsClose,
        blindsLabel: blindsClose ? 'CERRAR' : 'ABRIR',
      });
    }
  }

  const startHm = formatMinutesHm(advice.effectiveVentStartTodayMin);
  const endHm = formatMinutesHm(advice.effectiveVentEndTodayMin);
  const targetMin = Math.max(1, advice.effectiveVentTargetMin);
  const todayLine = `Hoy (${startHm}-${endHm}): vent. ${advice.ventilatedTodayMin}/${targetMin}m · Obj ${advice.targetTempC.toFixed(1)}°`;
  const tomorrowLine = advice.bestTomorrow.valid
    ? `Mañana mejor ventilar: ${formatHm(advice.bestTomorrow.start, tz)} - ${formatHm(advice.bestTomorrow.end, tz)} (${advice.bestTomorrow.meanTempC.toFixed(1)} °C)`
    : 'Mañana: sin previsión todavía';
  const houseLine = cur.airQualityValid
    ? `Fachadas: ${facadesText} · AQI ${cur.europeanAqi} (${aqiLabelEs(cur.europeanAqi)}) · Polen ${Math.round(cur.pollenMax)}`
    : `Fachadas: ${facadesText} · Zona: ${tz}`;

  const actualBlindsMask = resolveBlindsClosedMask(state, settings.facadeMask);
  const allBlindsClosed =
    settings.facadeMask !== 0
      ? (actualBlindsMask & settings.facadeMask) === settings.facadeMask
      : state.blindsClosed;
  const anyBlindsClosed = settings.facadeMask !== 0 ? actualBlindsMask !== 0 : state.blindsClosed;
  const blindsStatusLabel: 'ABIERTAS' | 'CERRADAS' | 'PARCIAL' = allBlindsClosed
    ? 'CERRADAS'
    : anyBlindsClosed
      ? 'PARCIAL'
      : 'ABIERTAS';

  const recMixed =
    settings.facadeMask !== 0 &&
    advice.recommendedBlindsMask !== 0 &&
    advice.recommendedBlindsMask !== settings.facadeMask;
  const blindsButtonLabel: 'Abrir persianas' | 'Cerrar persianas' | 'Aplicar sugerencia' =
    recMixed && actualBlindsMask !== advice.recommendedBlindsMask
      ? 'Aplicar sugerencia'
      : allBlindsClosed
        ? 'Abrir persianas'
        : 'Cerrar persianas';

  const blindsVisual = blindsUi(advice.blindsAction, blindsStatusLabel);
  const progressPct = Math.min(100, Math.round((advice.ventilatedTodayMin * 100) / targetMin));

  const view: RenderView = {
    schemaVersion: 1,
    generatedAt: nowSec,
    profile: {
      id: profile.id,
      exists: profile.exists,
      configUpdatedAt: settings.updatedAt,
      stateUpdatedAt: state.updatedAt,
    },
    profileLimit: {
      count: profile.profileCount,
      max: profile.maxProfiles,
      canCreate: profile.exists || profile.profileCount < profile.maxProfiles,
    },
    header: {
      cityName: settings.cityName,
      tzIana: tz,
      dateText: formatDateDm(nowSec, tz),
      clockText: formatHm(nowSec, tz),
      stale,
      earlyWake,
      nightSleep: {
        enabled: settings.nightSleepEnabled,
        activeNow: isNightSleepNow(nowSec, state, settings),
        wakeSec: settings.nightWakeSec,
      },
    },
    current: {
      available: forecast.available,
      fetchedAt: forecast.fetchedAt,
      tempC: round1(cur.tempC),
      apparentC: round1(cur.apparentC),
      humidityPct: Math.round(cur.humidityPct),
      windKmh: round1(cur.windKmh),
      precipMm: round1(cur.precipMm),
      radiationWm2: Math.round(cur.radiationWm2),
      weatherCode: cur.weatherCode,
      description: weatherDescriptionEs(cur.weatherCode),
      icon: weatherIconKey(cur.weatherCode, cur.isDay),
      isDay: cur.isDay,
      facadesText,
      todayMinC: todaySummary ? round1(todaySummary.minTempC) : null,
      todayMaxC: todaySummary ? round1(todaySummary.maxTempC) : null,
      sunriseText: todaySummary && todaySummary.sunrise > 0 ? formatHm(todaySummary.sunrise, tz) : '--:--',
      sunsetText: todaySummary && todaySummary.sunset > 0 ? formatHm(todaySummary.sunset, tz) : '--:--',
      airQuality: {
        valid: cur.airQualityValid && (settings.airQualityEnabled || settings.pollenAlertEnabled),
        aqi: cur.europeanAqi,
        label: aqiLabelEs(cur.europeanAqi),
        pm25: round1(cur.pm25),
        pollenMax: Math.round(cur.pollenMax),
        warning: cur.europeanAqi >= 60 || cur.pollenMax >= 50,
      },
    },
    indoor: {
      available: indoor.available,
      fresh: indoor.fresh,
      tempC: indoor.available ? round1(indoor.tempC) : null,
      humidityPct: indoor.available ? Math.round(indoor.humidityPct) : null,
      dewPointC: indoor.available ? round1(indoor.dewPointC) : null,
      co2Ppm: indoor.available && indoor.co2Ppm !== undefined ? indoor.co2Ppm : null,
      co2Label: indoor.co2Label,
      co2Warning: indoor.co2Warning,
      updatedAt: indoor.updatedAt,
      ageSec: indoor.ageSec,
      ageText: indoor.ageText,
      source: indoor.source,
    },
    windows: {
      isOpen: state.windowsOpen,
      statusLabel: state.windowsOpen ? 'ABIERTAS' : 'CERRADAS',
      action: advice.windowAction,
      tone: windowTone(advice.windowAction),
      headline: advice.windowHeadline,
      detail: advice.windowDetail,
      ventilatedTodayMin: advice.ventilatedTodayMin,
      ventTargetMin: targetMin,
      openSessionMin: advice.openSessionMin,
      remainingVentMin: advice.remainingVentMin,
      progressPct,
      buttonLabel: state.windowsOpen ? 'Cerrar ventanas' : 'Abrir ventanas',
    },
    blinds: {
      isClosed: allBlindsClosed,
      statusLabel: blindsStatusLabel,
      recommendedClosed: advice.recommendedBlindsClosed,
      action: advice.blindsAction,
      tone: blindsVisual.tone,
      headline: blindsVisual.headline,
      reason: advice.blindsReason,
      nextChangeText: advice.blindsNextChange,
      hasNextChange: advice.hasNextBlindsChange,
      nextChangeAt: advice.nextBlindsChangeAt,
      nextClosed: advice.nextBlindsClosed,
      buttonLabel: blindsButtonLabel,
      facades: advice.blindsFacades,
    },
    chart,
    forecast: {
      available: forecast.available,
      rows: forecastRows,
      todayLine,
      tomorrowLine,
      houseLine,
      targetTempC: round1(advice.targetTempC),
      effectiveVentStartText: startHm,
      effectiveVentEndText: endHm,
    },
    settings,
    state,
  };

  return {
    view,
    nextLastBlindsClosed: advice.valid ? advice.recommendedBlindsClosed : state.lastBlindsClosed,
    nextLastBlindsClosedMask: advice.valid
      ? advice.recommendedBlindsMask
      : (state.lastBlindsClosedMask ?? 0),
  };
}
