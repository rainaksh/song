export const NORM_ENABLED_STORAGE_KEY = 'swara_norm_v1';
export const NORM_GAINS_STORAGE_KEY = 'swara_norm_gains_v1';

export const TARGET_RMS_DBFS = -16;
export const MIN_NORM_GAIN = 0.42;
export const MAX_NORM_GAIN = 2.15;
export const NORM_MAKEUP_LINEAR = 1.24;

export function clampNormGain(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 0) return 1;
  return Math.max(MIN_NORM_GAIN, Math.min(MAX_NORM_GAIN, linear));
}

export function linearToDb(linear: number): number {
  const safe = Math.max(0.01, linear);
  return Math.round(20 * Math.log10(safe) * 10) / 10;
}

export function formatDbBadge(db: number): string {
  const rounded = Math.round(db * 10) / 10;
  if (Math.abs(rounded) < 0.1) return '0.0 dB';
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)} dB`;
}

export function loadNormEnabled(): boolean {
  try {
    const raw = localStorage.getItem(NORM_ENABLED_STORAGE_KEY);
    if (raw === null) return true;
    return raw === '1';
  } catch {
    return true;
  }
}

export function saveNormEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(NORM_ENABLED_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export function loadTrackNormGains(): Record<string, number> {
  try {
    const raw = localStorage.getItem(NORM_GAINS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= MIN_NORM_GAIN && v <= MAX_NORM_GAIN) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function persistTrackNormGains(map: Record<string, number>): void {
  try {
    const entries = Object.entries(map);
    const trimmed = entries.length > 180 ? Object.fromEntries(entries.slice(-180)) : map;
    localStorage.setItem(NORM_GAINS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
}
