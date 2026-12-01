// Experimental Tab Alignment feature flag & file helpers (TA1).
// Exposed in Studio only when ?tabAlign=1 is present in the URL.

export const SUPPORTED_TAB_EXTENSIONS = [
  '.gp', '.gp3', '.gp4', '.gp5', '.gpx', '.gp7', '.gp8',
  '.musicxml', '.xml', '.mxl', '.cap', '.tex',
];

export const TAB_FILE_ACCEPT = SUPPORTED_TAB_EXTENSIONS.join(',');

export function isTabAlignEnabled(location = globalThis.location) {
  if (!location) return false;
  try {
    const search = typeof location === 'string'
      ? new URL(location, 'http://localhost').search
      : (location.search ?? '');
    return new URLSearchParams(search).get('tabAlign') === '1';
  } catch {
    return false;
  }
}

export function isSupportedTabFile(fileName) {
  if (typeof fileName !== 'string' || !fileName.trim()) return false;
  const lower = fileName.trim().toLowerCase();
  return SUPPORTED_TAB_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export async function sha256Hex(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', view);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Fallback FNV-1a hex if SubtleCrypto is unavailable in a non-secure context.
  let h = 0x811c9dc5;
  for (let i = 0; i < view.length; i++) {
    h ^= view[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `fnv1a-${h.toString(16).padStart(8, '0')}`;
}
