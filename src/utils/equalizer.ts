import type { EqualizerPreset, EqualizerPresetId } from '../types/music';

export const EQ_BANDS: ReadonlyArray<{
  hz: number;
  label: string;
  type: BiquadFilterType;
  q: number;
}> = [
  { hz: 31, label: '31', type: 'lowshelf', q: 0.7 },
  { hz: 62, label: '62', type: 'peaking', q: 1.4 },
  { hz: 125, label: '125', type: 'peaking', q: 1.4 },
  { hz: 250, label: '250', type: 'peaking', q: 1.4 },
  { hz: 500, label: '500', type: 'peaking', q: 1.4 },
  { hz: 1000, label: '1K', type: 'peaking', q: 1.4 },
  { hz: 2000, label: '2K', type: 'peaking', q: 1.4 },
  { hz: 4000, label: '4K', type: 'peaking', q: 1.4 },
  { hz: 8000, label: '8K', type: 'peaking', q: 1.4 },
  { hz: 16000, label: '16K', type: 'highshelf', q: 0.7 },
];

export type EqGains = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export const FLAT_EQ_GAINS: EqGains = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

export const EQ_PRESETS: EqualizerPreset[] = [
  {
    id: 'flat',
    label: 'Flat',
    description: 'Neutral studio reference',
    gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    preamp: 0,
  },
  {
    id: 'bass-boost',
    label: 'Bass Boost',
    description: 'Deep sub-bass & punchy kick',
    gains: [7.5, 6.5, 4.5, 2.5, 0.5, 0, 0, 0.5, 1, 1.5],
    preamp: -1.5,
  },
  {
    id: 'vocal',
    label: 'Vocal',
    description: 'Forward lead voice & lyric clarity',
    gains: [-2.5, -1.5, -0.5, 1.5, 3.5, 4.5, 4, 2.5, 0.5, -1],
    preamp: -0.5,
  },
  {
    id: 'treble',
    label: 'Treble',
    description: 'Crisp cymbals & acoustic sparkle',
    gains: [-1, -0.5, 0, 0, 0.5, 1.5, 3.5, 5.5, 6.5, 7],
    preamp: -1,
  },
  {
    id: 'club',
    label: 'Bollywood Club',
    description: 'Rich low-end & energetic highs',
    gains: [5.5, 4.5, 2.5, 0.5, 0, 1.5, 3, 4, 4.5, 3.5],
    preamp: -1.5,
  },
  {
    id: 'classical',
    label: 'Classical / Sufi',
    description: 'Warm strings, harmonium & tabla detail',
    gains: [3, 2, 0.5, 0, 1.5, 2, 2.5, 3.5, 4, 3],
    preamp: -0.5,
  },
  {
    id: 'late-night',
    label: 'Late Night',
    description: 'Balanced warmth at low listening levels',
    gains: [3.5, 2.5, 1, 0, -0.5, 1, 2.5, 2, 0.5, -1],
    preamp: 0,
  },
];

export interface EqualizerConfig {
  enabled: boolean;
  preset: EqualizerPresetId;
  gains: EqGains;
  preamp: number;
}

export const DEFAULT_EQ_CONFIG: EqualizerConfig = {
  enabled: true,
  preset: 'flat',
  gains: [...FLAT_EQ_GAINS],
  preamp: 0,
};

export function clampEqDb(value: number, min = -12, max = 12): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(min, Math.min(max, value)) * 2) / 2;
}

export function getEqPresetLabel(preset: EqualizerPresetId): string {
  if (preset === 'custom') return 'Custom';
  return EQ_PRESETS.find((p) => p.id === preset)?.label || 'Flat';
}

export function isEqNonFlat(config: EqualizerConfig): boolean {
  if (!config.enabled) return false;
  return config.preamp !== 0 || config.gains.some((g) => Math.abs(g) > 0.01);
}
