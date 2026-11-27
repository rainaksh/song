import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Power, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import type { EqualizerPresetId } from '../types/music';
import {
  clampEqDb,
  EQ_BANDS,
  EQ_PRESETS,
  getEqPresetLabel,
  type EqualizerConfig,
} from '../utils/equalizer';

interface EqualizerProps {
  open: boolean;
  config: EqualizerConfig;
  isPlaying: boolean;
  isEmbedAudio?: boolean;
  analyserNode: AnalyserNode | null;
  onClose: () => void;
  onToggleEnabled: () => void;
  onSelectPreset: (presetId: Exclude<EqualizerPresetId, 'custom'>) => void;
  onBandChange: (bandIndex: number, gainDb: number) => void;
  onPreampChange: (preampDb: number) => void;
  onReset: () => void;
}

const MIN_DB = -12;
const MAX_DB = 12;

function buildSmoothCurvePath(
  points: Array<{ x: number; y: number }>
): { linePath: string; areaPath: string } {
  if (points.length === 0) return { linePath: '', areaPath: '' };
  let line = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;

    line += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(
      1
    )}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  const midY = 60;
  const last = points[points.length - 1];
  const first = points[0];
  const area = `${line} L ${last.x.toFixed(1)} ${midY} L ${first.x.toFixed(1)} ${midY} Z`;
  return { linePath: line, areaPath: area };
}

interface VerticalBandFaderProps {
  label: string;
  hz: number;
  value: number;
  enabled: boolean;
  onChange: (nextDb: number) => void;
}

function VerticalBandFader({
  label,
  hz,
  value,
  enabled,
  onChange,
}: VerticalBandFaderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const updateFromClientY = useCallback(
    (clientY: number) => {
      const el = trackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const ratio = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      const rawDb = MIN_DB + ratio * (MAX_DB - MIN_DB);
      onChange(clampEqDb(rawDb, MIN_DB, MAX_DB));
    },
    [onChange]
  );

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromClientY(e.clientY);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    updateFromClientY(e.clientY);
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = value + 0.5;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = value - 0.5;
    else if (e.key === 'PageUp') next = value + 2;
    else if (e.key === 'PageDown') next = value - 2;
    else if (e.key === 'Home') next = MAX_DB;
    else if (e.key === 'End') next = MIN_DB;
    else if (e.key === '0') next = 0;

    if (next !== null) {
      e.preventDefault();
      onChange(clampEqDb(next, MIN_DB, MAX_DB));
    }
  };

  const percentFromBottom = ((value - MIN_DB) / (MAX_DB - MIN_DB)) * 100;
  const isBoost = value > 0;
  const isCut = value < 0;
  const fillBottom = value >= 0 ? 50 : percentFromBottom;
  const fillHeight = Math.abs(percentFromBottom - 50);

  const formattedDb =
    value > 0 ? `+${value.toFixed(1)}` : value < 0 ? value.toFixed(1) : '0.0';

  return (
    <div className="flex flex-col items-center gap-2 select-none">
      <span
        className={`text-[11px] font-mono tabular-nums transition-colors ${
          !enabled
            ? 'text-zinc-500'
            : isBoost
              ? 'text-emerald-400 font-semibold'
              : isCut
                ? 'text-amber-300 font-medium'
                : 'text-zinc-400'
        }`}
      >
        {formattedDb}
      </span>

      <div
        role="slider"
        tabIndex={0}
        aria-label={`${hz >= 1000 ? `${hz / 1000} kilohertz` : `${hz} hertz`} gain`}
        aria-valuemin={MIN_DB}
        aria-valuemax={MAX_DB}
        aria-valuenow={value}
        aria-valuetext={`${formattedDb} decibels`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => onChange(0)}
        onKeyDown={handleKeyDown}
        title="Drag to adjust frequency · Double-click to reset 0 dB"
        className="relative w-10 sm:w-11 h-40 sm:h-44 flex items-center justify-center touch-none cursor-ns-resize rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 hover:bg-white/[0.03] transition-colors"
      >
        {/* Center 0 dB tick mark */}
        <div
          aria-hidden="true"
          className="absolute left-2 right-2 top-1/2 -translate-y-1/2 h-px bg-white/[0.14]"
        />

        {/* Exact rail-height wrapper for 1:1 pointer & thumb alignment */}
        <div
          ref={trackRef}
          className="relative w-6 h-32 sm:h-36 flex items-center justify-center"
        >
          {/* Vertical rail */}
          <div className="relative w-1.5 h-full rounded-full bg-white/[0.1] overflow-hidden">
            {fillHeight > 0.2 && (
              <div
                className={`absolute left-0 right-0 rounded-full transition-colors ${
                  !enabled
                    ? 'bg-zinc-600'
                    : isBoost
                      ? 'bg-emerald-400'
                      : 'bg-amber-400/80'
                }`}
                style={{
                  bottom: `${fillBottom}%`,
                  height: `${fillHeight}%`,
                }}
              />
            )}
          </div>

          {/* Tactile fader thumb centered on percentage */}
          <div
            aria-hidden="true"
            className={`absolute left-1/2 -translate-x-1/2 translate-y-1/2 w-5 h-5 rounded-full border-2 shadow-md transition-transform ${
              !enabled
                ? 'bg-zinc-500 border-zinc-900'
                : value === 0
                  ? 'bg-zinc-200 border-zinc-900'
                  : isBoost
                    ? 'bg-emerald-400 border-zinc-950 scale-105'
                    : 'bg-amber-300 border-zinc-950 scale-105'
            }`}
            style={{
              bottom: `${percentFromBottom}%`,
            }}
          />
        </div>
      </div>

      <span className="text-[11px] font-mono tabular-nums text-zinc-400 whitespace-nowrap">
        {label}
      </span>
    </div>
  );
}

