/**
 * Tiny localStorage wrapper. Storage can throw (private mode, blocked cookies,
 * quota), and a remembered preference is never worth crashing the app for.
 *
 * Keys are namespaced; index.html reads `earth.theme` before first paint, so
 * keep the prefix in sync with the inline script there.
 */
const PREFIX = 'earth.';

export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(PREFIX + key, value);
  } catch {
    // Preference simply is not remembered; nothing to recover.
  }
}
