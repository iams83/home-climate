import { LitElement, html, nothing } from 'lit';
import {
  CITY_PRESETS,
  COMMON_TIMEZONES,
  DAY_COLD_OFF,
  DEFAULT_MAX_PROFILES,
  FACADE_NAMES_ES,
  MAX_FACADES,
  countFacades,
  facadeMaskFromCounts,
  formatFacadeMaskEs,
  geocodeResponseSchema,
  normalizeFacadeCounts,
  normalizeFacadeShading,
  normalizeProfileId,
  renderViewSchema,
  resolveTzPosix,
  type ClimateSettings,
  type ProfileAction,
  type RenderView,
} from '@project/contracts';
import {
  ApiError,
  type ProductFrontend,
  type ProductFrontendContext,
} from '@web-template-project/extension-api/frontend';
import { renderTemperatureChart } from './chart.js';
import {
  renderBlindsIcon,
  renderCloudIcon,
  renderGearIcon,
  renderIndoorIcon,
  renderRefreshIcon,
  renderThermometerIcon,
  renderWarningIcon,
  renderWeatherIcon,
  renderWindowIcon,
  tempClass,
} from './icons.js';
import { appStyles } from './styles.js';

type Screen = 'dashboard' | 'forecast' | 'settings' | 'server';
type SettingsTab = 'house' | 'schedule' | 'thresholds' | 'display';

type PublicConfig = {
  title?: string;
  maxProfiles?: number;
};

type GeocodeItem = {
  name: string;
  admin1?: string;
  countryCode: string;
  latitude: number;
  longitude: number;
  tzIana: string;
  tzPosix: string;
};

const RECENT_STORAGE_KEY = 'home-climate:recent-profiles';

function minutesToTime(minutes: number): string {
  const clamped = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
}

function timeToMinutes(value: string, fallback: number): number {
  const parts = value.split(':').map(Number);
  if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    return fallback;
  }
  return Math.max(0, Math.min(1439, parts[0]! * 60 + parts[1]!));
}

function loadRecentProfiles(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((x) => (typeof x === 'string' ? normalizeProfileId(x) : undefined))
      .filter((x): x is string => Boolean(x))
      .slice(0, 10);
  } catch {
    return [];
  }
}

function saveRecentProfile(id: string): string[] {
  const next = [id, ...loadRecentProfiles().filter((x) => x !== id)].slice(0, 10);
  try {
    globalThis.localStorage?.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore private-mode storage errors
  }
  return next;
}

function parseProfileFromLocation(basePath: string): { profile?: string; invalid?: boolean } {
  const base = basePath === '/' ? '' : basePath.replace(/\/$/, '');
  const pathname = globalThis.location.pathname;
  const rel = base && pathname.startsWith(base) ? pathname.slice(base.length) : pathname;
  const normalized = rel.replace(/\/+$/, '') || '/';
  if (normalized === '/') return {};
  const match = /^\/user\/([^/]+)$/.exec(normalized);
  if (!match) return { invalid: true };
  let decoded = '';
  try {
    decoded = decodeURIComponent(match[1]!);
  } catch {
    return { invalid: true };
  }
  const clean = normalizeProfileId(decoded);
  if (!clean) return { invalid: true };
  return { profile: clean };
}

class HomeClimateApp extends LitElement {
  static override styles = appStyles;
  static override properties = {
    context: { attribute: false },
    profileId: { state: true },
    invalidRoute: { state: true },
    landingInput: { state: true },
    recentProfiles: { state: true },
    screen: { state: true },
    settingsTab: { state: true },
    view: { state: true },
    draft: { state: true },
    dirtyDraft: { state: true },
    loading: { state: true },
    busy: { state: true },
    notice: { state: true },
    cityQuery: { state: true },
    cityResults: { state: true },
    searchingCity: { state: true },
    indoorFormOpen: { state: true },
    manualTempInput: { state: true },
    manualHumidityInput: { state: true },
  };

  declare context: ProductFrontendContext;
  declare profileId: string | undefined;
  declare invalidRoute: boolean;
  declare landingInput: string;
  declare recentProfiles: string[];
  declare screen: Screen;
  declare settingsTab: SettingsTab;
  declare view: RenderView | undefined;
  declare draft: ClimateSettings | undefined;
  declare dirtyDraft: boolean;
  declare loading: boolean;
  declare busy: boolean;
  declare notice: { kind: 'ok' | 'err' | 'info'; text: string } | undefined;
  declare cityQuery: string;
  declare cityResults: GeocodeItem[];
  declare searchingCity: boolean;
  declare indoorFormOpen: boolean;
  declare manualTempInput: string;
  declare manualHumidityInput: string;

  private pollTimer?: ReturnType<typeof setInterval>;
  private onPopState = () => this.syncFromLocation();
  private onVisibility = () => {
    if (!document.hidden && this.profileId && !this.dirtyDraft) {
      void this.fetchView(false, true);
    }
  };

  constructor() {
    super();
    this.profileId = undefined;
    this.invalidRoute = false;
    this.landingInput = '';
    this.recentProfiles = loadRecentProfiles();
    this.screen = 'dashboard';
    this.settingsTab = 'house';
    this.view = undefined;
    this.draft = undefined;
    this.dirtyDraft = false;
    this.loading = false;
    this.busy = false;
    this.notice = undefined;
    this.cityQuery = '';
    this.cityResults = [];
    this.searchingCity = false;
    this.indoorFormOpen = false;
    this.manualTempInput = '';
    this.manualHumidityInput = '';
  }