export function Equalizer({
  open,
  config,
  isPlaying,
  isEmbedAudio = false,
  analyserNode,
  onClose,
  onToggleEnabled,
  onSelectPreset,
  onBandChange,
  onPreampChange,
  onReset,
}: EqualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const smoothedBarsRef = useRef<number[]>(new Array(36).fill(0));

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Real-time audio frequency spectrum canvas behind EQ curve
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const dataArray = analyserNode
      ? new Uint8Array(analyserNode.frequencyBinCount)
      : null;

    let rafId = 0;

    const renderFrame = () => {
      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      const barCount = smoothedBarsRef.current.length;
      if (analyserNode && dataArray && isPlaying && config.enabled && !prefersReduced) {
        analyserNode.getByteFrequencyData(dataArray);
      }

      const gap = 3;
      const barWidth = (width - gap * (barCount - 1)) / barCount;

      for (let i = 0; i < barCount; i++) {
        let target = 0;
        if (analyserNode && dataArray && isPlaying && config.enabled && !prefersReduced) {
          // Logarithmic bin sampling so bass/mid/treble all display balanced energy
          const startRatio = Math.pow(i / barCount, 1.55);
          const endRatio = Math.pow((i + 1) / barCount, 1.55);
          const startBin = Math.floor(startRatio * (dataArray.length * 0.72));
          const endBin = Math.max(
            startBin + 1,
            Math.floor(endRatio * (dataArray.length * 0.72))
          );
          let sum = 0;
          for (let b = startBin; b < endBin && b < dataArray.length; b++) {
            sum += dataArray[b];
          }
          target = sum / Math.max(1, endBin - startBin) / 255;
        }

        const prev = smoothedBarsRef.current[i];
        const next = target > prev ? prev + (target - prev) * 0.45 : prev * 0.86;
        smoothedBarsRef.current[i] = next;

        const barH = Math.max(2, next * (height - 10));
        const x = i * (barWidth + gap);
        const y = height - barH;

        ctx.fillStyle = config.enabled
          ? `rgba(52, 211, 153, ${(0.12 + next * 0.28).toFixed(3)})`
          : 'rgba(161, 161, 170, 0.1)';
        ctx.fillRect(x, y, barWidth, barH);
      }

      if (isPlaying && analyserNode && !prefersReduced) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    renderFrame();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [open, isPlaying, analyserNode, config.enabled]);

  const { linePath, areaPath } = useMemo(() => {
    const svgWidth = 600;
    const svgHeight = 120;
    const padX = 24;
    const usableW = svgWidth - padX * 2;

    const pts = config.gains.map((gain, idx) => {
      const effectiveGain = config.enabled ? gain : 0;
      const x = padX + (idx / (config.gains.length - 1)) * usableW;
      const normY = (MAX_DB - effectiveGain) / (MAX_DB - MIN_DB);
      const y = 14 + normY * (svgHeight - 28);
      return { x, y };
    });

    return buildSmoothCurvePath(pts);
  }, [config.gains, config.enabled]);

  if (!open) return null;

  const activePresetObj =
    config.preset !== 'custom'
      ? EQ_PRESETS.find((p) => p.id === config.preset)
      : undefined;

  return (
    <div
      className="fixed inset-0 z-[75] bg-black/75 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Audio Equalizer"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl bg-[#0F1116] border border-white/[0.1] shadow-2xl p-5 sm:p-6 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center border shrink-0 transition-colors ${
                config.enabled
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                  : 'bg-white/[0.05] border-white/[0.08] text-zinc-400'
              }`}
            >
              <SlidersHorizontal size={18} />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-lg font-semibold text-white tracking-tight">
                Audio Equalizer
              </h2>
              <p className="text-xs text-zinc-400 truncate">
                {config.enabled
                  ? `${getEqPresetLabel(config.preset)}${
                      activePresetObj ? ` · ${activePresetObj.description}` : ' · Manual frequency curve'
                    }`
                  : 'Bypassed · Clean Flat Output'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleEnabled}
              aria-pressed={config.enabled}
              className={`h-10 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap ${
                config.enabled
                  ? 'bg-emerald-500 hover:bg-emerald-400 text-zinc-950 border-emerald-400'
                  : 'bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 border-white/[0.08]'
              }`}
            >
              <Power size={14} />
              <span>{config.enabled ? 'EQ On' : 'Bypass'}</span>
            </button>

            <button
              type="button"
              onClick={onReset}
              className="h-10 px-3 rounded-xl text-xs font-medium bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 border border-white/[0.08] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              title="Reset all bands to 0.0 dB Flat"
            >
              <RotateCcw size={13} />
              <span className="hidden sm:inline">Reset</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-300 hover:text-white bg-white/[0.05] hover:bg-white/[0.12] transition-colors"
              aria-label="Close equalizer"
            >
              <X size={19} />
            </button>
          </div>
        </div>

        {/* Preset Selector Strip */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {EQ_PRESETS.map((preset) => {
            const active = config.preset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectPreset(preset.id)}
                className={`h-9 px-3.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 border ${
                  active
                    ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-semibold'
                    : 'bg-[#151820] hover:bg-white/[0.09] text-zinc-300 border-white/[0.07]'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
          {config.preset === 'custom' && (
            <span className="h-9 px-3.5 rounded-xl text-xs font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 inline-flex items-center whitespace-nowrap shrink-0">
              Custom
            </span>
          )}
        </div>

        {/* Frequency Response Curve + Real-Time Audio Spectrum */}
        <div className="relative h-28 sm:h-32 rounded-2xl bg-[#0A0C10] border border-white/[0.07] overflow-hidden">
          <canvas
            ref={canvasRef}
            width={600}
            height={120}
            className="absolute inset-0 w-full h-full pointer-events-none"
          />

          <svg
            viewBox="0 0 600 120"
            preserveAspectRatio="none"
            className="relative z-10 w-full h-full pointer-events-none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="swaraEqArea" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="0%"
                  stopColor={config.enabled ? '#34d399' : '#71717a'}
                  stopOpacity="0.28"
                />
                <stop
                  offset="100%"
                  stopColor={config.enabled ? '#34d399' : '#71717a'}
                  stopOpacity="0.02"
                />
              </linearGradient>
            </defs>

            {/* Reference horizontal dB lines */}
            <line x1="0" y1="24" x2="600" y2="24" stroke="rgba(255,255,255,0.05)" />
            <line
              x1="0"
              y1="60"
              x2="600"
              y2="60"
              stroke="rgba(255,255,255,0.14)"
              strokeDasharray="4 4"
            />
            <line x1="0" y1="96" x2="600" y2="96" stroke="rgba(255,255,255,0.05)" />

            <path d={areaPath} fill="url(#swaraEqArea)" />
            <path
              d={linePath}
              fill="none"
              stroke={config.enabled ? '#34d399' : '#71717a'}
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          </svg>

          <div className="absolute top-2 left-3 right-3 flex items-center justify-between text-[10px] font-mono tabular-nums text-zinc-500 pointer-events-none">
            <span>+12 dB</span>
            <span>0 dB</span>
          </div>
          <div className="absolute bottom-1.5 left-3 text-[10px] font-mono tabular-nums text-zinc-500 pointer-events-none">
            -12 dB
          </div>
        </div>

        {/* 10-Band Vertical Frequency Sliders */}
        <div className="rounded-2xl bg-[#14171D] border border-white/[0.06] px-2 sm:px-4 py-4 overflow-x-auto">
          <div className="grid grid-cols-10 min-w-[460px] gap-1 sm:gap-2 items-center">
            {EQ_BANDS.map((band, idx) => (
              <VerticalBandFader
                key={band.hz}
                label={band.label}
                hz={band.hz}
                value={config.gains[idx] ?? 0}
                enabled={config.enabled}
                onChange={(nextDb) => onBandChange(idx, nextDb)}
              />
            ))}
          </div>
        </div>

        {/* Preamp Gain Trim & Helpful Footnote */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-1">
          <div className="flex items-center gap-3 flex-1 max-w-sm">
            <span className="text-xs font-medium text-zinc-300 whitespace-nowrap">
              Preamp
            </span>
            <input
              type="range"
              min={-6}
              max={6}
              step={0.5}
              value={config.preamp}
              onChange={(e) => onPreampChange(Number(e.target.value))}
              aria-label="Equalizer preamp gain in decibels"
              className="audio-range flex-1 h-4"
              style={{
                backgroundImage: `linear-gradient(to right, #34d399 ${((config.preamp + 6) / 12) * 100}%, rgba(255,255,255,0.14) ${((config.preamp + 6) / 12) * 100}%)`,
                backgroundSize: '100% 4px',
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'center',
              }}
            />
            <span className="text-xs font-mono tabular-nums text-zinc-300 w-14 text-right shrink-0">
              {config.preamp > 0 ? `+${config.preamp.toFixed(1)}` : config.preamp.toFixed(1)} dB
            </span>
          </div>

          <p className="text-[11px] text-zinc-500">
            {isEmbedAudio
              ? 'Note: Switch video to Audio Mode for full 10-band EQ processing.'
              : 'Double-tap any frequency slider to zero that band.'}
          </p>
        </div>
      </div>
    </div>
  );
}
