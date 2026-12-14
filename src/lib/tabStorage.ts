const LEGACY_SHARED_KEYS = [
  'gocoolie_token',
  'gocoolie_role',
  'gocoolie_oauth_role',
  'gocoolie-supabase-auth',
];

function getSessionStorageSafe(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return null;
}

/**
 * Remove legacy shared localStorage auth keys so separate browser tabs
 * can never inherit or overwrite another tab's active session.
 */
export function clearLegacySharedAuthStorage(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    for (const key of LEGACY_SHARED_KEYS) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore
  }
}

export function getTabItem(key: string): string | null {
  const store = getSessionStorageSafe();
  if (!store) return null;
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

export function setTabItem(key: string, value: string): void {
  const store = getSessionStorageSafe();
  if (!store) return;
  try {
    store.setItem(key, value);
  } catch {
    // Ignore quota errors
  }
}

export function removeTabItem(key: string): void {
  const store = getSessionStorageSafe();
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    // Ignore
  }
}

/**
 * Tab-isolated Supabase Auth storage backed by window.sessionStorage.
 * Survives same-tab reloads and OAuth redirects without sharing sessions across tabs.
 */
export const tabSupabaseStorage = {
  getItem: (key: string): string | null => getTabItem(key),
  setItem: (key: string, value: string): void => setTabItem(key, value),
  removeItem: (key: string): void => removeTabItem(key),
};