  override connectedCallback() {
    super.connectedCallback();
    document.documentElement.style.margin = '0';
    document.documentElement.style.padding = '0';
    document.documentElement.style.background = '#08101c';
    document.body.style.margin = '0';
    document.body.style.padding = '0';
    document.body.style.background = '#08101c';
    globalThis.addEventListener('popstate', this.onPopState);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.syncFromLocation();
    this.pollTimer = globalThis.setInterval(() => {
      if (!document.hidden && this.profileId && !this.busy && !this.dirtyDraft) {
        void this.fetchView(false, true);
      }
    }, 30000);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    globalThis.removeEventListener('popstate', this.onPopState);
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.pollTimer !== undefined) {
      globalThis.clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  private get publicCfg(): PublicConfig {
    return (this.context?.publicConfiguration ?? {}) as PublicConfig;
  }

  private get basePrefix(): string {
    const bp = this.context?.basePath ?? '/';
    return bp === '/' ? '' : bp.replace(/\/$/, '');
  }

  private profileUrl(id: string): string {
    return `${this.basePrefix}/user/${encodeURIComponent(id)}`;
  }

  private rootUrl(): string {
    return `${this.basePrefix}/`;
  }

  private navigateTo(url: string) {
    globalThis.history.pushState(null, '', url);
    this.syncFromLocation();
  }

  private syncFromLocation() {
    const parsed = parseProfileFromLocation(this.context?.basePath ?? '/');
    this.invalidRoute = Boolean(parsed.invalid);
    this.notice = undefined;
    this.cityResults = [];
    this.dirtyDraft = false;
    this.indoorFormOpen = false;
    this.manualTempInput = '';
    this.manualHumidityInput = '';
    if (parsed.profile) {
      const changed = parsed.profile !== this.profileId;
      this.profileId = parsed.profile;
      this.recentProfiles = saveRecentProfile(parsed.profile);
      if (changed || !this.view) {
        this.screen = 'dashboard';
        void this.fetchView(false, false);
      }
    } else {
      this.profileId = undefined;
      this.view = undefined;
      this.draft = undefined;
    }
  }

  private applyView(next: RenderView, resetDraft = false) {
    this.view = next;
    if (resetDraft || !this.draft || !this.dirtyDraft) {
      this.draft = { ...next.settings };
      this.dirtyDraft = false;
    }
  }

  private describeError(error: unknown): string {
    if (error instanceof ApiError) {
      switch (error.code) {
        case 'PROFILE_LIMIT_REACHED':
          return `Se ha alcanzado el límite máximo de ${this.publicCfg.maxProfiles ?? DEFAULT_MAX_PROFILES} perfiles en el servidor.`;
        case 'INVALID_TIMEZONE':
          return 'La zona horaria IANA indicada no es válida (ej.: UTC, Europe/Madrid, Atlantic/Canary).';
        case 'PROFILE_ID_INVALID':
          return 'Nombre de perfil no válido. Usa solo letras, números, guiones o guion bajo.';
        case 'ORIGIN_REJECTED':
          return 'Origen de navegador no permitido por el servidor.';
        default:
          return `Error del servidor (${error.code}).`;
      }
    }
    return 'No se pudo conectar con el servidor.';
  }

  private async fetchView(refresh: boolean, silent: boolean) {
    if (!this.profileId) return;
    if (!silent) this.loading = true;
    try {
      const query = refresh ? '?refresh=1' : '';
      const data = await this.context.client.request<RenderView>(
        `product/profiles/${encodeURIComponent(this.profileId)}/view${query}`,
        { schema: renderViewSchema },
      );
      this.applyView(data);
      if (refresh) {
        this.notice = { kind: 'ok', text: 'Previsión y estado actualizados.' };
      }
    } catch (error) {
      if (!silent) this.notice = { kind: 'err', text: this.describeError(error) };
    } finally {
      if (!silent) this.loading = false;
    }
  }

  private async runAction(action: ProfileAction, extra?: { facadeBit?: number }) {
    if (!this.profileId || this.busy) return;
    this.busy = true;
    this.notice = undefined;
    try {
      const data = await this.context.client.request<RenderView>(
        `product/profiles/${encodeURIComponent(this.profileId)}/actions`,
        {
          method: 'POST',
          body: { action, ...(extra?.facadeBit !== undefined ? { facadeBit: extra.facadeBit } : {}) },
          schema: renderViewSchema,
        },
      );
      this.applyView(data, action === 'reset_defaults');
      if (action === 'reset_defaults') {
        this.notice = { kind: 'ok', text: 'Valores por defecto restaurados.' };
      } else if (action === 'reset_today_vent') {
        this.notice = { kind: 'ok', text: 'Contador de ventilación de hoy reiniciado.' };
      } else if (action === 'refresh_weather') {
        this.notice = { kind: 'ok', text: 'Previsión actualizada.' };
      }
    } catch (error) {
      this.notice = { kind: 'err', text: this.describeError(error) };
    } finally {
      this.busy = false;
    }
  }

  private openManualIndoorForm() {
    if (this.screen !== 'dashboard') this.screen = 'dashboard';
    const storedIndoor = this.view?.state.indoor;
    const viewIndoor = this.view?.indoor;
    const prefillTemp = storedIndoor?.tempC ?? viewIndoor?.tempC;
    const prefillHum = storedIndoor?.humidityPct ?? viewIndoor?.humidityPct;
    this.manualTempInput =
      typeof prefillTemp === 'number' && Number.isFinite(prefillTemp) ? String(prefillTemp) : '';
    this.manualHumidityInput =
      typeof prefillHum === 'number' && Number.isFinite(prefillHum) ? String(prefillHum) : '';
    this.indoorFormOpen = true;
    void this.updateComplete.then(() => {
      const el = this.renderRoot.querySelector('#manual-indoor-temp') as HTMLInputElement | null;
      el?.focus();
      el?.select();
    });
  }

  private toggleManualIndoorForm() {
    if (this.screen === 'dashboard' && this.indoorFormOpen) {
      this.indoorFormOpen = false;
    } else {
      this.openManualIndoorForm();
    }
  }

  private async submitManualIndoor(event: Event) {
    event.preventDefault();
    if (!this.profileId || this.busy) return;
    const tempC = Number.parseFloat(this.manualTempInput.replace(',', '.'));
    const humidityPct = Number.parseFloat(this.manualHumidityInput.replace(',', '.'));
    if (!Number.isFinite(tempC) || tempC < -20 || tempC > 60) {
      this.notice = {
        kind: 'err',
        text: 'Introduce una temperatura interior válida (-20 a 60 °C).',
      };
      return;
    }
    if (!Number.isFinite(humidityPct) || humidityPct < 0 || humidityPct > 100) {
      this.notice = {
        kind: 'err',
        text: 'Introduce una humedad relativa válida (0 a 100 %).',
      };
      return;
    }
    this.busy = true;
    this.notice = undefined;
    try {
      const data = await this.context.client.request<RenderView>(
        `product/profiles/${encodeURIComponent(this.profileId)}/indoor`,
        {
          method: 'POST',
          body: {
            tempC,
            humidityPct,
            source: 'manual',
          },
          schema: renderViewSchema,
        },
      );
      this.applyView(data);
      this.indoorFormOpen = false;
      this.notice = {
        kind: 'ok',
        text: `Lectura interior guardada (${(Math.round(tempC * 10) / 10).toFixed(1)} °C · ${Math.round(humidityPct)}% HR, activa durante 45 min).`,
      };
    } catch (error) {
      this.notice = { kind: 'err', text: this.describeError(error) };
    } finally {
      this.busy = false;
    }
  }

  private async clearManualIndoor() {
    if (!this.profileId || this.busy) return;
    this.busy = true;
    this.notice = undefined;
    try {
      const data = await this.context.client.request<RenderView>(
        `product/profiles/${encodeURIComponent(this.profileId)}/indoor`,
        {
          method: 'DELETE',
          schema: renderViewSchema,
        },
      );
      this.applyView(data);
      this.indoorFormOpen = false;
      this.manualTempInput = '';
      this.manualHumidityInput = '';
      this.notice = {
        kind: 'info',
        text: 'Lectura interior borrada. Los cálculos vuelven al modo previsión.',
      };
    } catch (error) {
      this.notice = { kind: 'err', text: this.describeError(error) };
    } finally {
      this.busy = false;
    }
  }

  private async saveSettings(settingsToSave?: ClimateSettings) {
    if (!this.profileId || this.busy) return;
    const target = settingsToSave ?? this.draft;
    if (!target) return;
    this.busy = true;
    this.notice = undefined;
    try {
      const payload = {
        cityName: target.cityName,
        latitude: target.latitude,
        longitude: target.longitude,
        tzIana: target.tzIana,
        tzPosix: target.tzPosix,
        facadeMask: target.facadeMask,
        facadeCounts: normalizeFacadeCounts(target.facadeMask, target.facadeCounts),
        facadeShading: normalizeFacadeShading(target.facadeShading),
        daylightPriority: target.daylightPriority,
        insulation: target.insulation,
        hvacMode: target.hvacMode,
        ventStartMin: target.ventStartMin,
        ventEndMin: target.ventEndMin,
        weekendVentStartMin: target.weekendVentStartMin,
        weekendVentEndMin: target.weekendVentEndMin,
        ventTargetMin: target.ventTargetMin,
        ventSplitEnabled: target.ventSplitEnabled,
        freeCoolingEnabled: target.freeCoolingEnabled,
        freeCoolingMaxC: target.freeCoolingMaxC,
        comfortTargetC: target.comfortTargetC,
        summerComfortTargetC: target.summerComfortTargetC,
        blindsNightColdC: target.blindsNightColdC,
        blindsDayColdC: target.blindsDayColdC,
        blindsDayHotC: target.blindsDayHotC,
        weatherSensitivity: target.weatherSensitivity,
        airQualityEnabled: target.airQualityEnabled,
        pollenAlertEnabled: target.pollenAlertEnabled,
        nightSleepEnabled: target.nightSleepEnabled,
        sleepStartMin: target.sleepStartMin,
        sleepEndMin: target.sleepEndMin,
        nightWakeSec: target.nightWakeSec,
      };
      const data = await this.context.client.request<RenderView>(
        `product/profiles/${encodeURIComponent(this.profileId)}/config`,
        {
          method: 'PUT',
          body: payload,
          schema: renderViewSchema,
        },
      );
      this.applyView(data, true);
      this.notice = { kind: 'ok', text: 'Configuración guardada en el servidor.' };
    } catch (error) {
      this.notice = { kind: 'err', text: this.describeError(error) };
    } finally {
      this.busy = false;
    }
  }

  private async searchCity() {
    const q = this.cityQuery.trim();
    if (q.length < 2) return;
    this.searchingCity = true;
    try {
      const data = await this.context.client.request<{ results: GeocodeItem[] }>(
        `product/geocode?q=${encodeURIComponent(q)}`,
        { schema: geocodeResponseSchema },
      );
      this.cityResults = data.results;
      if (!data.results.length) {
        this.notice = { kind: 'info', text: 'No se encontraron ciudades con ese nombre.' };
      }
    } catch (error) {
      this.notice = { kind: 'err', text: this.describeError(error) };
    } finally {
      this.searchingCity = false;
    }
  }

  private updateDraft(patch: Partial<ClimateSettings>) {
    if (!this.draft) return;
    this.draft = { ...this.draft, ...patch };
    this.dirtyDraft = true;
  }

  private toggleFacade(bitIndex: number) {
    if (!this.draft) return;
    const counts = normalizeFacadeCounts(this.draft.facadeMask, this.draft.facadeCounts);
    const bit = 1 << bitIndex;
    const on = (this.draft.facadeMask & bit) !== 0;
    if (on) {
      counts[bitIndex] = 0;
      this.updateDraft({
        facadeMask: facadeMaskFromCounts(counts),
        facadeCounts: counts,
      });
    } else if (countFacades(this.draft.facadeMask) < MAX_FACADES) {
      counts[bitIndex] = Math.max(1, counts[bitIndex] ?? 1);
      this.updateDraft({
        facadeMask: facadeMaskFromCounts(counts),
        facadeCounts: counts,
      });
    } else {
      this.notice = { kind: 'info', text: `Máximo ${MAX_FACADES} fachadas simultáneas.` };
    }
  }

  private adjustFacadeCount(bitIndex: number, delta: number) {
    if (!this.draft) return;
    const counts = normalizeFacadeCounts(this.draft.facadeMask, this.draft.facadeCounts);
    const current = counts[bitIndex] ?? 0;
    if (current <= 0) return;
    counts[bitIndex] = Math.max(1, Math.min(20, current + delta));
    this.updateDraft({
      facadeMask: facadeMaskFromCounts(counts),
      facadeCounts: counts,
    });
  }

  private cycleFacadeShading(bitIndex: number) {
    if (!this.draft) return;
    const shading = normalizeFacadeShading(this.draft.facadeShading);
    shading[bitIndex] = ((shading[bitIndex] ?? 1) + 1) % 3;
    this.updateDraft({ facadeShading: shading });
  }

  private exportConfigJson() {
    if (!this.view || !this.profileId) return;
    const blob = new Blob([JSON.stringify(this.view.settings, null, 2) + '\n'], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `home-climate-${this.profileId}-config.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  private async importConfigJson(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || !this.draft) return;
    try {
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
      const merged: ClimateSettings = {
        ...this.draft,
        ...(typeof parsed.cityName === 'string' ? { cityName: parsed.cityName } : {}),
        ...(typeof parsed.latitude === 'number' ? { latitude: parsed.latitude } : {}),
        ...(typeof parsed.longitude === 'number' ? { longitude: parsed.longitude } : {}),
        ...(typeof parsed.tzIana === 'string' ? { tzIana: parsed.tzIana } : {}),
        ...(typeof parsed.tzPosix === 'string' ? { tzPosix: parsed.tzPosix } : {}),
        ...(typeof parsed.facadeMask === 'number' ? { facadeMask: parsed.facadeMask } : {}),
        ...(Array.isArray(parsed.facadeCounts) &&
        parsed.facadeCounts.length === 8 &&
        parsed.facadeCounts.every((x) => typeof x === 'number')
          ? { facadeCounts: parsed.facadeCounts as number[] }
          : {}),
        ...(Array.isArray(parsed.facadeShading) &&
        parsed.facadeShading.length === 8 &&
        parsed.facadeShading.every((x) => typeof x === 'number')
          ? { facadeShading: parsed.facadeShading as number[] }
          : {}),
        ...(typeof parsed.daylightPriority === 'number'
          ? { daylightPriority: parsed.daylightPriority }
          : {}),
        ...(typeof parsed.insulation === 'number' ? { insulation: parsed.insulation } : {}),
        ...(parsed.hvacMode === 'free' || parsed.hvacMode === 'ac'
          ? { hvacMode: parsed.hvacMode }
          : {}),
        ...(typeof parsed.ventStartMin === 'number' ? { ventStartMin: parsed.ventStartMin } : {}),
        ...(typeof parsed.ventEndMin === 'number' ? { ventEndMin: parsed.ventEndMin } : {}),
        ...(typeof parsed.weekendVentStartMin === 'number'
          ? { weekendVentStartMin: parsed.weekendVentStartMin }
          : {}),
        ...(typeof parsed.weekendVentEndMin === 'number'
          ? { weekendVentEndMin: parsed.weekendVentEndMin }
          : {}),
        ...(typeof parsed.ventTargetMin === 'number'
          ? { ventTargetMin: parsed.ventTargetMin }
          : {}),
        ...(typeof parsed.ventSplitEnabled === 'boolean'
          ? { ventSplitEnabled: parsed.ventSplitEnabled }
          : {}),
        ...(typeof parsed.freeCoolingEnabled === 'boolean'
          ? { freeCoolingEnabled: parsed.freeCoolingEnabled }
          : {}),
        ...(typeof parsed.freeCoolingMaxC === 'number'
          ? { freeCoolingMaxC: parsed.freeCoolingMaxC }
          : {}),
        ...(typeof parsed.comfortTargetC === 'number'
          ? { comfortTargetC: parsed.comfortTargetC }
          : {}),
        ...(typeof parsed.summerComfortTargetC === 'number'
          ? { summerComfortTargetC: parsed.summerComfortTargetC }
          : {}),
        ...(typeof parsed.blindsNightColdC === 'number'
          ? { blindsNightColdC: parsed.blindsNightColdC }
          : {}),
        ...(typeof parsed.blindsDayColdC === 'number'
          ? { blindsDayColdC: parsed.blindsDayColdC }
          : {}),
        ...(typeof parsed.blindsDayHotC === 'number'
          ? { blindsDayHotC: parsed.blindsDayHotC }
          : {}),
        ...(typeof parsed.weatherSensitivity === 'number'
          ? { weatherSensitivity: parsed.weatherSensitivity }
          : {}),
        ...(typeof parsed.airQualityEnabled === 'boolean'
          ? { airQualityEnabled: parsed.airQualityEnabled }
          : {}),
        ...(typeof parsed.pollenAlertEnabled === 'boolean'
          ? { pollenAlertEnabled: parsed.pollenAlertEnabled }
          : {}),
        ...(typeof parsed.nightSleepEnabled === 'boolean'
          ? { nightSleepEnabled: parsed.nightSleepEnabled }
          : {}),
        ...(typeof parsed.sleepStartMin === 'number'
          ? { sleepStartMin: parsed.sleepStartMin }
          : {}),
        ...(typeof parsed.sleepEndMin === 'number' ? { sleepEndMin: parsed.sleepEndMin } : {}),
        ...(parsed.nightWakeSec === 30 ||
        parsed.nightWakeSec === 120 ||
        parsed.nightWakeSec === 300
          ? { nightWakeSec: parsed.nightWakeSec }
          : {}),
      };
      await this.saveSettings(merged);
    } catch {
      this.notice = { kind: 'err', text: 'El archivo JSON seleccionado no es válido.' };
    }
  }

  private openLandingProfile(event: Event) {
    event.preventDefault();
    const id = normalizeProfileId(this.landingInput);
    if (!id) {
      this.notice = {
        kind: 'err',
        text: 'Introduce un nombre de perfil válido (letras minúsculas, números, "-" o "_").',
      };
      return;
    }
    this.navigateTo(this.profileUrl(id));
  }

  private renderLanding() {
    const title = this.publicCfg.title ?? 'Clima Hogar';
    const maxProfiles = this.publicCfg.maxProfiles ?? DEFAULT_MAX_PROFILES;
    return html`
      <main class="landing">
        <h1>${title}</h1>
        <p>
          Accede a tu vivienda en <code>/user/[perfil]</code>. Cada perfil se crea automáticamente
          al guardar su configuración inicial (máximo ${maxProfiles} perfiles en el servidor, zona
          horaria UTC por defecto y editable).
        </p>
        ${this.invalidRoute
          ? html`<div class="banner err">
              Ruta no reconocida. Usa el formato <code>/user/nombre-perfil</code>.
            </div>`
          : nothing}
        ${this.notice
          ? html`<div class="banner ${this.notice.kind}">${this.notice.text}</div>`
          : nothing}
        <form @submit=${this.openLandingProfile}>
          <div class="field">
            <label for="profile-input">Nombre del perfil</label>
            <div class="field-inline">
              <input
                id="profile-input"
                type="text"
                placeholder="ej. casa, piso-madrid..."
                maxlength="48"
                .value=${this.landingInput}
                @input=${(e: Event) => {
                  this.landingInput = (e.target as HTMLInputElement).value;
                }}
                required
              />
              <button class="btn btn-ok" type="submit">Abrir</button>
            </div>
          </div>
        </form>
        ${this.recentProfiles.length
          ? html`
              <div class="recent-list">
                ${this.recentProfiles.map(
                  (id) => html`
                    <button
                      class="btn btn-sm"
                      type="button"
                      @click=${() => this.navigateTo(this.profileUrl(id))}
                    >
                      /user/${id}
                    </button>
                  `,
                )}
              </div>
            `
          : nothing}
      </main>
    `;
  }

  private renderHeader(view: RenderView) {
    const ew = view.header.earlyWake;
    return html`
      <header class="topbar">
        <div class="topbar-left">
          <span class="city-name">${view.header.cityName}</span>
          <span class="clock">${view.header.clockText}</span>
          <span class="date-tz">${view.header.dateText} · ${view.header.tzIana}</span>
          ${view.header.stale ? html`<span class="stale-badge">Datos antiguos</span>` : nothing}
        </div>
        <div class="topbar-right">
          ${ew.mode === 'trigger'
            ? html`<button
                class="btn btn-sm btn-amber"
                type="button"
                ?disabled=${this.busy}
                @click=${() => this.runAction('wake_early')}
              >
                ${ew.label}
              </button>`
            : ew.mode === 'active'
              ? html`<button
                  class="btn btn-sm btn-ok"
                  type="button"
                  ?disabled=${this.busy}
                  @click=${() => this.runAction('clear_early_wake')}
                >
                  ${ew.label}
                </button>`
              : nothing}
          <button
            class="profile-pill"
            type="button"
            title="Cambiar de perfil"
            @click=${() => this.navigateTo(this.rootUrl())}
          >
            <span class="dot ${this.loading || this.busy ? 'syncing' : ''}"></span>
            /user/${view.profile.id}
          </button>
          <button
            class="icon-btn ${this.screen === 'dashboard' && this.indoorFormOpen ? 'active' : ''}"
            type="button"
            title="Introducir temperatura y humedad interior"
            aria-label="Introducir temperatura y humedad interior"
            @click=${() => this.toggleManualIndoorForm()}
          >
            ${renderThermometerIcon()}
          </button>
          <button
            class="icon-btn ${this.screen === 'server' ? 'active' : ''}"
            type="button"
            title="Servidor"
            aria-label="Servidor"
            @click=${() => (this.screen = this.screen === 'server' ? 'dashboard' : 'server')}
          >
            ${renderCloudIcon()}
          </button>
          <button
            class="icon-btn ${this.screen === 'settings' ? 'active' : ''}"
            type="button"
            title="Ajustes"
            aria-label="Ajustes"
            @click=${() => (this.screen = this.screen === 'settings' ? 'dashboard' : 'settings')}
          >
            ${renderGearIcon()}
            ${this.dirtyDraft ? html`<span class="dirty-dot" aria-hidden="true"></span>` : nothing}
          </button>
          <button
            class="icon-btn"
            type="button"
            title="Actualizar"
            aria-label="Actualizar"
            ?disabled=${this.loading || this.busy}
            @click=${() => this.fetchView(true, false)}
          >
            ${renderRefreshIcon(this.loading)}
          </button>
        </div>
      </header>
    `;
  }

  private renderDashboard(view: RenderView) {
    const cur = view.current;
    const win = view.windows;
    const bl = view.blinds;
    const winBtnClass =
      win.tone === 'warn'
        ? 'btn-amber'
        : win.tone === 'alert'
          ? 'btn-alert'
          : win.tone === 'ok'
            ? 'btn-ok'
            : win.tone === 'info'
              ? 'btn-info'
              : '';
    const blBtnClass =
      bl.tone === 'warn'
        ? 'btn-amber'
        : bl.tone === 'alert'
          ? 'btn-alert'
          : bl.tone === 'ok'
            ? 'btn-ok'
            : '';
    const winHasWarning = win.tone === 'warn' || win.tone === 'alert';
    const blHasWarning = bl.tone === 'warn' || bl.tone === 'alert';

    const openForecast = () => {
      this.screen = 'forecast';
    };
    const onForecastKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openForecast();
      }
    };

    const ind = view.indoor;
    const exteriorCard = html`
      <section
        class="card current-card clickable-card"
        role="button"
        tabindex="0"
        title="Pulsa para ver la previsión"
        @click=${openForecast}
        @keydown=${onForecastKey}
      >
        ${cur.available
          ? html`
              ${renderWeatherIcon(cur.icon)}
              <div>
                ${ind.available ? html`<div class="panel-kicker">Exterior</div>` : nothing}
                <div class="temp-main ${tempClass(cur.tempC)}">${cur.tempC.toFixed(1)}°C</div>
                <div class="temp-sub">
                  Sens. ${Math.round(cur.apparentC)}° · Fachadas: ${cur.facadesText}
                </div>
                ${cur.todayMinC !== null && cur.todayMaxC !== null
                  ? html`<div class="temp-day">
                      Hoy ${Math.round(cur.todayMinC)}°/${Math.round(cur.todayMaxC)}° · Sol
                      ${cur.sunriseText}-${cur.sunsetText}
                    </div>`
                  : nothing}
              </div>
              <div class="current-right">
                <div class="current-desc">${cur.description}</div>
                <div class="current-meta">
                  ${cur.humidityPct}% · ${Math.round(cur.windKmh)} km/h
                </div>
                ${cur.airQuality.valid
                  ? html`<span class="aq-pill ${cur.airQuality.warning ? 'warn' : ''}">
                      AQI ${cur.airQuality.aqi} (${cur.airQuality.label}) · Polen
                      ${cur.airQuality.pollenMax}
                    </span>`
                  : nothing}
              </div>
            `
          : html`<div class="action-detail">Previsión meteorológica no disponible todavía.</div>`}
      </section>
    `;

    const indoorCard = ind.available
      ? html`
          <section class="card indoor-card ${ind.fresh ? '' : 'stale'}">
            ${renderIndoorIcon(ind.fresh)}
            <div>
              <div class="panel-kicker ${ind.fresh ? '' : 'stale'}">
                Interior${ind.source ? ` · ${ind.source}` : ''} · ${ind.ageText}${ind.fresh ? '' : ' (antiguo)'}
              </div>
              <div class="temp-main ${tempClass(ind.tempC ?? 21)}">
                ${(ind.tempC ?? 0).toFixed(1)}°C
              </div>
              <div class="temp-sub">
                ${ind.dewPointC !== null ? `Rocío ${ind.dewPointC.toFixed(1)}° · ` : ''}${ind.fresh
                  ? 'Activo en cálculos'
                  : 'Solo referencia (>45m)'}
              </div>
            </div>
            <div class="current-right">
              <div class="current-desc">${ind.humidityPct ?? 0}% HR</div>
              ${ind.co2Ppm !== null
                ? html`<span
                    class="aq-pill ${ind.co2Ppm >= 1400 ? 'alert' : ind.co2Ppm >= 1000 ? 'warn' : ''}"
                  >
                    CO₂ ${ind.co2Ppm} ppm (${ind.co2Label})
                  </span>`
                : html`<div class="current-meta">Sin sensor CO₂</div>`}
              <button
                class="btn btn-sm indoor-edit-btn"
                type="button"
                ?disabled=${this.busy}
                @click=${() => this.openManualIndoorForm()}
              >
                ${this.indoorFormOpen ? 'Editando...' : 'Actualizar'}
              </button>
            </div>
          </section>
        `
      : nothing;

    const canMutate = view.profile.exists || view.profileLimit.canCreate;
    const manualIndoorPanel = this.indoorFormOpen
      ? html`
          <section
            class="card indoor-form-card"
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === 'Escape') this.indoorFormOpen = false;
            }}
          >
            <div class="indoor-form-head">
              <div>
                <div class="panel-kicker">Lectura interior manual</div>
                <div class="indoor-form-hint">
                  Introduce la temperatura y humedad de tu termómetro/higrómetro. Se usa en los
                  cálculos de ventanas y persianas durante 45 min.
                </div>
              </div>
              <button
                class="btn btn-sm"
                type="button"
                aria-label="Cerrar formulario de lectura interior"
                @click=${() => (this.indoorFormOpen = false)}
              >
                ✕
              </button>
            </div>
            <form @submit=${this.submitManualIndoor}>
              <div class="form-grid">
                <div class="field">
                  <label for="manual-indoor-temp">Temperatura interior (°C)</label>
                  <input
                    id="manual-indoor-temp"
                    type="number"
                    inputmode="decimal"
                    step="0.1"
                    min="-20"
                    max="60"
                    placeholder="ej. 21.5"
                    required
                    .value=${this.manualTempInput}
                    @input=${(e: Event) => {
                      this.manualTempInput = (e.target as HTMLInputElement).value;
                    }}
                  />
                </div>
                <div class="field">
                  <label for="manual-indoor-hum">Humedad relativa (%)</label>
                  <input
                    id="manual-indoor-hum"
                    type="number"
                    inputmode="decimal"
                    step="0.1"
                    min="0"
                    max="100"
                    placeholder="ej. 50"
                    required
                    .value=${this.manualHumidityInput}
                    @input=${(e: Event) => {
                      this.manualHumidityInput = (e.target as HTMLInputElement).value;
                    }}
                  />
                </div>
              </div>
              <div class="indoor-form-actions">
                <button class="btn btn-ok" type="submit" ?disabled=${this.busy || !canMutate}>
                  Guardar lectura
                </button>
                <button
                  class="btn"
                  type="button"
                  ?disabled=${this.busy}
                  @click=${() => (this.indoorFormOpen = false)}
                >
                  Cancelar
                </button>
                ${ind.available
                  ? html`<button
                      class="btn btn-alert indoor-clear-btn"
                      type="button"
                      ?disabled=${this.busy}
                      @click=${() => this.clearManualIndoor()}
                    >
                      Borrar lectura
                    </button>`
                  : nothing}
              </div>
            </form>
          </section>
        `
      : !ind.available
        ? html`
            <div class="indoor-cta-bar">
              <div class="indoor-cta-copy">
                ${renderThermometerIcon()}
                <span>
                  Sin sensor interior conectado. Puedes introducir temperatura y humedad a mano
                  puntualmente.
                </span>
              </div>
              <button
                class="btn btn-sm btn-info"
                type="button"
                ?disabled=${this.busy || !canMutate}
                @click=${() => this.openManualIndoorForm()}
              >
                Introducir Tª / HR
              </button>
            </div>
          `
        : nothing;

    return html`
      ${ind.available ? html`<div class="current-split">${exteriorCard}${indoorCard}</div>` : exteriorCard}
      ${manualIndoorPanel}

