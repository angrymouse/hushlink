import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type Screen =
  | 'welcome'
  | 'privacy'
  | 'phrases'
  | 'share'
  | 'configure'
  | 'armed'
  | 'settings';

export interface DuressPhrase {
  id: string;
  phrase: string;
  addedAt: number;
}

export interface AlertConfig {
  sendLocation: boolean;
  cancelWindowSeconds: number;
  locationDurationMinutes: number;
}

export interface AlertEvent {
  id: string;
  triggeredAt: number;
  cancelled: boolean;
}

export type AlertPhase = 'idle' | 'countdown' | 'firing' | 'active' | 'cancelled';

interface LegacyTrustedContact {
  id: string;
  name: string;
  phone: string;
  relationship: string;
}

interface PersistedDuressPhrase {
  id?: string;
  phrase?: string;
  hash?: string;
  addedAt?: number;
}

interface PersistedVeilState {
  duressPhrases?: PersistedDuressPhrase[];
  trustedContacts?: LegacyTrustedContact[];
  alertConfig?: Partial<AlertConfig>;
  alertEvents?: AlertEvent[];
  isSetupComplete?: boolean;
  currentScreen?: Screen | 'contacts';
  watchChannelToken?: string;
  watchChannelOwnerSecret?: string;
}

interface PersistedStoreSnapshot {
  duressPhrases: DuressPhrase[];
  alertConfig: AlertConfig;
  alertEvents: AlertEvent[];
  isSetupComplete: boolean;
  currentScreen: Screen;
  watchChannelToken: string;
  watchChannelOwnerSecret: string;
}

interface VeilState {
  currentScreen: Screen;
  isSetupComplete: boolean;
  isArmed: boolean;

  duressPhrases: DuressPhrase[];
  watchChannelToken: string;
  watchChannelOwnerSecret: string;
  alertConfig: AlertConfig;
  alertEvents: AlertEvent[];
  alertPhase: AlertPhase;

  totalChunksProcessed: number;

  setScreen: (screen: Screen) => void;
  addPhrase: (plaintext: string) => void;
  removePhrase: (id: string) => void;
  updateAlertConfig: (config: Partial<AlertConfig>) => void;
  ensureWatchChannel: () => void;
  regenerateWatchChannel: () => void;
  setArmed: (armed: boolean) => void;
  setAlertPhase: (phase: AlertPhase) => void;
  addAlertEvent: (event: AlertEvent) => void;
  incrementChunks: () => void;
  finishSetup: () => void;
  completeSetup: () => void;
  destroyAllData: () => void;
}

const defaultAlertConfig: AlertConfig = {
  sendLocation: true,
  cancelWindowSeconds: 10,
  locationDurationMinutes: 15,
};

function sanitizeAlertConfig(config: Partial<AlertConfig> | undefined): AlertConfig {
  return {
    sendLocation: typeof config?.sendLocation === 'boolean' ? config.sendLocation : defaultAlertConfig.sendLocation,
    cancelWindowSeconds: typeof config?.cancelWindowSeconds === 'number' ? config.cancelWindowSeconds : defaultAlertConfig.cancelWindowSeconds,
    locationDurationMinutes: typeof config?.locationDurationMinutes === 'number' ? config.locationDurationMinutes : defaultAlertConfig.locationDurationMinutes,
  };
}

