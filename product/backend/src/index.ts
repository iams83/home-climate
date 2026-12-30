import {
  CITY_PRESETS,
  COMMON_TIMEZONES,
  DEFAULT_MAX_PROFILES,
  citiesResponseSchema,
  clampClimateSettings,
  climateSettingsInputSchema,
  climateSettingsSchema,
  defaultClimateSettings,
  geocodeResponseSchema,
  indoorReadingInputSchema,
  normalizeProfileId,
  profileActionSchema,
  renderViewSchema,
  resolveTzPosix,
  type ClimateSettings,
} from '@project/contracts';
import {
  ProductHttpError,
  type ProductBackend,
  type ProductBackendContext,
} from '@web-template-project/extension-api/backend';
import {
  clearEarlyWake,
  evaluateClimateAdvice,
  resetTodayVentilation,
  syncBlindsToMask,
  syncDayRollover,
  toggleBlinds,
  toggleBlindsFacade,
  toggleWindows,
  triggerEarlyWake,
} from './advisor.js';
import { ProfileStore, type LoadedProfile } from './profile-store.js';
import { isValidIanaTimeZone } from './timezone.js';
import { buildRenderView } from './view-builder.js';
import { WeatherService } from './weather-service.js';

type ServerConfig = {
  maxProfiles?: number;
  weatherCacheSeconds?: number;
  weatherRetrySeconds?: number;
  openMeteoTimeoutMs?: number;
};

export type HomeClimateBackendOverrides = {
  fetcher?: typeof fetch;
  nowMs?: () => number;
};

function requireProfileId(raw: string | undefined): string {
  const id = normalizeProfileId(raw ?? '');
  if (!id) throw new ProductHttpError(400, 'PROFILE_ID_INVALID');
  return id;
}