      <div class="grid-two">
        <article class="action-card tone-${win.tone}">
          <div class="action-head">
            <span>VENTANAS</span>
            <span class="status-tag">${win.statusLabel}</span>
          </div>
          <div class="action-body">
            <div class="blinds-row">
              ${renderWindowIcon(win.isOpen, win.tone)}
              <div class="blinds-copy">
                <div class="action-headline tone-${win.tone}">
                  <span class="headline-row">
                    ${winHasWarning ? renderWarningIcon() : nothing}
                    <span>${win.headline}</span>
                  </span>
                </div>
                <div class="action-detail" style="text-align:left">${win.detail}</div>
              </div>
            </div>
            <div class="progress-track" title="${win.ventilatedTodayMin}/${win.ventTargetMin} min">
              <div
                class="progress-fill ${win.tone === 'warn' ? 'warn' : win.tone === 'alert' ? 'alert' : ''}"
                style="width: ${win.progressPct}%"
              ></div>
            </div>
            <button
              class="btn btn-block ${winBtnClass}"
              type="button"
              ?disabled=${this.busy || (!view.profile.exists && !view.profileLimit.canCreate)}
              @click=${() => this.runAction('toggle_windows')}
            >
              ${win.buttonLabel}
            </button>
          </div>
        </article>

