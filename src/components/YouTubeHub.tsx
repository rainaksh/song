import { useEffect, useState, type FormEvent } from 'react';
import {
  Film,
  Link2,
  ListPlus,
  Loader2,
  Lock,
  Music,
  Pause,
  Play,
  Search,
  SkipBack,
  SkipForward,
  Sparkles,
  X,
} from 'lucide-react';
import type { Track } from '../types/music';
import { formatDuration } from '../utils/format';
import { ArtworkImage } from './ArtworkImage';

export function YouTubeBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="2" y="4.5" width="20" height="15" rx="4.5" fill="#EF4444" />
      <path d="M10 9.2L15.6 12L10 14.8V9.2Z" fill="#FFFFFF" />
    </svg>
  );
}

const YT_CATEGORIES: Array<{ id: string; label: string; query: string }> = [
  { id: 'trending', label: 'Trending Hits', query: 'trending hindi official video songs 2025' },
  { id: 'bollywood', label: 'Bollywood', query: 'bollywood romantic official full video song' },
  { id: 'bhojpuri', label: 'Bhojpuri', query: 'pawan singh khesari lal bhojpuri full video song' },
  { id: 'punjabi', label: 'Punjabi', query: 'punjabi new official music video diljit karan' },
  { id: 'retro', label: '90s Retro', query: '90s bollywood superhit video songs' },
  { id: 'lofi', label: 'Lofi & Chill', query: 'hindi lofi chill music video aesthetic' },
  { id: 'bhakti', label: 'Bhakti & Sufi', query: 'sufi qawwali bhakti official video song' },
  { id: 'live', label: 'Live Unplugged', query: 'arijit singh coke studio unplugged live video' },
];

interface YouTubeHubProps {
  videos: Track[];
  loading: boolean;
  error: string;
  activeQuery: string;
  activeCategory: string;
  currentTrack: Track | null;
  isPlaying: boolean;
  screenLocked: boolean;
  queueCount?: number;
  onSelectCategory: (id: string, query: string) => void;
  onSearchOrLink: (input: string) => void;
  onPlayVideo: (track: Track, list: Track[]) => void;
  onPlayBgAudio: (track: Track, list: Track[]) => void;
  onAddToQueue: (track: Track) => void;
  onQueueAll: (list: Track[]) => void;
  onLockScreen: () => void;
  onOpenNowPlaying: () => void;
  onTogglePlay?: () => void;
  onPrev?: () => void;
  onNext?: () => void;
}

