import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import {
  ArrowLeftRight,
  ChevronDown,
  FileText,
  Film,
  Heart,
  ListMusic,
  Loader2,
  Lock,
  Mic2,
  Music,
  Pause,
  PictureInPicture2,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { AudioQuality, CrossfadeDuration, RepeatMode, Track } from '../types/music';
import { formatDuration } from '../utils/format';
import { ArtworkImage } from './ArtworkImage';
import { LyricsPanel } from './LyricsPanel';

export interface YouTubePlayerControls {
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
  setVolume: (vol0to1: number) => void;
  setMute: (muted: boolean) => void;
  setPlaybackRate: (rate: number) => void;
}

interface YTPlayerInstance {
  loadVideoById?: (id: string) => void;
  playVideo?: () => void;
  pauseVideo?: () => void;
  seekTo?: (seconds: number, allowSeekAhead: boolean) => void;
  setVolume?: (volume: number) => void;
  mute?: () => void;
  unMute?: () => void;
  setPlaybackRate?: (rate: number) => void;
  getCurrentTime?: () => number;
  getDuration?: () => number;
  getPlayerState?: () => number;
  destroy?: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          host?: string;
          videoId: string;
          width?: string | number;
          height?: string | number;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (e: { target: YTPlayerInstance }) => void;
            onStateChange?: (e: { data: number; target: YTPlayerInstance }) => void;
            onError?: (e?: { data?: number; target?: YTPlayerInstance }) => void;
          };
        }
      ) => YTPlayerInstance;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiLoadPromise: Promise<void> | null = null;
export function ensureYouTubeIframeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiLoadPromise) return ytApiLoadPromise;

  ytApiLoadPromise = new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      resolve();
    };
    const timeoutId = window.setTimeout(finish, 5000);
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      finish();
    };
    const existing = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = finish;
      document.head.appendChild(script);
    }
  });
  return ytApiLoadPromise;
}