        <article class="action-card tone-${bl.tone}">
          <div class="action-head">
            <span>PERSIANAS</span>
            <span class="status-tag">${bl.statusLabel}</span>
          </div>
          <div class="action-body">
            <div class="blinds-row">
              ${renderBlindsIcon(bl.recommendedClosed, bl.tone)}
              <div class="blinds-copy">
                <div class="action-headline tone-${bl.tone}">
                  <span class="headline-row">
                    ${blHasWarning ? renderWarningIcon() : nothing}
                    <span>${bl.headline}</span>
                  </span>
                </div>
                <div class="action-detail" style="text-align:left">${bl.reason}</div>
              </div>
            </div>
            ${bl.facades.length > 1 || bl.facades.some((f) => f.count > 1)
              ? html`<div class="facade-toggles">
                  ${bl.facades.map((f) => {
                    const synced = f.isClosed === f.close;
                    const cls = synced
                      ? 'synced'
                      : f.close
                        ? f.kind === 'cold'
                          ? 'need-cold'
                          : 'need-hot'
                        : 'need-open';
                    const stateText = f.isClosed ? 'Cerradas' : 'Abiertas';
                    const actionText = synced ? 'OK' : f.close ? 'Cerrar' : 'Abrir';
                    return html`<button
                      type="button"
                      class="facade-toggle-btn ${cls}"
                      title="${f.name}: ${f.reason}. Pulsa para marcar como ${f.isClosed ? 'abiertas' : 'cerradas'}."
                      ?disabled=${this.busy || (!view.profile.exists && !view.profileLimit.canCreate)}
                      @click=${() => this.runAction('toggle_blinds_facade', { facadeBit: f.bitIndex })}
                    >
                      <span class="facade-toggle-left">
                        <strong>${f.count > 1 ? `${f.count}× ` : ''}${f.name}</strong>
                        <span class="facade-toggle-state">${stateText}</span>
                      </span>
                      <span class="facade-toggle-badge">${synced ? '✓ ' : '→ '}${actionText}</span>
                    </button>`;
                  })}
                </div>`
              : nothing}
            <div class="action-detail">${bl.nextChangeText}</div>
            <button
              class="btn btn-block ${blBtnClass}"
              type="button"
              ?disabled=${this.busy || (!view.profile.exists && !view.profileLimit.canCreate)}
              @click=${() =>
                this.runAction(bl.buttonLabel === 'Aplicar sugerencia' ? 'sync_blinds' : 'toggle_blinds')}
            >
              ${bl.buttonLabel}
            </button>
          </div>
        </article>
      </div>