function normalizePhraseValue(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function randomToken(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().replace(/-/g, '');
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

function createWatchChannelState(): Pick<PersistedStoreSnapshot, 'watchChannelToken' | 'watchChannelOwnerSecret'> {
  return {
    watchChannelToken: randomToken(),
    watchChannelOwnerSecret: randomToken(),
  };
}

function normalizedPhrases(phrases: PersistedDuressPhrase[] | undefined): DuressPhrase[] {
  if (!Array.isArray(phrases)) {
    return [];
  }

  return phrases
    .map((phrase) => {
      const value = typeof phrase?.phrase === 'string'
        ? normalizePhraseValue(phrase.phrase)
        : '';

      if (!value) {
        return null;
      }

      return {
        id: typeof phrase.id === 'string' && phrase.id ? phrase.id : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        phrase: value,
        addedAt: typeof phrase.addedAt === 'number' ? phrase.addedAt : Date.now(),
      } satisfies DuressPhrase;
    })
    .filter((phrase): phrase is DuressPhrase => phrase !== null);
}

function migrateScreen(currentScreen: PersistedVeilState['currentScreen'], isSetupComplete: boolean): Screen {
  if (currentScreen === 'contacts') {
    return 'share';
  }
  if (currentScreen === 'share' || currentScreen === 'welcome' || currentScreen === 'privacy' || currentScreen === 'phrases' || currentScreen === 'configure' || currentScreen === 'armed' || currentScreen === 'settings') {
    return isSetupComplete ? 'armed' : currentScreen;
  }
  return isSetupComplete ? 'armed' : 'welcome';
}

function migratePersistedState(persisted: PersistedVeilState | undefined): PersistedStoreSnapshot {
  const phrases = normalizedPhrases(persisted?.duressPhrases);
  const isSetupComplete = Boolean(persisted?.isSetupComplete && phrases.length >= 2);
  const currentScreen = migrateScreen(persisted?.currentScreen, isSetupComplete);
  const watchChannel = persisted?.watchChannelToken && persisted?.watchChannelOwnerSecret
    ? {
      watchChannelToken: persisted.watchChannelToken,
      watchChannelOwnerSecret: persisted.watchChannelOwnerSecret,
    }
    : createWatchChannelState();

  return {
    duressPhrases: phrases,
    alertConfig: sanitizeAlertConfig(persisted?.alertConfig),
    alertEvents: Array.isArray(persisted?.alertEvents) ? persisted.alertEvents : [],
    isSetupComplete,
    currentScreen,
    ...watchChannel,
  };
}

export const useVeilStore = create<VeilState>()(
  persist(
    (set, get) => ({
      currentScreen: 'welcome',
      isSetupComplete: false,
      isArmed: false,

      duressPhrases: [],
      ...createWatchChannelState(),
      alertConfig: { ...defaultAlertConfig },
      alertEvents: [],
      alertPhase: 'idle',

      totalChunksProcessed: 0,

      setScreen: (screen) => set({ currentScreen: screen }),

      addPhrase: (plaintext) => {
        const normalized = normalizePhraseValue(plaintext);
        if (!normalized) {
          return;
        }

        const phrase: DuressPhrase = {
          id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          phrase: normalized,
          addedAt: Date.now(),
        };

        set((state) => ({
          duressPhrases: [...state.duressPhrases, phrase],
        }));
      },

      removePhrase: (id) => set((state) => ({
        duressPhrases: state.duressPhrases.filter((phrase) => phrase.id !== id),
      })),

      updateAlertConfig: (config) => set((state) => ({
        alertConfig: { ...state.alertConfig, ...config },
      })),

      ensureWatchChannel: () => {
        const state = get();
        if (state.watchChannelToken && state.watchChannelOwnerSecret) {
          return;
        }
        set(createWatchChannelState());
      },

      regenerateWatchChannel: () => set(createWatchChannelState()),

      setArmed: (armed) => set({ isArmed: armed }),

      setAlertPhase: (phase) => set({ alertPhase: phase }),

      addAlertEvent: (event) => set((state) => ({
        alertEvents: [...state.alertEvents, event],
      })),

      incrementChunks: () => set((state) => ({
        totalChunksProcessed: state.totalChunksProcessed + 1,
      })),

      finishSetup: () => {
        get().ensureWatchChannel();
        set({
          isSetupComplete: true,
          isArmed: false,
          currentScreen: 'armed',
        });
      },

      completeSetup: () => {
        get().ensureWatchChannel();
        set({
          isSetupComplete: true,
          isArmed: true,
          currentScreen: 'armed',
        });
      },

      destroyAllData: () => {
        set({
          currentScreen: 'welcome',
          isSetupComplete: false,
          isArmed: false,
          duressPhrases: [],
          ...createWatchChannelState(),
          alertConfig: { ...defaultAlertConfig },
          alertEvents: [],
          alertPhase: 'idle',
          totalChunksProcessed: 0,
        });
        if (typeof window !== 'undefined') {
          localStorage.removeItem('veil-store');
        }
      },
    }),
    {
      name: 'veil-store',
      version: 4,
      migrate: (persistedState) => migratePersistedState(persistedState as PersistedVeilState | undefined),
      partialize: (state) => ({
        duressPhrases: state.duressPhrases,
        alertConfig: state.alertConfig,
        alertEvents: state.alertEvents,
        isSetupComplete: state.isSetupComplete,
        currentScreen: state.isSetupComplete ? 'armed' : state.currentScreen,
        watchChannelToken: state.watchChannelToken,
        watchChannelOwnerSecret: state.watchChannelOwnerSecret,
      }),
    }
  )
);