interface NowPlayingSheetProps {
  open: boolean;
  track: Track | null;
  streamUrl: string;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  shuffle: boolean;
  repeat: RepeatMode;
  quality: AudioQuality;
  crossfadeSec?: CrossfadeDuration;
  isCrossfading?: boolean;
  volume: number;
  isMuted: boolean;
  isFavorite: boolean;
  queue?: Track[];
  videoRef?: RefObject<HTMLVideoElement | null>;
  isVideoAudioOnly?: boolean;
  bgHandoffActive?: boolean;
  onToggleVideoAudioOnly?: () => void;
  onPlayQueueItem?: (track: Track, index: number) => void;
  onClose: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (time: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onSelectQuality: (q: AudioQuality) => void;
  onCycleCrossfade?: () => void;
  eqActive?: boolean;
  eqPresetLabel?: string;
  onOpenEqualizer?: () => void;
  onOpenLyricsOverlay?: () => void;
  onLockScreen?: () => void;
  onVolumeChange: (v: number) => void;
  onToggleMute: () => void;
  onToggleFavorite: () => void;
  onOpenArtist?: (artistId: string, artistName: string) => void;
  ytControlRef?: MutableRefObject<YouTubePlayerControls | null>;
  dmControlRef?: MutableRefObject<YouTubePlayerControls | null>;
  onYtTimeUpdate?: (current: number, dur: number) => void;
  onEmbedLoaded?: () => void;
  onEmbedEnded?: () => void;
  onEmbedFallback?: (track: Track) => void;
  onEmbedPlayState?: (playing: boolean) => void;
  onEmbedWaiting?: (waiting: boolean) => void;
}

const QUALITIES: AudioQuality[] = ['320kbps', '160kbps', '96kbps'];

export function NowPlayingSheet({
  open,
  track,
  streamUrl,
  isPlaying,
  isBuffering,
  currentTime,
  duration,
  shuffle,
  repeat,
  quality,
  crossfadeSec = 5,
  isCrossfading = false,
  volume,
  isMuted,
  isFavorite,
  queue = [],
  videoRef,
  isVideoAudioOnly = false,
  bgHandoffActive = false,
  onToggleVideoAudioOnly,
  onPlayQueueItem,
  onClose,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onToggleShuffle,
  onCycleRepeat,
  onSelectQuality,
  onCycleCrossfade,
  eqActive = false,
  eqPresetLabel,
  onOpenEqualizer,
  onOpenLyricsOverlay,
  onLockScreen,
  onVolumeChange,
  onToggleMute,
  onToggleFavorite,
  onOpenArtist,
  ytControlRef,
  dmControlRef,
  onYtTimeUpdate,
  onEmbedLoaded,
  onEmbedEnded,
  onEmbedFallback,
  onEmbedPlayState,
  onEmbedWaiting,
}: NowPlayingSheetProps) {
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const loadedYtIdRef = useRef<string>('');
  const dmIframeRef = useRef<HTMLIFrameElement | null>(null);
  const dmTimeRef = useRef({ cur: 0, dur: 0 });
  const [showDesktopLyrics, setShowDesktopLyrics] = useState(true);
  const [desktopSideTab, setDesktopSideTab] = useState<'lyrics' | 'playlist'>('lyrics');
  const [mobileAudioView, setMobileAudioView] = useState<'media' | 'lyrics' | 'playlist'>('media');

  const callbacksRef = useRef({
    onEmbedEnded,
    onEmbedFallback,
    onEmbedPlayState,
    onEmbedWaiting,
    onEmbedLoaded,
    onYtTimeUpdate,
    track,
    volume,
    isMuted,
    isVideoAudioOnly,
    bgHandoffActive,
  });
  callbacksRef.current = {
    onEmbedEnded,
    onEmbedFallback,
    onEmbedPlayState,
    onEmbedWaiting,
    onEmbedLoaded,
    onYtTimeUpdate,
    track,
    volume,
    isMuted,
    isVideoAudioOnly,
    bgHandoffActive,
  };

  const isYoutube = streamUrl.startsWith('yt://');
  const ytId = isYoutube ? streamUrl.slice(5) : '';
  const isDmEmbed = streamUrl.startsWith('dm-embed://');
  const dmEmbedId = isDmEmbed ? streamUrl.slice(11) : '';

  useEffect(() => {
    const vid = videoRef?.current as (HTMLVideoElement & { autoPictureInPicture?: boolean }) | null;
    if (vid && 'autoPictureInPicture' in vid) {
      vid.autoPictureInPicture = true;
    }
  }, [videoRef, streamUrl]);

  useEffect(() => {
    if (track?.kind === 'video' && queue.length > 0) {
      setDesktopSideTab('playlist');
    }
  }, [track?.id, track?.kind, queue.length]);

  // Ad-free YouTube Theater & Audio bridge: cleanly instantiate per ytId with muted-unlock watchdog
  useEffect(() => {
    if (ytPlayerRef.current) {
      try {
        ytPlayerRef.current.destroy?.();
      } catch {
        // ignore
      }
      ytPlayerRef.current = null;
    }

    if (!isYoutube || !ytId) {
      loadedYtIdRef.current = '';
      if (ytControlRef) ytControlRef.current = null;
      return;
    }

    let cancelled = false;
    let watchdogTimer: number | null = null;
    let stallTimer: number | null = null;
    let startedPlayback = false;
    let usedMutedKickstart = false;
    loadedYtIdRef.current = ytId;

    const bindControls = (player: YTPlayerInstance) => {
      if (!ytControlRef) return;
      ytControlRef.current = {
        play: () => {
          if (!callbacksRef.current.isMuted) {
            player.unMute?.();
            player.setVolume?.(Math.round(callbacksRef.current.volume * 100));
          }
          player.playVideo?.();
        },
        pause: () => player.pauseVideo?.(),
        seekTo: (s: number) => player.seekTo?.(s, true),
        setVolume: (v: number) => player.setVolume?.(Math.round(v * 100)),
        setMute: (m: boolean) => (m ? player.mute?.() : player.unMute?.()),
        setPlaybackRate: (r: number) => player.setPlaybackRate?.(r),
      };
    };

    ensureYouTubeIframeApi().then(() => {
      if (cancelled || loadedYtIdRef.current !== ytId || !ytContainerRef.current) {
        return;
      }
      if (!window.YT?.Player) {
        callbacksRef.current.onEmbedWaiting?.(false);
        if (callbacksRef.current.onEmbedFallback && callbacksRef.current.track) {
          callbacksRef.current.onEmbedFallback(callbacksRef.current.track);
        }
        return;
      }
      ytContainerRef.current.innerHTML = '';
      const targetDiv = document.createElement('div');
      targetDiv.style.width = '100%';
      targetDiv.style.height = '100%';
      ytContainerRef.current.appendChild(targetDiv);

      const shouldAutoplay = !callbacksRef.current.bgHandoffActive;

      const player = new window.YT.Player(targetDiv, {
        videoId: ytId,
        width: '100%',
        height: '100%',
        playerVars: {
          autoplay: shouldAutoplay ? 1 : 0,
          controls: 0,
          disablekb: 1,
          enablejsapi: 1,
          fs: 0,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          iv_load_policy: 3,
        },
        events: {
          onReady: (e) => {
            if (cancelled || loadedYtIdRef.current !== ytId) return;
            const p = e.target;
            p.setVolume?.(Math.round(callbacksRef.current.volume * 100));
            if (callbacksRef.current.isMuted) p.mute?.();
            else p.unMute?.();

            if (!callbacksRef.current.bgHandoffActive) {
              p.playVideo?.();
              // Watchdog: if strict browser policy blocked unmuted iframe autoplay, kickstart muted & restore unmute
              watchdogTimer = window.setTimeout(() => {
                if (cancelled || loadedYtIdRef.current !== ytId || startedPlayback) return;
                if (callbacksRef.current.bgHandoffActive) return;
                const state = p.getPlayerState?.();
                if (state !== 1 && state !== 3) {
                  usedMutedKickstart = true;
                  p.mute?.();
                  p.playVideo?.();
                }
              }, 600);
              stallTimer = window.setTimeout(() => {
                if (cancelled || loadedYtIdRef.current !== ytId || startedPlayback) return;
                if (callbacksRef.current.bgHandoffActive) return;
                const state = p.getPlayerState?.();
                if (state !== 1) {
                  callbacksRef.current.onEmbedWaiting?.(false);
                  if (state === -1 || state === 2 || state === undefined) {
                    callbacksRef.current.onEmbedPlayState?.(false);
                  }
                }
              }, 4500);
            } else {
              p.pauseVideo?.();
            }
            callbacksRef.current.onEmbedWaiting?.(false);
            callbacksRef.current.onEmbedLoaded?.();
          },
          onStateChange: (e) => {
            if (cancelled || loadedYtIdRef.current !== ytId) return;
            if (e.data === 1) {
              if (callbacksRef.current.bgHandoffActive) {
                e.target.pauseVideo?.();
                return;
              }
              startedPlayback = true;
              if (watchdogTimer !== null) {
                window.clearTimeout(watchdogTimer);
                watchdogTimer = null;
              }
              if (stallTimer !== null) {
                window.clearTimeout(stallTimer);
                stallTimer = null;
              }
              if (usedMutedKickstart && !callbacksRef.current.isMuted) {
                usedMutedKickstart = false;
                window.setTimeout(() => {
                  if (cancelled || loadedYtIdRef.current !== ytId) return;
                  e.target.unMute?.();
                  e.target.setVolume?.(Math.round(callbacksRef.current.volume * 100));
                }, 180);
              }
              callbacksRef.current.onEmbedWaiting?.(false);
              callbacksRef.current.onEmbedPlayState?.(true);
              const d = e.target.getDuration?.() || 0;
              const t = e.target.getCurrentTime?.() || 0;
              if (d > 0) callbacksRef.current.onYtTimeUpdate?.(t, d);
            } else if (e.data === 2) {
              callbacksRef.current.onEmbedWaiting?.(false);
              callbacksRef.current.onEmbedPlayState?.(false);
            } else if (e.data === 3) {
              callbacksRef.current.onEmbedWaiting?.(true);
            } else if (e.data === 0) {
              callbacksRef.current.onEmbedEnded?.();
            }
          },
          onError: () => {
            if (cancelled || loadedYtIdRef.current !== ytId) return;
            if (watchdogTimer !== null) {
              window.clearTimeout(watchdogTimer);
              watchdogTimer = null;
            }
            if (stallTimer !== null) {
              window.clearTimeout(stallTimer);
              stallTimer = null;
            }
            callbacksRef.current.onEmbedWaiting?.(false);
            if (callbacksRef.current.onEmbedFallback && callbacksRef.current.track) {
              callbacksRef.current.onEmbedFallback(callbacksRef.current.track);
            } else {
              callbacksRef.current.onEmbedEnded?.();
            }
          },
        },
      });
      ytPlayerRef.current = player;
      bindControls(player);
    });

    return () => {
      cancelled = true;
      if (watchdogTimer !== null) {
        window.clearTimeout(watchdogTimer);
      }
      if (stallTimer !== null) {
        window.clearTimeout(stallTimer);
      }
    };
  }, [isYoutube, ytId, ytControlRef]);

  useEffect(() => {
    if (!isYoutube || !isPlaying) return;
    const id = setInterval(() => {
      const p = ytPlayerRef.current;
      if (!p) return;
      const cur = p.getCurrentTime?.() || 0;
      const dur = p.getDuration?.() || 0;
      callbacksRef.current.onYtTimeUpdate?.(cur, dur);
    }, 500);
    return () => clearInterval(id);
  }, [isYoutube, isPlaying]);

  // Invisible audio-only Dailymotion bridge when live AAC stream is unavailable (e.g. static deploy)
  useEffect(() => {
    if (!isDmEmbed || !dmEmbedId) {
      if (dmControlRef) dmControlRef.current = null;
      dmTimeRef.current = { cur: 0, dur: 0 };
      return;
    }

    const sendDmCommand = (command: string, parameters?: unknown[]) => {
      const win = dmIframeRef.current?.contentWindow;
      if (!win) return;
      try {
        win.postMessage(
          JSON.stringify(parameters ? { command, parameters } : { command }),
          'https://www.dailymotion.com'
        );
      } catch {
        // ignore cross-origin timing
      }
    };

    if (dmControlRef) {
      dmControlRef.current = {
        play: () => sendDmCommand('play'),
        pause: () => sendDmCommand('pause'),
        seekTo: (s: number) => sendDmCommand('seek', [Math.max(0, s)]),
        setVolume: (v: number) => sendDmCommand('volume', [Math.max(0, Math.min(1, v))]),
        setMute: (m: boolean) => sendDmCommand('muted', [m]),
        setPlaybackRate: () => {},
      };
    }

    const onMessage = (event: MessageEvent) => {
      if (!event.origin.includes('dailymotion.com')) return;
      let payload: Record<string, unknown> | null = null;
      if (typeof event.data === 'string') {
        try {
          payload = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          const params = new URLSearchParams(event.data);
          const evName = params.get('event');
          if (evName) {
            payload = {
              event: evName,
              time: params.get('time'),
              duration: params.get('duration'),
            };
          }
        }
      } else if (event.data && typeof event.data === 'object') {
        payload = event.data as Record<string, unknown>;
      }
      if (!payload) return;

      const ev = String(payload.event || '');
      if (ev === 'apiready') {
        sendDmCommand('volume', [callbacksRef.current.volume]);
        sendDmCommand('muted', [callbacksRef.current.isMuted]);
        if (callbacksRef.current.bgHandoffActive) {
          sendDmCommand('pause');
        }
        callbacksRef.current.onEmbedWaiting?.(false);
        callbacksRef.current.onEmbedLoaded?.();
      } else if (ev === 'timeupdate') {
        const cur = Number(payload.time);
        if (Number.isFinite(cur)) {
          dmTimeRef.current.cur = cur;
          callbacksRef.current.onYtTimeUpdate?.(cur, dmTimeRef.current.dur);
        }
      } else if (ev === 'durationchange') {
        const dur = Number(payload.duration);
        if (Number.isFinite(dur) && dur > 0) {
          dmTimeRef.current.dur = dur;
          callbacksRef.current.onYtTimeUpdate?.(dmTimeRef.current.cur, dur);
        }
      } else if (ev === 'play' || ev === 'playing') {
        if (callbacksRef.current.bgHandoffActive) {
          sendDmCommand('pause');
          return;
        }
        callbacksRef.current.onEmbedWaiting?.(false);
        callbacksRef.current.onEmbedPlayState?.(true);
      } else if (ev === 'pause') {
        callbacksRef.current.onEmbedPlayState?.(false);
      } else if (ev === 'waiting' || ev === 'stalled') {
        callbacksRef.current.onEmbedWaiting?.(true);
      } else if (ev === 'end' || ev === 'ended' || ev === 'video_end') {
        callbacksRef.current.onEmbedEnded?.();
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [isDmEmbed, dmEmbedId, dmControlRef]);

  if (!track) return null;

  const effectiveDuration = duration || track.duration || 0;
  const progressPercent =
    effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;

  const launchDisplay =
    track.releaseDate && track.releaseDate !== 'Unknown'
      ? track.releaseDate
      : track.year || 'Unknown';

  const isVideoTrack = track.kind === 'video';
  const showVisualVideoStage = isVideoTrack && !isVideoAudioOnly;
  const isNativeVideoStream =
    showVisualVideoStage && !isYoutube && !isDmEmbed;

  const handlePiP = async () => {
    const vid = videoRef?.current;
    if (!vid || !('pictureInPictureEnabled' in document)) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await vid.requestPictureInPicture();
      }
    } catch {
      // browser blocked or unsupported PiP
    }
  };

  return (
    <div
      className={`fixed inset-0 z-50 bg-[#0B0C0E] flex flex-col overflow-y-auto transition-opacity duration-200 ${
        open ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
      }`}
      role="dialog"
      aria-modal={open}
      aria-hidden={!open}
      aria-label={`Now playing: ${track.title}`}
    >
      {/* Atmospheric cover backdrop */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        {track.artwork.large && (
          <img
            src={track.artwork.large}
            alt=""
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover opacity-20 blur-3xl scale-110"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-[#0B0C0E]/75 via-[#0B0C0E]/88 to-[#0B0C0E]" />
      </div>

      {/* Top bar */}
      <header
        className={`relative z-10 flex items-center justify-between px-4 sm:px-8 py-4 w-full mx-auto ${
          showDesktopLyrics ? 'max-w-6xl' : 'max-w-4xl'
        }`}
      >
        <button
          type="button"
          onClick={onClose}
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-300 hover:text-white hover:bg-white/[0.08] transition-colors"
          aria-label="Minimize player"
        >
          <ChevronDown size={24} />
        </button>

        <span className="text-xs font-medium text-zinc-400 tracking-wide truncate px-2">
          {isVideoTrack
            ? isVideoAudioOnly
              ? 'Background Audio Mode · Screen-Off Ready'
              : 'Ad-Free Video Playlist · Auto Background Play'
            : 'Ad-Free Music · Background & Screen-Off Ready'}
        </span>

        <div className="flex items-center gap-1.5 shrink-0">
          {onLockScreen && (
            <button
              type="button"
              onClick={onLockScreen}
              className="min-h-[42px] px-3 inline-flex items-center gap-1.5 rounded-xl text-xs font-semibold text-red-300 bg-red-500/15 hover:bg-red-500/25 border border-red-500/35 transition-colors whitespace-nowrap shrink-0"
              title="Lock Screen (PIN 1234 required to unlock)"
            >
              <Lock size={14} />
              <span className="hidden sm:inline">Lock Screen</span>
            </button>
          )}
          {onOpenLyricsOverlay && (
            <button
              type="button"
              onClick={onOpenLyricsOverlay}
              className="min-h-[42px] px-3 inline-flex items-center gap-1.5 rounded-xl text-xs font-medium text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 transition-colors whitespace-nowrap shrink-0"
              title="Open full-screen Karaoke Lyrics overlay"
            >
              <Mic2 size={14} />
              <span className="hidden sm:inline">Karaoke</span>
            </button>
          )}
          {isVideoTrack && onToggleVideoAudioOnly && (
            <button
              type="button"
              onClick={onToggleVideoAudioOnly}
              className={`min-h-[42px] px-3 inline-flex items-center gap-1.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                isVideoAudioOnly
                  ? 'bg-emerald-500 text-zinc-950 font-semibold'
                  : 'text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/25'
              }`}
            >
              {isVideoAudioOnly ? <Film size={15} /> : <Music size={15} />}
              <span className="hidden sm:inline">
                {isVideoAudioOnly ? 'Back to Video' : 'Audio Mode'}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setShowDesktopLyrics((v) => !v);
              setMobileAudioView((v) => (v === 'lyrics' ? 'media' : 'lyrics'));
            }}
            className={`hidden lg:inline-flex min-h-[42px] px-3 items-center gap-1.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              showDesktopLyrics
                ? 'text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/20'
                : 'text-zinc-300 hover:text-white hover:bg-white/[0.08]'
            }`}
            aria-pressed={showDesktopLyrics}
            aria-label={showDesktopLyrics ? 'Hide side panel' : 'Show side panel'}
          >
            <FileText size={16} />
            <span>{queue.length > 0 ? 'Lyrics & Playlist' : 'Lyrics'}</span>
          </button>
          <button
            type="button"
            onClick={onToggleFavorite}
            className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl transition-colors ${
              isFavorite
                ? 'text-emerald-400 hover:bg-white/[0.08]'
                : 'text-zinc-400 hover:text-white hover:bg-white/[0.08]'
            }`}
            aria-label={isFavorite ? 'Remove from favorites' : 'Save to favorites'}
          >
            <Heart size={20} className={isFavorite ? 'fill-emerald-400' : ''} />
          </button>
        </div>
      </header>

      {/* Main focal media + playlist/lyrics view */}
      <div
        className={`relative z-10 flex-1 w-full mx-auto px-4 sm:px-8 pb-10 pt-2 ${
          showDesktopLyrics
            ? 'max-w-6xl grid grid-cols-1 lg:grid-cols-[1fr_420px] gap-8 items-start lg:items-center'
            : 'max-w-3xl flex flex-col items-center justify-center'
        }`}
      >
        <div className="w-full flex flex-col items-center">
          {/* Mobile segmented switch for Media vs Synced Lyrics vs Playlist */}
          <div className="lg:hidden mb-4 flex items-center gap-1 p-1 rounded-xl bg-white/[0.06] border border-white/[0.08]">
            <button
              type="button"
              onClick={() => setMobileAudioView('media')}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                mobileAudioView === 'media'
                  ? 'bg-emerald-500 text-zinc-950 font-semibold'
                  : 'text-zinc-300 hover:text-white'
              }`}
            >
              {showVisualVideoStage ? 'Video' : 'Cover'}
            </button>
            <button
              type="button"
              onClick={() => setMobileAudioView('lyrics')}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                mobileAudioView === 'lyrics'
                  ? 'bg-emerald-500 text-zinc-950 font-semibold'
                  : 'text-zinc-300 hover:text-white'
              }`}
            >
              <FileText size={13} />
              <span>Lyrics</span>
            </button>
            {queue.length > 0 && (
              <button
                type="button"
                onClick={() => setMobileAudioView('playlist')}
                className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  mobileAudioView === 'playlist'
                    ? 'bg-emerald-500 text-zinc-950 font-semibold'
                    : 'text-zinc-300 hover:text-white'
                }`}
              >
                <ListMusic size={13} />
                <span>Playlist ({queue.length})</span>
              </button>
            )}
          </div>

          {mobileAudioView === 'lyrics' && (
            <div className="w-full max-w-lg lg:hidden">
              <LyricsPanel
                track={track}
                currentTime={currentTime}
                onSeek={onSeek}
                className="h-[340px]"
              />
            </div>
          )}

          {mobileAudioView === 'playlist' && (
            <div className="w-full max-w-lg lg:hidden rounded-2xl bg-[#121419]/90 border border-white/[0.08] p-4 h-[340px] overflow-y-auto space-y-2">
              <p className="text-xs font-medium text-emerald-400 mb-2">
                Up Next in Playlist ({queue.length})
              </p>
              {queue.map((qItem, qIdx) => (
                <button
                  key={`${qItem.id}-${qIdx}`}
                  type="button"
                  onClick={() => onPlayQueueItem?.(qItem, qIdx)}
                  className="w-full flex items-center gap-3 p-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-left transition-colors"
                >
                  <ArtworkImage
                    src={qItem.artwork.small || qItem.artwork.medium}
                    alt={qItem.title}
                    className="w-11 h-11 rounded-lg shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-zinc-100 truncate">{qItem.title}</p>
                    <p className="text-[11px] text-zinc-400 truncate">{qItem.artist}</p>
                  </div>
                </button>
              ))}
            </div>
          )}

          {/* Persistent Media Stage + Seamless Audio-Only Bridges (never display:none so mobile OS preserves playback) */}
          <div
            className={
              mobileAudioView !== 'media'
                ? 'fixed bottom-0 right-0 w-[220px] h-[220px] opacity-[0.001] pointer-events-none overflow-hidden -z-10 lg:static lg:w-full lg:h-auto lg:opacity-100 lg:pointer-events-auto lg:z-auto'
                : 'w-full'
            }
          >
            {/* 16:9 Stage when showing Visual Video */}
            <div
              className={
                showVisualVideoStage
                  ? 'relative w-full max-w-2xl mx-auto aspect-video rounded-2xl overflow-hidden bg-black shadow-2xl border border-white/[0.1]'
                  : 'fixed bottom-0 right-0 w-[220px] h-[220px] opacity-[0.001] pointer-events-none overflow-hidden -z-10'
              }
            >
              <video
                ref={videoRef}
                crossOrigin="anonymous"
                playsInline
                className={
                  isNativeVideoStream
                    ? 'w-full h-full object-contain'
                    : 'w-px h-px opacity-0 pointer-events-none absolute'
                }
              />
              {isNativeVideoStream && (
                <button
                  type="button"
                  onClick={handlePiP}
                  className="absolute top-3 right-3 h-9 px-2.5 rounded-lg bg-black/70 hover:bg-black/90 text-white text-xs inline-flex items-center gap-1.5 border border-white/15 backdrop-blur-sm"
                  title="Picture in Picture"
                >
                  <PictureInPicture2 size={14} />
                  <span>PiP</span>
                </button>
              )}
            </div>

            {/* Single persistent YouTube container (>=200px off-stage so browsers allow iframe autoplay in Audio Mode) */}
            {isYoutube && (
              <div
                className={
                  showVisualVideoStage
                    ? 'relative w-full max-w-2xl mx-auto aspect-video rounded-2xl overflow-hidden bg-black shadow-2xl border border-white/[0.1]'
                    : 'fixed bottom-0 right-0 w-[220px] h-[220px] opacity-[0.001] pointer-events-none overflow-hidden -z-10'
                }
              >
                <div ref={ytContainerRef} className="w-full h-full" />
                {showVisualVideoStage && isPlaying && (
                  <button
                    type="button"
                    onClick={onTogglePlay}
                    className="absolute inset-0 w-full h-full bg-transparent cursor-pointer"
                    aria-label="Pause video"
                  />
                )}
                {showVisualVideoStage && !isPlaying && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!isMuted) {
                        ytPlayerRef.current?.unMute?.();
                        ytPlayerRef.current?.setVolume?.(Math.round(volume * 100));
                      }
                      ytPlayerRef.current?.playVideo?.();
                      onTogglePlay();
                    }}
                    className="absolute inset-0 w-full h-full bg-black/35 flex items-center justify-center cursor-pointer transition-colors hover:bg-black/45"
                    aria-label="Play YouTube video"
                  >
                    <span className="w-16 h-16 rounded-full bg-red-600 text-white flex items-center justify-center shadow-2xl border border-white/20">
                      <Play size={28} className="fill-white ml-1" />
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* Single persistent Dailymotion container for DM embed playback */}
            {isDmEmbed && (
              <div
                className={
                  showVisualVideoStage
                    ? 'relative w-full max-w-2xl mx-auto aspect-video rounded-2xl overflow-hidden bg-black shadow-2xl border border-white/[0.1]'
                    : 'fixed bottom-0 right-0 w-[220px] h-[220px] opacity-[0.001] pointer-events-none overflow-hidden -z-10'
                }
              >
                <iframe
                  ref={dmIframeRef}
                  key={dmEmbedId}
                  src={`https://www.dailymotion.com/embed/video/${encodeURIComponent(
                    dmEmbedId
                  )}?autoplay=1&queue-enable=false&api=postMessage`}
                  title={track.title}
                  allow="autoplay; fullscreen; picture-in-picture"
                  className="w-full h-full border-0"
                />
              </div>
            )}

