type UIState = {
  debugOpen: boolean;
  showStats: boolean;
  cameraOpen?: boolean;
  showNarration?: boolean;
};

type PersistedPreference = { value: string; expiresAt: number };
const PREFERENCE_TTL_MS = 365 * 24 * 60 * 60 * 1000;

function decodePreference(
  stored: string
): { value: string; expiresAt: number | null } | null {
  try {
    const decoded: unknown = JSON.parse(stored);
    if (
      typeof decoded === 'object' && decoded !== null &&
      'value' in decoded && typeof decoded.value === 'string' &&
      'expiresAt' in decoded && typeof decoded.expiresAt === 'number' &&
      Number.isFinite(decoded.expiresAt)
    ) {
      return { value: decoded.value, expiresAt: decoded.expiresAt };
    }
  } catch {
    if (stored === 'true' || stored === 'false') {
      return { value: stored, expiresAt: null };
    }
    return null;
  }
  return stored === 'true' || stored === 'false'
    ? { value: stored, expiresAt: null }
    : null;
}

// Preference storage is optional; denied or full storage must not break UI state.
const safeGetItem = (key: string): string | null => {
  // istanbul ignore next
  if (typeof window === 'undefined') return null;
  try {
    const stored = window.localStorage.getItem(key);
    if (stored === null) return null;
    const preference = decodePreference(stored);
    if (!preference) {
      window.localStorage.removeItem(key);
      return null;
    }
    if (preference.expiresAt !== null && preference.expiresAt <= Date.now()) {
      window.localStorage.removeItem(key);
      return null;
    }
    if (preference.expiresAt === null) void safeSetItem(key, preference.value);
    return preference.value;
  } catch {
    // istanbul ignore next
    return null;
  }
};

const safeSetItem = (key: string, value: string): boolean => {
  // istanbul ignore next
  if (typeof window === 'undefined') return false;
  try {
    const persisted: PersistedPreference = {
      value,
      expiresAt: Date.now() + PREFERENCE_TTL_MS,
    };
    window.localStorage.setItem(key, JSON.stringify(persisted));
    return true;
  } catch {
    // Storage is best-effort in private browsing and when quota is exhausted.
    return false;
  }
};

// Initialize showNarration from localStorage if available
const savedNarration = safeGetItem('hexgrid.showNarration');
const initialShowNarration = savedNarration === 'true';

const state: UIState = {
  debugOpen: false,
  showStats: false,
  cameraOpen: false,
  showNarration: initialShowNarration,
};

const listeners = new Set<(s: UIState) => void>();

const uiStore = {
  getState(): UIState {
    return { ...state };
  },
  set(partial: Partial<UIState>) {
    let changed = false;
    for (const k of Object.keys(partial) as (keyof UIState)[]) {
      const nextValue = partial[k];
      if (nextValue !== undefined && state[k] !== nextValue) {
        (state as Record<string, unknown>)[k] = nextValue;
        changed = true;
      }
    }
    if (changed) {
      // Persist showNarration to localStorage for cross-refresh consistency
      if (partial.showNarration !== undefined) {
        void safeSetItem('hexgrid.showNarration', String(!!partial.showNarration));
      }
      for (const cb of Array.from(listeners)) cb({ ...state });
    }
  },
  subscribe(cb: (s: UIState) => void) {
    listeners.add(cb);
    // emit current immediately
    cb({ ...state });
    return () => listeners.delete(cb);
  },
  toggleDebug() {
    this.set({ debugOpen: !state.debugOpen });
  },
  toggleStats() {
    this.set({ showStats: !state.showStats });
  },
  toggleCamera() {
    this.set({ cameraOpen: !state.cameraOpen });
  },
  toggleNarration() {
    this.set({ showNarration: !state.showNarration });
  },
};

export { uiStore };
export default uiStore;
