import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Loader2,
  LocateFixed,
  Mic2,
  Music2,
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
  Type,
  X,
} from 'lucide-react';
import type { LyricsResponse, Track } from '../types/music';
import { formatDuration } from '../utils/format';
import { fetchLyricsData } from '../utils/musicClient';
import { ArtworkImage } from './ArtworkImage';

interface LyricsOverlayProps {
  open: boolean;
  track: Track | null;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  isBuffering: boolean;
  onClose: () => void;
  onSeek: (time: number) => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
}

export function LyricsOverlay({
  open,
  track,
  currentTime,
  duration,
  isPlaying,
  isBuffering,
  onClose,
  onSeek,
  onTogglePlay,
  onPrev,
  onNext,
}: LyricsOverlayProps) {
  const [lyrics, setLyrics] = useState<LyricsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [autoFollow, setAutoFollow] = useState(true);
  const [largeStage, setLargeStage] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | HTMLParagraphElement | null>>([]);
  const programmaticScrollAtRef = useRef(0);

  useEffect(() => {
    if (!track) {
      setLyrics(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(false);
    setAutoFollow(true);
    lineRefs.current = [];

    fetchLyricsData(track)
      .then((data) => {
        if (!cancelled) {
          setLyrics(data);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError(true);
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [track, reloadNonce]);

  const activeIndex = useMemo(() => {
    if (!lyrics?.synced || lyrics.lines.length === 0) return -1;
    const t = currentTime + 0.18;
    let active = -1;
    for (let i = 0; i < lyrics.lines.length; i++) {
      const lineTime = lyrics.lines[i].time;
      if (lineTime !== null && lineTime <= t) {
        active = i;
      } else if (lineTime !== null && lineTime > t) {
        break;
      }
    }
    return active;
  }, [lyrics, currentTime]);

  const activeLineProgress = useMemo(() => {
    if (!lyrics?.synced || activeIndex < 0) return 0;
    const cur = lyrics.lines[activeIndex];
    if (!cur || cur.time === null) return 0;
    const next = lyrics.lines[activeIndex + 1];
    const lineStart = cur.time;
    const lineEnd =
      next && next.time !== null && next.time > lineStart
        ? next.time
        : Math.max(lineStart + 4, duration || lineStart + 5);
    const span = Math.max(0.6, lineEnd - lineStart);
    return Math.max(0, Math.min(100, ((currentTime - lineStart) / span) * 100));
  }, [lyrics, activeIndex, currentTime, duration]);

  const scrollToIndex = useCallback((idx: number, instant = false) => {
    const container = scrollContainerRef.current;
    const el = lineRefs.current[idx];
    if (!container || !el) return;

    const targetTop =
      el.offsetTop - container.clientHeight / 2 + el.clientHeight / 2;
    const clampedTop = Math.max(0, targetTop);

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    programmaticScrollAtRef.current = Date.now();
    container.scrollTo({
      top: clampedTop,
      behavior: instant || prefersReduced ? 'auto' : 'smooth',
    });
  }, []);

  useEffect(() => {
    if (!open || !autoFollow || activeIndex < 0) return;
    scrollToIndex(activeIndex);
  }, [open, activeIndex, autoFollow, scrollToIndex]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !track) return null;

  const effectiveDuration = duration || track.duration || 0;
  const progressPercent =
    effectiveDuration > 0
      ? Math.min(100, (currentTime / effectiveDuration) * 100)
      : 0;

  const handleUserScroll = () => {
    if (Date.now() - programmaticScrollAtRef.current < 650) return;
    if (lyrics?.synced && autoFollow) {
      setAutoFollow(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-[#0B0C0E] flex flex-col overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label={`Karaoke lyrics for ${track.title}`}
    >
      {/* Atmospheric cover backdrop */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        {(track.artwork.large || track.artwork.medium) && (
          <img
            src={track.artwork.large || track.artwork.medium}
            alt=""
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover opacity-25 blur-3xl scale-110"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-[#0B0C0E]/80 via-[#0B0C0E]/88 to-[#090A0D]" />
      </div>

      {/* Header */}
      <header className="relative z-10 flex items-center justify-between gap-3 px-4 sm:px-8 py-4 border-b border-white/[0.08] bg-[#0F1116]/75 backdrop-blur-xl">
        <div className="flex items-center gap-3 min-w-0">
          <ArtworkImage
            src={track.artwork.medium || track.artwork.small}
            alt={track.title}
            className="w-11 h-11 rounded-xl shrink-0 border border-white/[0.1]"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 text-[11px] font-medium border border-emerald-500/25 shrink-0">
                <Mic2 size={11} />
                <span>{lyrics?.synced ? 'Karaoke Sync' : 'Lyrics'}</span>
              </span>
              {lyrics?.source && (
                <span className="text-[11px] text-zinc-500 truncate hidden sm:inline">
                  {lyrics.source}
                </span>
              )}
            </div>
            <h2 className="font-display text-sm sm:text-base font-semibold text-white truncate mt-0.5">
              {track.title}
            </h2>
            <p className="text-xs text-zinc-400 truncate">{track.artist}</p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {lyrics?.synced && !autoFollow && (
            <button
              type="button"
              onClick={() => {
                setAutoFollow(true);
                if (activeIndex >= 0) scrollToIndex(activeIndex);
              }}
              className="h-9 px-3 rounded-xl text-xs font-medium text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 inline-flex items-center gap-1.5 transition-colors"
            >
              <LocateFixed size={14} />
              <span>Re-sync</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setLargeStage((v) => !v)}
            className="h-9 px-3 rounded-xl text-xs font-medium text-zinc-200 bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] inline-flex items-center gap-1.5 transition-colors"
            title="Toggle Karaoke stage font size"
          >
            <Type size={14} />
            <span className="hidden sm:inline">{largeStage ? 'Stage XL' : 'Compact'}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="h-10 w-10 rounded-xl flex items-center justify-center text-zinc-300 hover:text-white bg-white/[0.06] hover:bg-white/[0.12] transition-colors"
            aria-label="Close lyrics overlay"
          >
            <X size={20} />
          </button>
        </div>
      </header>

      {/* Center Karaoke Scroll Stage */}
      <div
        ref={scrollContainerRef}
        onScroll={handleUserScroll}
        onWheel={() => {
          if (lyrics?.synced && autoFollow) setAutoFollow(false);
        }}
        onTouchMove={() => {
          if (lyrics?.synced && autoFollow) setAutoFollow(false);
        }}
        className="relative z-10 flex-1 overflow-y-auto px-4 sm:px-8 py-12"
      >
        <div className="max-w-3xl mx-auto space-y-2.5">
          {loading && (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-zinc-400">
              <Loader2 size={26} className="animate-spin text-emerald-400" />
              <p className="text-sm">Fetching time-synced karaoke lyrics...</p>
            </div>
          )}

          {!loading && error && (
            <div className="py-16 flex flex-col items-center justify-center text-center">
              <Music2 size={32} className="text-zinc-500 mb-3" />
              <p className="text-base font-medium text-zinc-200">Unable to load lyrics</p>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="mt-4 h-10 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs inline-flex items-center gap-1.5"
              >
                <RefreshCw size={14} />
                <span>Retry</span>
              </button>
            </div>
          )}

          {!loading && !error && lyrics?.instrumental && (
            <div className="py-20 flex flex-col items-center justify-center text-center">
              <Music2 size={38} className="text-emerald-400 mb-3" />
              <p className="font-display text-xl font-semibold text-white">Instrumental Track</p>
              <p className="text-sm text-zinc-400 mt-1 max-w-md">
                No vocals on this track — sit back and enjoy the studio soundtrack.
              </p>
            </div>
          )}

          {!loading && !error && !lyrics?.instrumental && (!lyrics || lyrics.lines.length === 0) && (
            <div className="py-20 flex flex-col items-center justify-center text-center">
              <Mic2 size={36} className="text-zinc-500 mb-3" />
              <p className="font-display text-lg font-semibold text-zinc-100">
                No synced lyrics found for this track
              </p>
              <p className="text-xs text-zinc-400 mt-1 max-w-md">
                Try another version or retry searching LRCLIB for &ldquo;{track.title}&rdquo;.
              </p>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="mt-4 h-10 px-4 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] text-xs font-medium text-white inline-flex items-center gap-1.5"
              >
                <RefreshCw size={14} />
                <span>Search Again</span>
              </button>
            </div>
          )}

          {!loading &&
            !error &&
            lyrics &&
            lyrics.lines.length > 0 &&
            lyrics.lines.map((line, idx) => {
              const isSyncedLine = lyrics.synced && line.time !== null;
              const isActive = idx === activeIndex;
              const isPast = activeIndex >= 0 && idx < activeIndex;
              const isNearNext = activeIndex >= 0 && idx === activeIndex + 1;

              if (isSyncedLine && line.time !== null) {
                const targetTime = line.time;
                return (
                  <button
                    key={`kar-${idx}-${targetTime}`}
                    ref={(el) => {
                      lineRefs.current[idx] = el;
                    }}
                    type="button"
                    onClick={() => {
                      onSeek(targetTime);
                      setAutoFollow(true);
                    }}
                    aria-current={isActive ? 'true' : undefined}
                    className={`w-full text-left rounded-2xl px-4 sm:px-6 py-3.5 transition-all duration-300 relative overflow-hidden ${
                      isActive
                        ? 'bg-emerald-500/15 border border-emerald-500/35 shadow-[0_0_32px_-12px_rgba(16,185,129,0.55)]'
                        : isNearNext
                          ? 'text-zinc-300 hover:bg-white/[0.05] border border-transparent'
                          : isPast
                            ? 'text-zinc-500/80 hover:text-zinc-300 hover:bg-white/[0.04] border border-transparent'
                            : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04] border border-transparent'
                    }`}
                  >
                    <div className="flex items-baseline gap-3.5">
                      <span
                        className={`text-xs font-mono tabular-nums shrink-0 ${
                          isActive ? 'text-emerald-400 font-semibold' : 'text-zinc-600'
                        }`}
                      >
                        {formatDuration(targetTime)}
                      </span>
                      <span
                        className={`leading-snug transition-all duration-300 ${
                          isActive
                            ? largeStage
                              ? 'text-2xl sm:text-3xl font-display font-bold text-white tracking-tight'
                              : 'text-xl sm:text-2xl font-display font-bold text-white'
                            : largeStage
                              ? 'text-lg sm:text-xl font-medium'
                              : 'text-base sm:text-lg font-medium'
                        }`}
                      >
                        {line.text}
                      </span>
                    </div>

                    {/* Live Karaoke progress fill bar */}
                    {isActive && (
                      <div className="mt-2.5 h-1 w-full rounded-full bg-white/[0.08] overflow-hidden">
                        <div
                          className="h-full bg-emerald-400 rounded-full transition-[width] duration-150"
                          style={{ width: `${activeLineProgress}%` }}
                        />
                      </div>
                    )}
                  </button>
                );
              }

              return (
                <p
                  key={`plain-${idx}`}
                  ref={(el) => {
                    lineRefs.current[idx] = el;
                  }}
                  className={`px-4 py-1.5 leading-relaxed text-zinc-200 ${
                    largeStage ? 'text-lg sm:text-xl' : 'text-base sm:text-lg'
                  }`}
                >
                  {line.text}
                </p>
              );
            })}
        </div>
      </div>

      {/* Bottom Mini Transport Dock */}
      <footer className="relative z-10 border-t border-white/[0.08] bg-[#0F1116]/90 backdrop-blur-xl px-4 sm:px-8 py-4">
        <div className="max-w-2xl mx-auto space-y-2.5">
          <div className="flex items-center gap-3">
            <span className="text-[11px] font-mono tabular-nums text-zinc-400 w-10 text-right shrink-0">
              {formatDuration(currentTime)}
            </span>
            <input
              type="range"
              min={0}
              max={effectiveDuration || 100}
              step={0.5}
              value={Math.min(currentTime, effectiveDuration || 100)}
              onChange={(e) => onSeek(Number(e.target.value))}
              aria-label="Seek karaoke position"
              className="audio-range flex-1 h-4"
              style={{
                backgroundImage: `linear-gradient(to right, #34d399 ${progressPercent}%, rgba(255,255,255,0.16) ${progressPercent}%)`,
                backgroundSize: '100% 4px',
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'center',
              }}
            />
            <span className="text-[11px] font-mono tabular-nums text-zinc-400 w-10 shrink-0">
              {formatDuration(effectiveDuration)}
            </span>
          </div>

          <div className="flex items-center justify-center gap-5">
            <button
              type="button"
              onClick={onPrev}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-300 hover:text-white transition-colors"
              aria-label="Previous track"
            >
              <SkipBack size={22} className="fill-current" />
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              className="w-12 h-12 flex items-center justify-center rounded-full bg-emerald-500 hover:bg-emerald-400 text-zinc-950 transition-transform active:scale-95 shadow-lg"
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isBuffering ? (
                <Loader2 size={20} className="animate-spin" />
              ) : isPlaying ? (
                <Pause size={20} className="fill-zinc-950" />
              ) : (
                <Play size={20} className="fill-zinc-950 ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={onNext}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-300 hover:text-white transition-colors"
              aria-label="Next track"
            >
              <SkipForward size={22} className="fill-current" />
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