            {/* Inline Ad-Free YouTube Screen Lock & Playlist Quick Bar directly inside Video Theater */}
            {showVisualVideoStage && isVideoTrack && (
              <div className="mt-3 max-w-2xl mx-auto flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#13161D]/90 border border-white/[0.08]">
                <span className="text-[11px] font-medium text-zinc-400">
                  Ad-Free Theater · {queue.length > 0 ? `${queue.length} in Playlist` : 'Auto-Next Ready'}
                </span>

                <div className="flex items-center gap-1.5 flex-wrap">
                  {onLockScreen && (
                    <button
                      type="button"
                      onClick={onLockScreen}
                      className="h-8 px-3 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                    >
                      <Lock size={13} />
                      <span>Lock Screen (PIN 1234)</span>
                    </button>
                  )}
                  {onToggleVideoAudioOnly && (
                    <button
                      type="button"
                      onClick={onToggleVideoAudioOnly}
                      className="h-8 px-3 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                    >
                      <Music size={13} />
                      <span>Bg Audio</span>
                    </button>
                  )}
                  {queue.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowDesktopLyrics(true);
                        setDesktopSideTab('playlist');
                        setMobileAudioView('playlist');
                      }}
                      className="h-8 px-3 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                    >
                      <ListMusic size={13} />
                      <span>Playlist ({queue.length})</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Album Cover when in Audio Mode or Audio Track */}
            {!showVisualVideoStage && (
              <div className="w-full max-w-[330px] mx-auto aspect-square rounded-2xl overflow-hidden shadow-2xl border border-white/[0.08]">
                <ArtworkImage
                  src={track.artwork.large || track.artwork.medium}
                  alt={`${track.title} album artwork`}
                  className="w-full h-full"
                  iconSize={48}
                />
              </div>
            )}
          </div>

