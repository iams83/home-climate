import { z } from 'zod';
import {
  clampClimateSettings,
  climateSettingsSchema,
  defaultClimateSettings,
  defaultHomeState,
  homeStateSchema,
  profileIdSchema,
  type ClimateSettings,
  type HomeState,
} from '@project/contracts';
import { ProductHttpError, type FileStore } from '@web-template-project/extension-api/backend';
import { normalizeTimeZone } from './timezone.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const indexKey = 'profiles/_index.json';
const configKey = (id: string) => `profiles/${id}/config.json`;
const stateKey = (id: string) => `profiles/${id}/state.json`;

const indexSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    profiles: z.array(profileIdSchema).default([]),
  })
  .strict();

export type LoadedProfile = {
  id: string;
  exists: boolean;
  settings: ClimateSettings;
  state: HomeState;
  profileCount: number;
  maxProfiles: number;
};

export class ProfileStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private files: FileStore,
    readonly maxProfiles: number,
  ) {}

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async readJson(key: string): Promise<unknown | undefined> {
    const raw = await this.files.get(key);
    if (!raw) return undefined;
    try {
      return JSON.parse(decoder.decode(raw));
    } catch {
      return undefined;
    }
  }

  private async writeJson(key: string, value: unknown): Promise<void> {
    await this.files.put(key, encoder.encode(JSON.stringify(value, null, 2) + '\n'));
  }

  private async readIndex(): Promise<string[]> {
    const raw = await this.readJson(indexKey);
    const parsed = indexSchema.safeParse(raw);
    if (!parsed.success) return [];
    return [...new Set(parsed.data.profiles)];
  }

  private async writeIndex(profiles: string[]): Promise<void> {
    await this.writeJson(indexKey, { schemaVersion: 1, profiles: [...new Set(profiles)] });
  }

  private parseSettings(raw: unknown): ClimateSettings {
    const parsed = climateSettingsSchema.safeParse(raw);
    const base = parsed.success ? parsed.data : defaultClimateSettings();
    const clamped = clampClimateSettings(base);
    clamped.tzIana = normalizeTimeZone(clamped.tzIana);
    return clamped;
  }

  private parseState(raw: unknown): HomeState {
    const parsed = homeStateSchema.safeParse(raw);
    return parsed.success ? parsed.data : defaultHomeState();
  }

  async load(id: string): Promise<LoadedProfile> {
    const [index, rawConfig, rawState] = await Promise.all([
      this.readIndex(),
      this.readJson(configKey(id)),
      this.readJson(stateKey(id)),
    ]);
    const exists = rawConfig !== undefined;
    const count = exists && !index.includes(id) ? index.length + 1 : index.length;
    return {
      id,
      exists,
      settings: exists ? this.parseSettings(rawConfig) : defaultClimateSettings(),
      state: rawState !== undefined ? this.parseState(rawState) : defaultHomeState(),
      profileCount: count,
      maxProfiles: this.maxProfiles,
    };
  }

  async saveConfig(
    id: string,
    updater: (current: { exists: boolean; settings: ClimateSettings; state: HomeState }) => {
      settings: ClimateSettings;
      state: HomeState;
    },
    nowSec: number,
  ): Promise<LoadedProfile> {
    return this.serialize(async () => {
      const index = await this.readIndex();
      const rawConfig = await this.readJson(configKey(id));
      const rawState = await this.readJson(stateKey(id));
      const exists = rawConfig !== undefined;

      if (!exists && !index.includes(id) && index.length >= this.maxProfiles) {
        throw new ProductHttpError(403, 'PROFILE_LIMIT_REACHED');
      }

      const currentSettings = exists ? this.parseSettings(rawConfig) : defaultClimateSettings();
      const currentState = rawState !== undefined ? this.parseState(rawState) : defaultHomeState();
      const next = updater({ exists, settings: currentSettings, state: currentState });

      const cleanSettings = clampClimateSettings({
        ...next.settings,
        tzIana: normalizeTimeZone(next.settings.tzIana),
        updatedAt: nowSec,
      });
      const cleanState: HomeState = {
        ...next.state,
        schemaVersion: 1,
        updatedAt: exists ? next.state.updatedAt : nowSec,
      };

      await this.writeJson(configKey(id), cleanSettings);
      if (!exists || rawState === undefined || cleanState.updatedAt !== currentState.updatedAt || cleanState.lastBlindsClosed !== currentState.lastBlindsClosed) {
        cleanState.updatedAt = nowSec;
        await this.writeJson(stateKey(id), cleanState);
      }

      let nextIndex = index;
      if (!index.includes(id)) {
        nextIndex = [...index, id];
        await this.writeIndex(nextIndex);
      }

      return {
        id,
        exists: true,
        settings: cleanSettings,
        state: cleanState,
        profileCount: nextIndex.length,
        maxProfiles: this.maxProfiles,
      };
    });
  }

  async saveState(
    id: string,
    updater: (current: { exists: boolean; settings: ClimateSettings; state: HomeState }) => {
      settings?: ClimateSettings;
      state: HomeState;
      saveConfigToo?: boolean;
    },
    nowSec: number,
  ): Promise<LoadedProfile> {
    return this.serialize(async () => {
      const index = await this.readIndex();
      const rawConfig = await this.readJson(configKey(id));
      const rawState = await this.readJson(stateKey(id));
      const exists = rawConfig !== undefined;

      if (!exists && !index.includes(id) && index.length >= this.maxProfiles) {
        throw new ProductHttpError(403, 'PROFILE_LIMIT_REACHED');
      }

      const currentSettings = exists ? this.parseSettings(rawConfig) : defaultClimateSettings();
      const currentState = rawState !== undefined ? this.parseState(rawState) : defaultHomeState();
      const next = updater({ exists, settings: currentSettings, state: currentState });

      const cleanSettings = clampClimateSettings({
        ...(next.settings ?? currentSettings),
        tzIana: normalizeTimeZone((next.settings ?? currentSettings).tzIana),
        updatedAt: !exists || next.saveConfigToo ? nowSec : currentSettings.updatedAt,
      });
      const cleanState: HomeState = {
        ...next.state,
        schemaVersion: 1,
        updatedAt: nowSec,
      };

      if (!exists || next.saveConfigToo) {
        await this.writeJson(configKey(id), cleanSettings);
      }
      await this.writeJson(stateKey(id), cleanState);

      let nextIndex = index;
      if (!index.includes(id)) {
        nextIndex = [...index, id];
        await this.writeIndex(nextIndex);
      }

      return {
        id,
        exists: true,
        settings: cleanSettings,
        state: cleanState,
        profileCount: nextIndex.length,
        maxProfiles: this.maxProfiles,
      };
    });
  }

  async persistStateIfExists(id: string, state: HomeState, nowSec: number): Promise<void> {
    await this.serialize(async () => {
      const rawConfig = await this.readJson(configKey(id));
      if (rawConfig === undefined) return;
      await this.writeJson(stateKey(id), {
        ...state,
        schemaVersion: 1,
        updatedAt: nowSec,
      });
    });
  }
}