      <section
        class="card chart-card clickable-card"
        role="button"
        tabindex="0"
        title="Pulsa para ver la previsión"
        @click=${openForecast}
        @keydown=${onForecastKey}
      >
        <h2>
          <span>Previsión 24h</span>
          <span class="chart-legend">
            <span class="legend-item">
              <span class="legend-swatch" style="background: rgba(34,197,94,0.45)"></span>Ventilar
            </span>
            <span class="legend-item">
              <span class="legend-swatch" style="background: rgba(245,158,11,0.45)"></span>Cerrar persiana (calor)
            </span>
            <span class="legend-item">
              <span class="legend-swatch" style="background: rgba(96,165,250,0.4)"></span>Cerrar persiana (frío)
            </span>
            <span class="legend-item">
              <span class="legend-swatch" style="background: repeating-linear-gradient(45deg, #1e293b, #1e293b 2px, #475569 2px, #475569 4px)"></span>Sin dato (pasado)
            </span>
          </span>
        </h2>
        ${renderTemperatureChart(view.chart)}
      </section>
    `;
  }

  private renderForecast(view: RenderView) {
    const fc = view.forecast;
    return html`
      <div class="view-bar">
        <span class="view-title">Previsión · ${view.header.cityName}</span>
        <button class="btn btn-sm" type="button" @click=${() => (this.screen = 'dashboard')}>
          ← Volver
        </button>
      </div>
      <section class="forecast-list">
        ${fc.rows.length
          ? fc.rows.map(
              (row) => html`
                <div class="forecast-row">
                  <span class="forecast-hm">${row.hm}</span>
                  <span class="forecast-temp ${tempClass(row.tempC)}"
                    >${row.tempC.toFixed(1)}°</span
                  >
                  <span class="forecast-desc">${row.description}</span>
                  <span class="forecast-meta ${row.metaTone}">${row.metaText}</span>
                  <span class="forecast-badge ${row.blindsClose ? 'close' : 'open'}"
                    >${row.blindsLabel}</span
                  >
                </div>
              `,
            )
          : html`<div class="card action-detail">Sin previsión disponible todavía.</div>`}
      </section>
      <section class="card summary-lines">
        <div>${fc.todayLine}</div>
        <div class="accent">${fc.tomorrowLine}</div>
        <div class="muted">${fc.houseLine}</div>
      </section>
    `;
  }

  private renderServerInfo(view: RenderView) {
    const apiBase = this.context.client.apiBase.replace(/\/$/, '');
    const guitionJsonUrl = `${globalThis.location.origin}${apiBase}/product/profiles/${encodeURIComponent(view.profile.id)}/view`;
    const indoorPostUrl = `${globalThis.location.origin}${apiBase}/product/profiles/${encodeURIComponent(view.profile.id)}/indoor`;
    return html`
      <div class="view-bar">
        <span class="view-title">Servidor</span>
        <button class="btn btn-sm" type="button" @click=${() => (this.screen = 'dashboard')}>
          ← Volver
        </button>
      </div>
      <section class="card summary-lines">
        <div>
          <strong>Perfil:</strong> <code>/user/${view.profile.id}</code>
          (${view.profile.exists ? 'guardado en servidor' : 'pendiente de guardar'})
        </div>
        <div>
          <strong>Zona horaria:</strong> ${view.header.tzIana} ·
          <strong>Perfiles en servidor:</strong> ${view.profileLimit.count}/${view.profileLimit.max}
        </div>
        <div class="guition-box" style="margin-top:0.5rem">
          Endpoint JSON compartido (Web + Guition):<br />
          <code>${guitionJsonUrl}</code><br /><br />
          Endpoint sensor interior (<code>POST</code> JSON):<br />
          <code>${indoorPostUrl}</code><br />
          <code>{"tempC": 21.5, "humidityPct": 48, "co2Ppm": 720}</code>
        </div>
        <div class="settings-footer">
          <button
            class="btn btn-amber"
            type="button"
            ?disabled=${this.busy || (!view.profile.exists && !view.profileLimit.canCreate)}
            @click=${() => this.runAction('reset_today_vent')}
          >
            Reiniciar ventilación hoy
          </button>
          <button class="btn" type="button" @click=${() => this.navigateTo(this.rootUrl())}>
            Cambiar de perfil
          </button>
        </div>
      </section>
    `;
  }

  private renderSettings(view: RenderView) {
    const d = this.draft ?? view.settings;
    const canSave = view.profile.exists || view.profileLimit.canCreate;
    const apiBase = this.context.client.apiBase.replace(/\/$/, '');
    const guitionJsonUrl = `${globalThis.location.origin}${apiBase}/product/profiles/${encodeURIComponent(view.profile.id)}/view`;

    return html`
      <div class="view-bar">
        <span class="view-title">Ajustes</span>
        <button class="btn btn-sm" type="button" @click=${() => (this.screen = 'dashboard')}>
          ← Volver
        </button>
      </div>
      <div class="subtabs">
        <button
          class="nav-btn ${this.settingsTab === 'house' ? 'active' : ''}"
          type="button"
          @click=${() => (this.settingsTab = 'house')}
        >
          Casa
        </button>
        <button
          class="nav-btn ${this.settingsTab === 'schedule' ? 'active' : ''}"
          type="button"
          @click=${() => (this.settingsTab = 'schedule')}
        >
          Horario
        </button>
        <button
          class="nav-btn ${this.settingsTab === 'thresholds' ? 'active' : ''}"
          type="button"
          @click=${() => (this.settingsTab = 'thresholds')}
        >
          Umbrales
        </button>
        <button
          class="nav-btn ${this.settingsTab === 'display' ? 'active' : ''}"
          type="button"
          @click=${() => (this.settingsTab = 'display')}
        >
          Pantalla
        </button>
      </div>