          <div className="w-full mt-5 max-w-lg text-center">
            <h2 className="text-xl sm:text-2xl font-display font-semibold text-white tracking-tight text-balance">
              {track.title}
            </h2>
            <p className="text-sm text-zinc-300 mt-1 truncate">{track.artist}</p>
            <p className="text-xs text-zinc-400 mt-1 truncate">
              <span>Album: {track.album}</span>
              <span className="mx-1.5 text-zinc-600" aria-hidden="true">
                ·
              </span>
              <span className="font-mono tabular-nums">Launched {launchDisplay}</span>
              {track.language && (
                <>
                  <span className="mx-1.5 text-zinc-600" aria-hidden="true">
                    ·
                  </span>
                  <span>{track.language}</span>
                </>
              )}
            </p>

            {onOpenArtist && (
              <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenArtist(
                      track.primaryArtistId || '',
                      track.primaryArtistName || track.artist.split(',')[0].trim()
                    );
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 hover:text-white bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.08] transition-colors"
                >
                  <Mic2 size={13} />
                  <span>More songs by this artist</span>
                </button>
              </div>
            )}
          </div>

          {/* Scrubber */}
          <div className="w-full mt-5 max-w-lg">
            <input
              type="range"
              min={0}
              max={effectiveDuration || 100}
              step={0.5}
              value={Math.min(currentTime, effectiveDuration || 100)}
              onChange={(e) => onSeek(Number(e.target.value))}
              aria-label="Seek position"
              className="audio-range w-full h-5"
              style={{
                backgroundImage: `linear-gradient(to right, #34d399 ${progressPercent}%, rgba(255,255,255,0.16) ${progressPercent}%)`,
                backgroundSize: '100% 4px',
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'center',
              }}
            />
            <div className="flex items-center justify-between text-xs font-mono tabular-nums text-zinc-400 mt-1">
              <span>{formatDuration(currentTime)}</span>
              <span>{formatDuration(effectiveDuration)}</span>
            </div>
          </div>

          {/* Transport buttons */}
          <div className="w-full flex items-center justify-between mt-4 px-2 max-w-lg">
            <button
              type="button"
              onClick={onToggleShuffle}
              className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors ${
                shuffle ? 'text-emerald-400 bg-emerald-500/15' : 'text-zinc-400 hover:text-white'
              }`}
              aria-label="Toggle shuffle"
              aria-pressed={shuffle}
            >
              <Shuffle size={20} />
            </button>

            <button
              type="button"
              onClick={onPrev}
              className="min-h-[48px] min-w-[48px] flex items-center justify-center rounded-xl text-zinc-200 hover:text-white transition-colors"
              aria-label="Previous track"
            >
              <SkipBack size={26} className="fill-current" />
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              className="w-14 h-14 sm:w-16 sm:h-16 flex items-center justify-center rounded-full bg-emerald-500 hover:bg-emerald-400 text-zinc-950 transition-colors active:scale-95 shadow-lg"
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isBuffering ? (
                <Loader2 size={26} className="animate-spin" />
              ) : isPlaying ? (
                <Pause size={26} className="fill-zinc-950" />
              ) : (
                <Play size={26} className="fill-zinc-950 ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={onNext}
              className="min-h-[48px] min-w-[48px] flex items-center justify-center rounded-xl text-zinc-200 hover:text-white transition-colors"
              aria-label="Next track"
            >
              <SkipForward size={26} className="fill-current" />
            </button>

            <button
              type="button"
              onClick={onCycleRepeat}
              className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors ${
                repeat !== 'off'
                  ? 'text-emerald-400 bg-emerald-500/15'
                  : 'text-zinc-400 hover:text-white'
              }`}
              aria-label={`Repeat mode: ${repeat}`}
            >
              {repeat === 'one' ? <Repeat1 size={20} /> : <Repeat size={20} />}
            </button>
          </div>

          {/* Quality, Crossfade & Volume row */}
          <div className="w-full mt-6 pt-5 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-3 max-w-lg">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-1 p-1 rounded-lg bg-white/[0.05]">
                {QUALITIES.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => onSelectQuality(q)}
                    className={`px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      quality === q
                        ? 'bg-emerald-500 text-zinc-950 font-medium'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {q.replace('kbps', 'k')}
                  </button>
                ))}
              </div>

              {onCycleCrossfade && (
                <button
                  type="button"
                  onClick={onCycleCrossfade}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-mono tabular-nums inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap shrink-0 ${
                    isCrossfading
                      ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-semibold animate-pulse'
                      : crossfadeSec > 0
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20'
                        : 'bg-white/[0.05] text-zinc-400 border-white/[0.06] hover:text-zinc-200'
                  }`}
                  title="Cycle playlist crossfade overlap (Off / 3s / 5s / 8s)"
                >
                  <ArrowLeftRight size={13} />
                  <span>Fade {crossfadeSec === 0 ? 'Off' : `${crossfadeSec}s`}</span>
                </button>
              )}

              {onOpenEqualizer && (
                <button
                  type="button"
                  onClick={onOpenEqualizer}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap shrink-0 ${
                    eqActive
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/25'
                      : 'bg-white/[0.05] text-zinc-300 border-white/[0.06] hover:text-white hover:bg-white/[0.1]'
                  }`}
                  title="Open 10-band Audio Equalizer"
                >
                  <SlidersHorizontal size={13} />
                  <span>{eqActive && eqPresetLabel ? `EQ · ${eqPresetLabel}` : 'Equalizer'}</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onToggleMute}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-zinc-400 hover:text-white"
                aria-label={isMuted ? 'Unmute' : 'Mute'}
              >
                {isMuted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={isMuted ? 0 : volume}
                onChange={(e) => onVolumeChange(Number(e.target.value))}
                aria-label="Volume"
                className="audio-range w-24 h-4"
                style={{
                  backgroundImage: `linear-gradient(to right, #e4e4e7 ${(isMuted ? 0 : volume) * 100}%, rgba(255,255,255,0.16) ${(isMuted ? 0 : volume) * 100}%)`,
                  backgroundSize: '100% 4px',
                  backgroundRepeat: 'no-repeat',
                  backgroundPosition: 'center',
                }}
              />
            </div>
          </div>
        </div>

        {/* Right Side (Desktop): Real-Time Synced Lyrics & Video Playlist Up Next */}
        {showDesktopLyrics && (
          <div className="hidden lg:flex flex-col w-full gap-3">
            {queue.length > 0 && (
              <div className="flex items-center gap-1 p-1 rounded-xl bg-white/[0.05] border border-white/[0.08] self-start">
                <button
                  type="button"
                  onClick={() => setDesktopSideTab('lyrics')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                    desktopSideTab === 'lyrics'
                      ? 'bg-emerald-500 text-zinc-950 font-semibold'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  <FileText size={13} />
                  <span>Lyrics</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDesktopSideTab('playlist')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                    desktopSideTab === 'playlist'
                      ? 'bg-emerald-500 text-zinc-950 font-semibold'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  <ListMusic size={13} />
                  <span>Playlist ({queue.length})</span>
                </button>
              </div>
            )}

            {desktopSideTab === 'playlist' && queue.length > 0 ? (
              <div className="rounded-2xl bg-[#121419]/90 border border-white/[0.08] p-4 h-[540px] overflow-y-auto space-y-2">
                <p className="text-xs font-medium text-emerald-400 mb-2">
                  Up Next ({queue.length})
                </p>
                {queue.map((qItem, qIdx) => (
                  <button
                    key={`dt-${qItem.id}-${qIdx}`}
                    type="button"
                    onClick={() => onPlayQueueItem?.(qItem, qIdx)}
                    className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] text-left transition-colors"
                  >
                    <ArtworkImage
                      src={qItem.artwork.small || qItem.artwork.medium}
                      alt={qItem.title}
                      className="w-12 h-12 rounded-lg shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-zinc-100 truncate">
                        {qItem.title}
                      </p>
                      <p className="text-[11px] text-zinc-400 truncate mt-0.5">
                        {qItem.artist}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <LyricsPanel
                track={track}
                currentTime={currentTime}
                onSeek={onSeek}
                className={queue.length > 0 ? 'h-[540px]' : 'h-[580px]'}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