export function YouTubeHub({
  videos,
  loading,
  error,
  activeQuery,
  activeCategory,
  currentTrack,
  isPlaying,
  screenLocked,
  queueCount = 0,
  onSelectCategory,
  onSearchOrLink,
  onPlayVideo,
  onPlayBgAudio,
  onAddToQueue,
  onQueueAll,
  onLockScreen,
  onOpenNowPlaying,
  onTogglePlay,
  onPrev,
  onNext,
}: YouTubeHubProps) {
  const [input, setInput] = useState(activeQuery);

  useEffect(() => {
    setInput(activeQuery);
  }, [activeQuery]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    onSearchOrLink(input.trim());
  };

  return (
    <section className="space-y-6">
      {/* Real Ad-Free YouTube Theater Header */}
      <div className="p-5 sm:p-6 rounded-2xl bg-gradient-to-br from-[#171215] via-[#121419] to-[#11151B] border border-red-500/20 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-red-500/15 border border-red-500/30 flex items-center justify-center">
              <YouTubeBrandIcon size={24} />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="font-display text-xl sm:text-2xl font-bold text-white tracking-tight">
                  YouTube Ad-Free Player
                </h1>
                <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                  No Ads · Auto-Next
                </span>
              </div>
              <p className="text-xs text-zinc-400 mt-0.5">
                Search any song or paste a YouTube playlist link — plays ad-free with Auto-Next &amp; PIN 1234 screen lock
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {currentTrack?.kind === 'video' && (
              <button
                type="button"
                onClick={onOpenNowPlaying}
                className="h-10 px-3.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100 text-xs font-medium inline-flex items-center gap-1.5 border border-white/[0.08]"
              >
                <Film size={14} className="text-red-400" />
                <span>{isPlaying ? 'Now Watching' : 'Open Video'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onLockScreen}
              className={`h-10 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors shadow-sm ${
                screenLocked
                  ? 'bg-red-500 text-white'
                  : 'bg-red-500/15 hover:bg-red-500/25 text-red-300 border border-red-500/35'
              }`}
            >
              <Lock size={14} />
              <span>{screenLocked ? 'Locked (1234)' : 'Lock Screen (PIN 1234)'}</span>
            </button>
          </div>
        </div>

        {/* Dedicated YouTube Search / Paste Link Bar */}
        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search
              size={16}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500 pointer-events-none"
            />
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Search YouTube song/video OR paste YouTube video / playlist link..."
              className="w-full h-11 pl-10 pr-16 rounded-xl bg-[#0B0C0E] border border-white/[0.1] text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-red-500 transition-colors"
            />
            {input && (
              <button
                type="button"
                onClick={() => setInput('')}
                className="absolute right-9 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08]"
                aria-label="Clear YouTube search"
              >
                <X size={14} />
              </button>
            )}
            <Link2
              size={15}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-600 pointer-events-none"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="h-11 px-5 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            {loading ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Play size={15} className="fill-white" />
            )}
            <span>Search &amp; Play</span>
          </button>
        </form>

        {/* Category Filter Pills */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {YT_CATEGORIES.map((cat) => {
            const active = activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setInput(cat.query);
                  onSelectCategory(cat.id, cat.query);
                }}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 border transition-colors ${
                  active
                    ? 'bg-red-600 text-white border-red-500'
                    : 'bg-white/[0.04] hover:bg-white/[0.09] text-zinc-300 border-white/[0.07]'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Integrated YouTube Active Deck + Inline Screen Lock (PIN 1234) */}
      {currentTrack && (
        <div className="p-3.5 sm:p-4 rounded-2xl bg-[#121419] border border-white/[0.09] flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onOpenNowPlaying}
            className="flex items-center gap-3 min-w-0 flex-1 text-left group"
          >
            <ArtworkImage
              src={currentTrack.artwork.medium || currentTrack.artwork.large}
              alt={currentTrack.title}
              className="w-12 h-12 rounded-xl object-cover shrink-0 border border-white/[0.08]"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 border border-red-500/30">
                  {currentTrack.kind === 'video' ? 'Ad-Free Video' : 'Audio Deck'}
                </span>
                {queueCount > 0 && (
                  <span className="text-[11px] text-emerald-300 font-medium">
                    {queueCount} in Auto-Next Playlist
                  </span>
                )}
              </div>
              <p className="text-sm font-semibold text-white truncate mt-0.5 group-hover:text-red-300 transition-colors">
                {currentTrack.title}
              </p>
              <p className="text-xs text-zinc-400 truncate">{currentTrack.artist}</p>
            </div>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {onPrev && (
              <button
                type="button"
                onClick={onPrev}
                className="w-10 h-10 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 flex items-center justify-center transition-colors"
                aria-label="Previous video"
                title="Previous"
              >
                <SkipBack size={16} />
              </button>
            )}
            {onTogglePlay && (
              <button
                type="button"
                onClick={onTogglePlay}
                className="w-10 h-10 rounded-xl bg-red-600 hover:bg-red-500 text-white flex items-center justify-center transition-colors"
                aria-label={isPlaying ? 'Pause' : 'Play'}
                title={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? (
                  <Pause size={16} className="fill-white" />
                ) : (
                  <Play size={16} className="fill-white ml-0.5" />
                )}
              </button>
            )}
            {onNext && (
              <button
                type="button"
                onClick={onNext}
                className="w-10 h-10 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 flex items-center justify-center transition-colors"
                aria-label="Next video"
                title="Next in Playlist"
              >
                <SkipForward size={16} />
              </button>
            )}

            <button
              type="button"
              onClick={onOpenNowPlaying}
              className="h-10 px-3.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.13] text-zinc-100 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Film size={14} className="text-red-400" />
              <span>Theater &amp; Playlist</span>
            </button>

            <button
              type="button"
              onClick={onLockScreen}
              className="h-10 px-3.5 rounded-xl bg-red-500/20 hover:bg-red-500/30 text-red-200 border border-red-500/35 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Lock size={14} />
              <span>Lock (1234)</span>
            </button>
          </div>
        </div>
      )}

      {/* Playlist Actions Row */}
      {!loading && videos.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              Ad-Free YouTube Playlist ({videos.length} Videos)
            </h2>
            <p className="text-xs text-zinc-400">
              Tap any video to watch ad-free — all following videos queue for seamless Auto-Next
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onQueueAll(videos)}
              className="h-9 px-3.5 rounded-xl text-xs font-medium bg-white/[0.06] hover:bg-white/[0.11] text-zinc-200 inline-flex items-center gap-1.5"
            >
              <ListPlus size={14} />
              <span>Queue All</span>
            </button>

            <button
              type="button"
              onClick={() => onPlayBgAudio(videos[0], videos)}
              className="h-9 px-3.5 rounded-xl text-xs font-medium bg-white/[0.06] hover:bg-white/[0.11] text-zinc-200 inline-flex items-center gap-1.5"
            >
              <Music size={14} />
              <span>Bg Audio Mix</span>
            </button>

            <button
              type="button"
              onClick={() => onPlayVideo(videos[0], videos)}
              className="h-9 px-4 rounded-xl text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-zinc-950 inline-flex items-center gap-1.5"
            >
              <Sparkles size={14} />
              <span>Play All Ad-Free Playlist</span>
            </button>
          </div>
        </div>
      )}

      {loading && (
        <div className="py-16 flex flex-col items-center justify-center gap-3 text-zinc-400">
          <Loader2 size={24} className="animate-spin text-red-400" />
          <p className="text-sm">Loading ad-free YouTube playlist...</p>
        </div>
      )}

      {error && !loading && (
        <div className="p-5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-sm text-rose-200">
          {error}
        </div>
      )}

      {!loading && videos.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {videos.map((vid) => {
            const isActive = currentTrack?.id === vid.id;
            return (
              <div
                key={`yt-hub-${vid.id}`}
                className={`rounded-2xl bg-[#121419] border overflow-hidden flex flex-col transition-colors ${
                  isActive
                    ? 'border-red-500/60 ring-1 ring-red-500/30'
                    : 'border-white/[0.07] hover:border-white/[0.15]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onPlayVideo(vid, videos)}
                  className="group relative aspect-video w-full overflow-hidden bg-black text-left"
                >
                  <ArtworkImage
                    src={vid.artwork.large || vid.artwork.medium}
                    alt={vid.title}
                    className="w-full h-full group-hover:scale-[1.03] transition-transform"
                  />
                  <span className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <span className="w-12 h-12 rounded-full bg-red-600 text-white flex items-center justify-center shadow-xl">
                      <Play size={20} className="fill-white ml-0.5" />
                    </span>
                  </span>

                  {isActive && (
                    <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-md bg-red-600 text-white text-[10px] font-semibold">
                      {isPlaying ? 'Playing Now' : 'Selected'}
                    </span>
                  )}

                  {vid.duration > 0 && (
                    <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/85 text-[11px] font-mono tabular-nums text-zinc-100">
                      {formatDuration(vid.duration)}
                    </span>
                  )}
                </button>

                <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-zinc-100 line-clamp-2 leading-snug">
                      {vid.title}
                    </p>
                    <p className="text-xs text-zinc-400 truncate mt-1">{vid.artist}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onPlayVideo(vid, videos)}
                      className="h-8 px-3 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-500 text-white inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Film size={12} />
                      <span>Watch Ad-Free</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onPlayBgAudio(vid, videos)}
                      className="h-8 px-3 rounded-lg text-xs font-medium bg-white/[0.07] hover:bg-white/[0.13] text-zinc-100 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Music size={12} />
                      <span>Bg Audio</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onAddToQueue(vid)}
                      className="h-8 px-2.5 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-white/[0.11] text-zinc-300 inline-flex items-center gap-1"
                      title="Add to Auto-Next Queue"
                    >
                      <ListPlus size={13} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