      <section class="card">
        ${this.settingsTab === 'house'
          ? html`
              <div class="form-grid">
                <div class="field full">
                  <label for="city-search">Buscar ciudad o municipio (Open-Meteo)</label>
                  <div class="field-inline">
                    <input
                      id="city-search"
                      type="text"
                      placeholder="Buscar ciudad..."
                      .value=${this.cityQuery}
                      @input=${(e: Event) => (this.cityQuery = (e.target as HTMLInputElement).value)}
                      @keydown=${(e: KeyboardEvent) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void this.searchCity();
                        }
                      }}
                    />
                    <button
                      class="btn btn-info"
                      type="button"
                      ?disabled=${this.searchingCity}
                      @click=${() => this.searchCity()}
                    >
                      ${this.searchingCity ? '...' : 'Buscar'}
                    </button>
                  </div>
                  ${this.cityResults.length
                    ? html`<div class="search-results">
                        ${this.cityResults.map(
                          (item) => html`
                            <button
                              class="search-item"
                              type="button"
                              @click=${() => {
                                this.updateDraft({
                                  cityName: item.name,
                                  latitude: item.latitude,
                                  longitude: item.longitude,
                                  tzIana: item.tzIana,
                                  tzPosix: item.tzPosix,
                                });
                                this.cityResults = [];
                                this.notice = {
                                  kind: 'info',
                                  text: `Seleccionado ${item.name} (${item.tzIana}). Puedes editar la zona horaria y pulsar Guardar.`,
                                };
                              }}
                            >
                              ${item.name}${item.admin1 ? `, ${item.admin1}` : ''}
                              (${item.countryCode}) · ${item.tzIana}
                            </button>
                          `,
                        )}
                      </div>`
                    : nothing}
                </div>

                <div class="field">
                  <label for="city-preset">Ciudades predefinidas</label>
                  <select
                    id="city-preset"
                    @change=${(e: Event) => {
                      const name = (e.target as HTMLSelectElement).value;
                      const found = CITY_PRESETS.find((c) => c.name === name);
                      if (found) {
                        this.updateDraft({
                          cityName: found.name,
                          latitude: found.latitude,
                          longitude: found.longitude,
                          tzIana: found.tzIana,
                          tzPosix: found.tzPosix,
                        });
                      }
                    }}
                  >
                    <option value="">-- Elegir ciudad --</option>
                    ${CITY_PRESETS.map(
                      (c) =>
                        html`<option value=${c.name} ?selected=${d.cityName === c.name}>
                          ${c.name}
                        </option>`,
                    )}
                  </select>
                </div>

                <div class="field">
                  <label for="city-name">Ciudad</label>
                  <input
                    id="city-name"
                    type="text"
                    maxlength="31"
                    .value=${d.cityName}
                    @input=${(e: Event) =>
                      this.updateDraft({ cityName: (e.target as HTMLInputElement).value })}
                  />
                </div>

                <div class="field">
                  <label for="lat-input">Latitud</label>
                  <input
                    id="lat-input"
                    type="number"
                    step="0.0001"
                    .value=${String(d.latitude)}
                    @input=${(e: Event) => {
                      const val = Number.parseFloat((e.target as HTMLInputElement).value);
                      if (Number.isFinite(val)) this.updateDraft({ latitude: val });
                    }}
                  />
                </div>

                <div class="field">
                  <label for="lon-input">Longitud</label>
                  <input
                    id="lon-input"
                    type="number"
                    step="0.0001"
                    .value=${String(d.longitude)}
                    @input=${(e: Event) => {
                      const val = Number.parseFloat((e.target as HTMLInputElement).value);
                      if (Number.isFinite(val)) this.updateDraft({ longitude: val });
                    }}
                  />
                </div>

                <div class="field">
                  <label for="tz-preset">Zona horaria común (UTC por defecto)</label>
                  <select
                    id="tz-preset"
                    @change=${(e: Event) => {
                      const tz = (e.target as HTMLSelectElement).value;
                      if (tz) this.updateDraft({ tzIana: tz, tzPosix: resolveTzPosix(tz, 'UTC0') });
                    }}
                  >
                    <option value="">-- Personalizada --</option>
                    ${COMMON_TIMEZONES.map(
                      (tz) =>
                        html`<option value=${tz} ?selected=${d.tzIana === tz}>${tz}</option>`,
                    )}
                  </select>
                </div>

                <div class="field">
                  <label for="tz-input">Zona IANA editable</label>
                  <input
                    id="tz-input"
                    type="text"
                    placeholder="UTC o Europe/Madrid"
                    .value=${d.tzIana}
                    @input=${(e: Event) => {
                      const tz = (e.target as HTMLInputElement).value.trim();
                      this.updateDraft({ tzIana: tz, tzPosix: resolveTzPosix(tz, 'UTC0') });
                    }}
                  />
                </div>

                <div class="field full">
                  <label>
                    Fachadas y nº de ventanas (${countFacades(d.facadeMask)}/${MAX_FACADES} ·
                    ${formatFacadeMaskEs(d.facadeMask, d.facadeCounts)})
                  </label>
                  <div class="facade-grid">
                    ${FACADE_NAMES_ES.map(
                      (name, idx) => html`
                        <button
                          class="facade-btn ${(d.facadeMask & (1 << idx)) !== 0 ? 'on' : ''}"
                          type="button"
                          @click=${() => this.toggleFacade(idx)}
                        >
                          ${name}
                        </button>
                      `,
                    )}
                  </div>
                  ${(() => {
                    const counts = normalizeFacadeCounts(d.facadeMask, d.facadeCounts);
                    const shading = normalizeFacadeShading(d.facadeShading);
                    const shadeLabels = ['Despejada', 'Normal', 'Sombreada'] as const;
                    const active = FACADE_NAMES_ES.map((name, idx) => ({
                      name,
                      idx,
                      count: counts[idx] ?? 0,
                      shade: shading[idx] ?? 1,
                    })).filter((item) => (d.facadeMask & (1 << item.idx)) !== 0 && item.count > 0);
                    if (!active.length) return nothing;
                    return html`<div class="facade-counts-row">
                      ${active.map(
                        (item) => html`<div class="facade-count-chip">
                          <span class="facade-count-name">${item.name}</span>
                          <button
                            class="facade-step-btn"
                            type="button"
                            aria-label="Menos ventanas en ${item.name}"
                            ?disabled=${item.count <= 1}
                            @click=${() => this.adjustFacadeCount(item.idx, -1)}
                          >
                            −
                          </button>
                          <span class="facade-count-val">${item.count}</span>
                          <button
                            class="facade-step-btn"
                            type="button"
                            aria-label="Más ventanas en ${item.name}"
                            ?disabled=${item.count >= 20}
                            @click=${() => this.adjustFacadeCount(item.idx, 1)}
                          >
                            +
                          </button>
                          <button
                            class="facade-shade-btn"
                            type="button"
                            title="Sombra / voladizo en ${item.name} (pulsa para cambiar)"
                            @click=${() => this.cycleFacadeShading(item.idx)}
                          >
                            ${shadeLabels[item.shade] ?? 'Normal'}
                          </button>
                        </div>`,
                      )}
                    </div>`;
                  })()}
                </div>

                <div class="field">
                  <label for="daylight-select">Prioridad de luz natural</label>
                  <select
                    id="daylight-select"
                    .value=${String(d.daylightPriority)}
                    @change=${(e: Event) =>
                      this.updateDraft({
                        daylightPriority: Number.parseInt((e.target as HTMLSelectElement).value, 10),
                      })}
                  >
                    <option value="0" ?selected=${d.daylightPriority === 0}>Alta (más luz)</option>
                    <option value="1" ?selected=${d.daylightPriority === 1}>Media</option>
                    <option value="2" ?selected=${d.daylightPriority === 2}>Ahorro térmico</option>
                  </select>
                </div>

                <div class="field">
                  <label for="insul-select">Aislamiento de la casa</label>
                  <select
                    id="insul-select"
                    .value=${String(d.insulation)}
                    @change=${(e: Event) =>
                      this.updateDraft({
                        insulation: Number.parseInt((e.target as HTMLSelectElement).value, 10),
                      })}
                  >
                    <option value="0" ?selected=${d.insulation === 0}>Sencillo</option>
                    <option value="1" ?selected=${d.insulation === 1}>Doble</option>
                    <option value="2" ?selected=${d.insulation === 2}>Alto</option>
                  </select>
                </div>

                <div class="field">
                  <label for="hvac-select">Climatización verano</label>
                  <select
                    id="hvac-select"
                    .value=${d.hvacMode}
                    @change=${(e: Event) => {
                      const v = (e.target as HTMLSelectElement).value;
                      this.updateDraft({ hvacMode: v === 'ac' ? 'ac' : 'free' });
                    }}
                  >
                    <option value="free" ?selected=${d.hvacMode === 'free'}>
                      Sin A/C (confort adaptativo)
                    </option>
                    <option value="ac" ?selected=${d.hvacMode === 'ac'}>
                      Con aire acondicionado
                    </option>
                  </select>
                </div>
              </div>
            `
          : this.settingsTab === 'schedule'
            ? html`
                <div class="form-grid">
                  <div class="field">
                    <label for="v-start">L-V ventilar desde</label>
                    <input
                      id="v-start"
                      type="time"
                      .value=${minutesToTime(d.ventStartMin)}
                      @change=${(e: Event) =>
                        this.updateDraft({
                          ventStartMin: timeToMinutes(
                            (e.target as HTMLInputElement).value,
                            d.ventStartMin,
                          ),
                        })}
                    />
                  </div>
                  <div class="field">
                    <label for="v-end">L-V ventilar hasta</label>
                    <input
                      id="v-end"
                      type="time"
                      .value=${minutesToTime(d.ventEndMin)}
                      @change=${(e: Event) =>
                        this.updateDraft({
                          ventEndMin: timeToMinutes(
                            (e.target as HTMLInputElement).value,
                            d.ventEndMin,
                          ),
                        })}
                    />
                  </div>
                  <div class="field">
                    <label for="wv-start">S-D ventilar desde</label>
                    <input
                      id="wv-start"
                      type="time"
                      .value=${minutesToTime(d.weekendVentStartMin)}
                      @change=${(e: Event) =>
                        this.updateDraft({
                          weekendVentStartMin: timeToMinutes(
                            (e.target as HTMLInputElement).value,
                            d.weekendVentStartMin,
                          ),
                        })}
                    />
                  </div>
                  <div class="field">
                    <label for="wv-end">S-D ventilar hasta</label>
                    <input
                      id="wv-end"
                      type="time"
                      .value=${minutesToTime(d.weekendVentEndMin)}
                      @change=${(e: Event) =>
                        this.updateDraft({
                          weekendVentEndMin: timeToMinutes(
                            (e.target as HTMLInputElement).value,
                            d.weekendVentEndMin,
                          ),
                        })}
                    />
                  </div>
                  <div class="field">
                    <label for="v-target">Objetivo diario (5-60 min · 8m frío / 10m ola calor)</label>
                    <input
                      id="v-target"
                      type="number"
                      min="5"
                      max="60"
                      step="1"
                      .value=${String(d.ventTargetMin)}
                      @input=${(e: Event) =>
                        this.updateDraft({
                          ventTargetMin: Number.parseInt((e.target as HTMLInputElement).value, 10) || 30,
                        })}
                    />
                  </div>
                  <div class="field">
                    <label>Estrategia de ventilación</label>
                    <label class="check-row">
                      <input
                        type="checkbox"
                        .checked=${d.ventSplitEnabled}
                        @change=${(e: Event) =>
                          this.updateDraft({
                            ventSplitEnabled: (e.target as HTMLInputElement).checked,
                          })}
                      />
                      Dividir en 2 pulsos (mañana y tarde)
                    </label>
                  </div>
                  <div class="field">
                    <label for="fc-max">Refresco nocturno verano (&lt;= °C)</label>
                    <div class="field-inline">
                      <input
                        type="checkbox"
                        .checked=${d.freeCoolingEnabled}
                        @change=${(e: Event) =>
                          this.updateDraft({
                            freeCoolingEnabled: (e.target as HTMLInputElement).checked,
                          })}
                      />
                      <input
                        id="fc-max"
                        type="number"
                        min="18"
                        max="25"
                        ?disabled=${!d.freeCoolingEnabled}
                        .value=${String(d.freeCoolingMaxC)}
                        @input=${(e: Event) =>
                          this.updateDraft({
                            freeCoolingMaxC:
                              Number.parseInt((e.target as HTMLInputElement).value, 10) || 22,
                          })}
                      />
                    </div>
                  </div>
                </div>
              `
            : this.settingsTab === 'thresholds'
              ? html`
                  <div class="form-grid">
                    <div class="field">
                      <label for="t-comf">Confort invierno (18-24 °C)</label>
                      <input
                        id="t-comf"
                        type="number"
                        min="18"
                        max="24"
                        .value=${String(d.comfortTargetC)}
                        @input=${(e: Event) =>
                          this.updateDraft({
                            comfortTargetC:
                              Number.parseInt((e.target as HTMLInputElement).value, 10) || 21,
                          })}
                      />
                    </div>
                    <div class="field">
                      <label for="t-scomf">Confort verano (20-28 °C)</label>
                      <input
                        id="t-scomf"
                        type="number"
                        min="20"
                        max="28"
                        .value=${String(d.summerComfortTargetC)}
                        @input=${(e: Event) =>
                          this.updateDraft({
                            summerComfortTargetC:
                              Number.parseInt((e.target as HTMLInputElement).value, 10) || 24,
                          })}
                      />
                    </div>
                    <div class="field">
                      <label for="b-ncold">Cerrar noche frío &lt;= (0-18 °C)</label>
                      <input
                        id="b-ncold"
                        type="number"
                        min="0"
                        max="18"
                        .value=${String(d.blindsNightColdC)}
                        @input=${(e: Event) =>
                          this.updateDraft({
                            blindsNightColdC:
                              Number.parseInt((e.target as HTMLInputElement).value, 10) || 0,
                          })}
                      />
                    </div>
                    <div class="field">
                      <label for="b-dcold">Cerrar día frío &lt;= (-6 = OFF)</label>
                      <input
                        id="b-dcold"
                        type="number"
                        min=${String(DAY_COLD_OFF)}
                        max="10"
                        .value=${String(d.blindsDayColdC)}
                        @input=${(e: Event) => {
                          const v = Number.parseInt((e.target as HTMLInputElement).value, 10);
                          if (Number.isFinite(v)) this.updateDraft({ blindsDayColdC: v });
                        }}
                      />
                    </div>
                    <div class="field">
                      <label for="b-dhot">Cerrar día calor &gt;= (24-36 °C)</label>
                      <input
                        id="b-dhot"
                        type="number"
                        min="24"
                        max="36"
                        .value=${String(d.blindsDayHotC)}
                        @input=${(e: Event) =>
                          this.updateDraft({
                            blindsDayHotC:
                              Number.parseInt((e.target as HTMLInputElement).value, 10) || 29,
                          })}
                      />
                    </div>
                    <div class="field">
                      <label for="w-sens">Sensibilidad lluvia y viento</label>
                      <select
                        id="w-sens"
                        .value=${String(d.weatherSensitivity)}
                        @change=${(e: Event) =>
                          this.updateDraft({
                            weatherSensitivity: Number.parseInt(
                              (e.target as HTMLSelectElement).value,
                              10,
                            ),
                          })}
                      >
                        <option value="0" ?selected=${d.weatherSensitivity === 0}>Baja</option>
                        <option value="1" ?selected=${d.weatherSensitivity === 1}>Media</option>
                        <option value="2" ?selected=${d.weatherSensitivity === 2}>Alta</option>
                      </select>
                    </div>
                    <div class="field">
                      <label>Alertas ambientales</label>
                      <label class="check-row">
                        <input
                          type="checkbox"
                          .checked=${d.airQualityEnabled}
                          @change=${(e: Event) =>
                            this.updateDraft({
                              airQualityEnabled: (e.target as HTMLInputElement).checked,
                            })}
                        />
                        Calidad del aire (AQI)
                      </label>
                      <label class="check-row">
                        <input
                          type="checkbox"
                          .checked=${d.pollenAlertEnabled}
                          @change=${(e: Event) =>
                            this.updateDraft({
                              pollenAlertEnabled: (e.target as HTMLInputElement).checked,
                            })}
                        />
                        Alerta de polen
                      </label>
                    </div>
                  </div>
                `
              : html`
                  <div class="form-grid">
                    <div class="field full">
                      <label class="check-row">
                        <input
                          type="checkbox"
                          .checked=${d.nightSleepEnabled}
                          @change=${(e: Event) =>
                            this.updateDraft({
                              nightSleepEnabled: (e.target as HTMLInputElement).checked,
                            })}
                        />
                        Apagado nocturno de pantalla (Guition)
                      </label>
                    </div>
                    <div class="field">
                      <label for="s-start">Apagar a las</label>
                      <input
                        id="s-start"
                        type="time"
                        .value=${minutesToTime(d.sleepStartMin)}
                        @change=${(e: Event) =>
                          this.updateDraft({
                            sleepStartMin: timeToMinutes(
                              (e.target as HTMLInputElement).value,
                              d.sleepStartMin,
                            ),
                          })}
                      />
                    </div>
                    <div class="field">
                      <label for="s-end">Encender a las</label>
                      <input
                        id="s-end"
                        type="time"
                        .value=${minutesToTime(d.sleepEndMin)}
                        @change=${(e: Event) =>
                          this.updateDraft({
                            sleepEndMin: timeToMinutes(
                              (e.target as HTMLInputElement).value,
                              d.sleepEndMin,
                            ),
                          })}
                      />
                    </div>
                    <div class="field">
                      <label for="n-wake">Duración al tocar de noche</label>
                      <select
                        id="n-wake"
                        .value=${String(d.nightWakeSec)}
                        @change=${(e: Event) => {
                          const v = Number.parseInt((e.target as HTMLSelectElement).value, 10);
                          this.updateDraft({
                            nightWakeSec: v === 120 || v === 300 ? v : 30,
                          });
                        }}
                      >
                        <option value="30" ?selected=${d.nightWakeSec === 30}>30 segundos</option>
                        <option value="120" ?selected=${d.nightWakeSec === 120}>2 minutos</option>
                        <option value="300" ?selected=${d.nightWakeSec === 300}>5 minutos</option>
                      </select>
                    </div>
                    <div class="field" style="justify-content:flex-end">
                      <button
                        class="btn btn-amber"
                        type="button"
                        ?disabled=${this.busy || !canSave}
                        @click=${() => this.runAction('reset_today_vent')}
                      >
                        Reiniciar ventilación hoy
                      </button>
                    </div>
                  </div>
                `}