export function createHomeClimateBackend(overrides: HomeClimateBackendOverrides = {}): ProductBackend {
  return (context: ProductBackendContext) => {
    if (!context.capabilities.files) {
      throw new Error('HOME_CLIMATE_FILES_REQUIRED');
    }
    const serverConfig = (context.configuration.server ?? {}) as ServerConfig;
    const nowMs = overrides.nowMs ?? (() => Date.now());
    const nowSec = () => Math.floor(nowMs() / 1000);

    const store = new ProfileStore(
      context.files,
      serverConfig.maxProfiles ?? DEFAULT_MAX_PROFILES,
    );
    const weather = new WeatherService({
      cacheSeconds: serverConfig.weatherCacheSeconds ?? 900,
      retrySeconds: serverConfig.weatherRetrySeconds ?? 60,
      timeoutMs: serverConfig.openMeteoTimeoutMs ?? 10000,
      fetcher: overrides.fetcher,
      nowMs,
    });

    context.onDispose(() => {
      weather.clear();
    });

    async function renderAndSync(profile: LoadedProfile, forceRefresh = false) {
      const now = nowSec();
      const stateCopy = { ...profile.state };
      let stateDirty = syncDayRollover(stateCopy, now, profile.settings.tzIana);
      const forecast = await weather.getForecast(profile.settings, forceRefresh);
      const workingProfile: LoadedProfile = { ...profile, state: stateCopy };
      const { view, nextLastBlindsClosed, nextLastBlindsClosedMask } = buildRenderView(
        workingProfile,
        forecast,
        now,
      );

      if (
        profile.exists &&
        (nextLastBlindsClosed !== stateCopy.lastBlindsClosed ||
          nextLastBlindsClosedMask !== stateCopy.lastBlindsClosedMask)
      ) {
        stateCopy.lastBlindsClosed = nextLastBlindsClosed;
        stateCopy.lastBlindsClosedMask = nextLastBlindsClosedMask;
        stateDirty = true;
      }
      if (profile.exists && stateDirty) {
        await store.persistStateIfExists(profile.id, stateCopy, now);
        view.state = { ...stateCopy, updatedAt: now };
        view.profile.stateUpdatedAt = now;
      }
      return view;
    }

    context.routes.register(
      {
        method: 'get',
        path: '/cities',
        access: 'public',
        description: 'Lista de ciudades predefinidas y zonas horarias comunes',
        output: citiesResponseSchema,
      },
      () => ({
        cities: [...CITY_PRESETS],
        timezones: [...COMMON_TIMEZONES],
      }),
    );

    context.routes.register(
      {
        method: 'get',
        path: '/geocode',
        access: 'public',
        description: 'Búsqueda de ciudades y coordenadas vía Open-Meteo Geocoding',
        output: geocodeResponseSchema,
      },
      async ({ query }) => {
        const q = (query.q ?? '').trim();
        if (q.length < 2) return { results: [] };
        return { results: await weather.searchCities(q) };
      },
    );

    context.routes.register(
      {
        method: 'get',
        path: '/profiles/{profile}/view',
        access: 'public',
        description: 'JSON completo de renderizado compartido entre web y Guition',
        output: renderViewSchema,
      },
      async ({ params, query }) => {
        const id = requireProfileId(params.profile);
        const profile = await store.load(id);
        const forceRefresh = query.refresh === '1' || query.refresh === 'true';
        return renderAndSync(profile, forceRefresh);
      },
    );

    context.routes.register(
      {
        method: 'get',
        path: '/profiles/{profile}/config',
        access: 'public',
        description: 'Configuración fija del perfil (config.json)',
        output: climateSettingsSchema,
      },
      async ({ params }) => {
        const id = requireProfileId(params.profile);
        const profile = await store.load(id);
        return profile.settings;
      },
    );

    context.routes.register(
      {
        method: 'put',
        path: '/profiles/{profile}/config',
        access: 'public',
        description: 'Crea o actualiza la configuración fija del perfil (máx. 10 perfiles)',
        input: climateSettingsInputSchema,
        output: renderViewSchema,
      },
      async ({ params, input }) => {
        const id = requireProfileId(params.profile);
        if (input.tzIana !== undefined && !isValidIanaTimeZone(input.tzIana)) {
          throw new ProductHttpError(400, 'INVALID_TIMEZONE');
        }
        const now = nowSec();
        let locationChanged = false;
        const saved = await store.saveConfig(
          id,
          ({ settings, state }) => {
            const nextTzIana = input.tzIana ?? settings.tzIana;
            const nextTzPosix =
              input.tzPosix ??
              (input.tzIana !== undefined ? resolveTzPosix(nextTzIana, 'UTC0') : settings.tzPosix);
            const merged: ClimateSettings = clampClimateSettings({
              ...settings,
              ...input,
              ...(input.facadeMask !== undefined && input.facadeCounts === undefined
                ? { facadeCounts: undefined }
                : {}),
              tzIana: nextTzIana,
              tzPosix: nextTzPosix,
            });
            locationChanged =
              Math.abs(merged.latitude - settings.latitude) > 0.001 ||
              Math.abs(merged.longitude - settings.longitude) > 0.001 ||
              merged.tzIana !== settings.tzIana ||
              merged.airQualityEnabled !== settings.airQualityEnabled ||
              merged.pollenAlertEnabled !== settings.pollenAlertEnabled;
            return {
              settings: merged,
              state: { ...state, lastBlindsClosed: false, lastBlindsClosedMask: 0 },
            };
          },
          now,
        );
        return renderAndSync(saved, locationChanged);
      },
    );

    context.routes.register(
      {
        method: 'post',
        path: '/profiles/{profile}/actions',
        access: 'public',
        description: 'Ejecuta una acción de estado del hogar y devuelve el JSON de renderizado',
        input: profileActionSchema,
        output: renderViewSchema,
      },
      async ({ params, input }) => {
        const id = requireProfileId(params.profile);
        const now = nowSec();

        if (input.action === 'refresh_weather') {
          const profile = await store.load(id);
          return renderAndSync(profile, true);
        }

        if (input.action === 'sync_blinds') {
          const loaded = await store.load(id);
          const forecast = await weather.getForecast(loaded.settings, false);
          const advice = evaluateClimateAdvice(forecast, loaded.state, loaded.settings, now);
          const saved = await store.saveState(
            id,
            ({ settings, state }) => {
              const nextState = { ...state };
              syncBlindsToMask(
                nextState,
                now,
                settings.facadeMask,
                advice.recommendedBlindsMask,
                advice.recommendedBlindsClosed,
              );
              return { state: nextState };
            },
            now,
          );
          return renderAndSync(saved, false);
        }

        let forceRefresh = false;
        const saved = await store.saveState(
          id,
          ({ settings, state }) => {
            const nextState = { ...state };
            switch (input.action) {
              case 'toggle_windows':
                toggleWindows(nextState, now, settings.tzIana);
                return { state: nextState };
              case 'toggle_blinds':
                toggleBlinds(nextState, now, settings.facadeMask);
                return { state: nextState };
              case 'toggle_blinds_facade':
                if (typeof input.facadeBit === 'number') {
                  toggleBlindsFacade(nextState, now, settings.facadeMask, input.facadeBit);
                }
                return { state: nextState };
              case 'wake_early':
                triggerEarlyWake(nextState, now, settings.tzIana);
                return { state: nextState };
              case 'clear_early_wake':
                clearEarlyWake(nextState);
                return { state: nextState };
              case 'reset_today_vent':
                resetTodayVentilation(nextState, now, settings.tzIana);
                return { state: nextState };
              case 'reset_defaults':
                forceRefresh = true;
                nextState.lastBlindsClosed = false;
                nextState.lastBlindsClosedMask = 0;
                return {
                  settings: defaultClimateSettings(),
                  state: nextState,
                  saveConfigToo: true,
                };
              default:
                return { state: nextState };
            }
          },
          now,
        );
        return renderAndSync(saved, forceRefresh);
      },
    );

    context.routes.register(
      {
        method: 'post',
        path: '/profiles/{profile}/indoor',
        access: 'public',
        description:
          'Actualiza telemetría interior desde un sensor externo o entrada manual (temperatura, humedad y CO2 opcional)',
        input: indoorReadingInputSchema,
        output: renderViewSchema,
      },
      async ({ params, input }) => {
        const id = requireProfileId(params.profile);
        const now = nowSec();
        const cleanSource = input.source?.trim();
        const saved = await store.saveState(
          id,
          ({ state }) => {
            const indoor = {
              tempC: Math.round(input.tempC * 10) / 10,
              humidityPct: Math.round(input.humidityPct * 10) / 10,
              ...(typeof input.co2Ppm === 'number'
                ? { co2Ppm: Math.round(input.co2Ppm) }
                : {}),
              updatedAt: now,
              ...(cleanSource ? { source: cleanSource } : {}),
            };
            return {
              state: {
                ...state,
                indoor,
              },
            };
          },
          now,
        );
        return renderAndSync(saved, false);
      },
    );

    context.routes.register(
      {
        method: 'delete',
        path: '/profiles/{profile}/indoor',
        access: 'public',
        description:
          'Borra la lectura interior guardada para volver inmediatamente a modo previsión (lazo abierto)',
        output: renderViewSchema,
      },
      async ({ params }) => {
        const id = requireProfileId(params.profile);
        const loaded = await store.load(id);
        if (!loaded.exists || !loaded.state.indoor) {
          return renderAndSync(loaded, false);
        }
        const now = nowSec();
        const saved = await store.saveState(
          id,
          ({ state }) => {
            const nextState = { ...state };
            delete nextState.indoor;
            return { state: nextState };
          },
          now,
        );
        return renderAndSync(saved, false);
      },
    );
  };
}

export const createProductBackend: ProductBackend = createHomeClimateBackend();