        <div class="settings-footer">
          <button
            class="btn btn-ok"
            type="button"
            ?disabled=${this.busy || !canSave}
            @click=${() => this.saveSettings()}
          >
            ${view.profile.exists ? 'Guardar configuración' : 'Crear perfil y guardar'}
          </button>
          <button
            class="btn"
            type="button"
            ?disabled=${this.busy || !canSave}
            @click=${() => this.runAction('reset_defaults')}
          >
            Restaurar defecto
          </button>
          <button class="btn" type="button" @click=${() => this.exportConfigJson()}>
            Exportar JSON
          </button>
          <button
            class="btn"
            type="button"
            ?disabled=${this.busy || !canSave}
            @click=${() =>
              (this.renderRoot.querySelector('#import-json-file') as HTMLInputElement | null)?.click()}
          >
            Importar JSON
          </button>
          <input
            id="import-json-file"
            type="file"
            accept=".json"
            style="display:none"
            @change=${this.importConfigJson}
          />
        </div>

        <div class="guition-box">
          Endpoint JSON compartido (Web + Guition): <code>${guitionJsonUrl}</code><br />
          Perfiles creados en el servidor: <strong>${view.profileLimit.count}/${view.profileLimit.max}</strong>
        </div>
      </section>
    `;
  }

  override render() {
    if (!this.profileId) return this.renderLanding();

    if (!this.view) {
      return html`
        <main class="shell">
          ${this.notice
            ? html`<div class="banner ${this.notice.kind}">${this.notice.text}</div>`
            : html`<div class="card action-detail">Cargando perfil /user/${this.profileId}...</div>`}
        </main>
      `;
    }

    const view = this.view;
    return html`
      <main class="shell">
        ${this.renderHeader(view)}

        ${!view.profile.exists && !view.profileLimit.canCreate
          ? html`
              <div class="banner err">
                <span>
                  Límite máximo alcanzado (${view.profileLimit.count}/${view.profileLimit.max}
                  perfiles). No se pueden crear perfiles nuevos en el servidor.
                </span>
                <div class="banner-actions">
                  <button
                    class="btn btn-sm"
                    type="button"
                    @click=${() => this.navigateTo(this.rootUrl())}
                  >
                    Volver
                  </button>
                </div>
              </div>
            `
          : !view.profile.exists
            ? html`
                <div class="banner info">
                  <span>
                    Perfil nuevo <strong>/user/${view.profile.id}</strong> (${view.profileLimit.count}/${view.profileLimit.max}).
                    Configúralo o guarda los valores por defecto (zona UTC) para crearlo en el servidor.
                  </span>
                  <div class="banner-actions">
                    <button
                      class="btn btn-sm btn-ok"
                      type="button"
                      ?disabled=${this.busy}
                      @click=${() => this.saveSettings()}
                    >
                      Crear con defecto
                    </button>
                    <button
                      class="btn btn-sm btn-info"
                      type="button"
                      @click=${() => (this.screen = 'settings')}
                    >
                      Configurar
                    </button>
                  </div>
                </div>
              `
            : nothing}

        ${this.notice
          ? html`<div class="banner ${this.notice.kind}">${this.notice.text}</div>`
          : nothing}

        ${this.screen === 'dashboard'
          ? this.renderDashboard(view)
          : this.screen === 'forecast'
            ? this.renderForecast(view)
            : this.screen === 'server'
              ? this.renderServerInfo(view)
              : this.renderSettings(view)}
      </main>
    `;
  }
}

if (!customElements.get('home-climate-app')) {
  customElements.define('home-climate-app', HomeClimateApp);
}

export const mountProduct: ProductFrontend = (context) => {
  const element = document.createElement('home-climate-app') as HomeClimateApp;
  element.context = context;
  return element;
};
