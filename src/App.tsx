import Hls from 'hls.js';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  Compass,
  Disc3,
  Film,
  FolderOpen,
  Heart,
  Link2,
  ListMusic,
  ListPlus,
  Loader2,
  Mic2,
  Music,
  Pause,
  Play,
  Radio,
  Search,
  Shuffle,
  Sparkles,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import heroImage from './assets/images/hero_listening_room_1794531039131.jpg';
import { ArtworkImage } from './components/ArtworkImage';
import { NowPlayingSheet, type YouTubePlayerControls } from './components/NowPlayingSheet';
import { PlayerBar } from './components/PlayerBar';
import { TrackRow } from './components/TrackRow';
import type {
  AlbumSummary,
  AppView,
  ArtistSummary,
  AudioQuality,
  CollectionDetail,
  DiscoverPayload,
  EraFilter,
  PlaylistSummary,
  RepeatMode,
  ResolvedLinkResponse,
  SearchResponse,
  SortOrder,
  Track,
} from './types/music';
import { formatDuration, selectStreamUrl } from './utils/format';
import {
  fetchCollectionData,
  fetchDiscoverData,
  fetchMatchAudioData,
  fetchSearchData,
  fetchSuggestionsData,
  getCachedBackendStatus,
  resolveExternalLinkData,
} from './utils/musicClient';

const FAVORITES_STORAGE_KEY = 'swara_favorites_v1';
const QUALITY_STORAGE_KEY = 'swara_quality_v1';

const ERA_OPTIONS: Array<{ id: EraFilter; label: string }> = [
  { id: 'all', label: 'All Eras' },
  { id: 'classic', label: '1950s–70s' },
  { id: 'retro', label: '1980s–90s' },
  { id: 'modern', label: '2000s–10s' },
  { id: 'latest', label: '2020s–New' },
];

const QUICK_SEARCH_WORDS = [
  'Kishore Kumar',
  '90s Romantic',
  'Arijit Singh',
  'Baarish',
  'AR Rahman',
  'Sufi',
  'Lata Mangeshkar',
  '2025 Hits',
];

type SearchTab = 'all' | 'songs' | 'videos' | 'albums' | 'playlists' | 'artists' | 'similar';

function looksLikeMediaUrl(input: string): boolean {
  const clean = input.trim();
  if (!clean || /\s/.test(clean)) return false;
  if (/^(https?:\/\/|www\.)/i.test(clean)) return true;
  if (/^((music|m)\.)?youtube\.com\/|youtu\.be\/|dailymotion\.com\/|dai\.ly\//i.test(clean)) {
    return true;
  }
  return false;
}

function matchesEra(yearStr: string, era: EraFilter): boolean {
  if (era === 'all') return true;
  const year = parseInt(yearStr, 10);
  if (!Number.isFinite(year)) return false;
  if (era === 'classic') return year < 1980;
  if (era === 'retro') return year >= 1980 && year <= 1999;
  if (era === 'modern') return year >= 2000 && year <= 2019;
  if (era === 'latest') return year >= 2020;
  return true;
}

function sortTracksByOrder(list: Track[], order: SortOrder): Track[] {
  if (order === 'relevance') return list;
  return [...list].sort((a, b) => {
    const ya = parseInt(a.year, 10) || (order === 'oldest' ? 9999 : 0);
    const yb = parseInt(b.year, 10) || (order === 'oldest' ? 9999 : 0);
    return order === 'oldest' ? ya - yb : yb - ya;
  });
}

export default function App() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioHlsRef = useRef<Hls | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoHlsRef = useRef<Hls | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const playTrackRef = useRef<(track: Track, list?: Track[]) => void>(() => {});
  const playExternalRef = useRef<(track: Track, list?: Track[]) => Promise<void>>(async () => {});
  const handleNextRef = useRef<() => void>(() => {});
  const handlePrevRef = useRef<() => void>(() => {});
  const searchSeqRef = useRef(0);
  const playbackPosRef = useRef({ currentTime: 0, duration: 0 });
  const bgHandoffActiveRef = useRef(false);
  const bgShadowSyncRef = useRef(false);
  const matchedBgAudioRef = useRef<{ trackId: string; audioTrack: Track } | null>(null);
  const matchedBgAudioUrlRef = useRef('');
  const bgAudioCacheRef = useRef<Map<string, Track | null>>(new Map());
  const bgAudioInFlightRef = useRef<Map<string, Promise<Track | null>>>(new Map());
  const videoAudioOnlyRef = useRef(false);

  // Navigation & Catalog state
  const [view, setView] = useState<AppView>('discover');
  const [previousView, setPreviousView] = useState<AppView>('discover');
  const [discover, setDiscover] = useState<DiscoverPayload | null>(null);
  const [discoverLoading, setDiscoverLoading] = useState(true);
  const [discoverError, setDiscoverError] = useState('');

  // Search & External Link Importer state
  const [searchQuery, setSearchQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResponse | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchTab, setSearchTab] = useState<SearchTab>('all');
  const [eraFilter, setEraFilter] = useState<EraFilter>('all');
  const [selectedYear, setSelectedYear] = useState<string>('all');
  const [sortOrder, setSortOrder] = useState<SortOrder>('relevance');
  const [externalLinkUrl, setExternalLinkUrl] = useState('');
  const [importedLinkResult, setImportedLinkResult] = useState<ResolvedLinkResponse | null>(null);
  const [linkResolving, setLinkResolving] = useState(false);
  const [linkError, setLinkError] = useState('');

  // Collection detail (Album / Playlist / Singer)
  const [detail, setDetail] = useState<CollectionDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  // Favorites & Queue
  const [favorites, setFavorites] = useState<Track[]>(() => {
    try {
      const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Track[]) : [];
    } catch {
      return [];
    }
  });
  const [queue, setQueue] = useState<Track[]>([]);
  const [history, setHistory] = useState<Track[]>([]);
  const [autoplayRadio, setAutoplayRadio] = useState(true);

  // Playback state
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.85);
  const [isMuted, setIsMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const [quality, setQuality] = useState<AudioQuality>(() => {
    try {
      const saved = localStorage.getItem(QUALITY_STORAGE_KEY);
      if (saved === '320kbps' || saved === '160kbps' || saved === '96kbps') {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return '320kbps';
  });
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [videoAudioOnlyMode, setVideoAudioOnlyMode] = useState(false);
  const [toastMessage, setToastMessage] = useState('');
  const ytControlRef = useRef<YouTubePlayerControls | null>(null);
  const dmControlRef = useRef<YouTubePlayerControls | null>(null);
  const bgUnlockingRef = useRef(false);
  const isPlayingRef = useRef(false);
  const currentTrackIdRef = useRef<string | null>(null);
  const isEmbedTrackRef = useRef(false);
  const bgShieldAudioRef = useRef<HTMLAudioElement | null>(null);
  const silentLoopUrlRef = useRef<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const t = setTimeout(() => setToastMessage(''), 2600);
    return () => clearTimeout(t);
  }, [toastMessage]);

  useEffect(() => {
    try {
      localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favorites));
    } catch {
      // ignore quota errors
    }
  }, [favorites]);

  useEffect(() => {
    try {
      localStorage.setItem(QUALITY_STORAGE_KEY, quality);
    } catch {
      // ignore
    }
  }, [quality]);

  // Initial Discover fetch (works with Express backend or static GitHub Pages)
  useEffect(() => {
    let active = true;
    setDiscoverLoading(true);
    fetchDiscoverData()
      .then((data) => {
        if (!active) return;
        setDiscover(data);
        setDiscoverError('');
      })
      .catch(() => {
        if (!active) return;
        setDiscoverError('Unable to reach the music catalog. Try searching above.');
      })
      .finally(() => {
        if (active) setDiscoverLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const favoriteIds = useMemo(() => new Set(favorites.map((f) => f.id)), [favorites]);

  const toggleFavorite = useCallback(
    (track: Track) => {
      setFavorites((prev) => {
        const exists = prev.some((t) => t.id === track.id);
        if (exists) {
          showToast(`Removed "${track.title}" from Favorites`);
          return prev.filter((t) => t.id !== track.id);
        }
        showToast(`Saved "${track.title}" to Favorites`);
        return [track, ...prev];
      });
    },
    [showToast]
  );

  const addToQueue = useCallback(
    (track: Track) => {
      setQueue((prev) => [...prev, track]);
      showToast(`Added "${track.title}" to Up Next`);
    },
    [showToast]
  );

  const removeFromQueue = useCallback((index: number) => {
    setQueue((prev) => prev.filter((_, idx) => idx !== index));
  }, []);

  const getActiveMediaElement = useCallback((): HTMLMediaElement | null => {
    if (
      currentTrack?.kind === 'video' &&
      !videoAudioOnlyRef.current &&
      !bgHandoffActiveRef.current &&
      videoRef.current
    ) {
      return videoRef.current;
    }
    return audioRef.current;
  }, [currentTrack?.kind]);

  const attachMediaStream = useCallback(
    (
      el: HTMLMediaElement,
      url: string,
      hlsSlot: { current: Hls | null },
      shouldPlay: boolean,
      onFatalFallback?: () => void
    ) => {
      if (hlsSlot.current) {
        hlsSlot.current.destroy();
        hlsSlot.current = null;
      }

      const isHls =
        url.includes('/api/music/hls-manifest') || /\.m3u8(\?|$)/i.test(url);

      if (isHls && Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          maxBufferLength: 30,
        });
        hlsSlot.current = hls;
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (shouldPlay) {
            el.play().catch(() => {
              onFatalFallback?.();
            });
          }
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (data.fatal) {
            hls.destroy();
            if (hlsSlot.current === hls) hlsSlot.current = null;
            onFatalFallback?.();
          }
        });
        hls.loadSource(url);
        hls.attachMedia(el);
        return;
      }

      el.src = url;
      if (shouldPlay) {
        el.play().catch(() => {
          // Wait briefly for buffered readiness if mobile OS delayed initial decode
          const onCanPlayRetry = () => {
            el.removeEventListener('canplay', onCanPlayRetry);
            if (shouldPlay && el.paused && el.src === url) {
              el.play().catch(() => {
                onFatalFallback?.();
              });
            }
          };
          el.addEventListener('canplay', onCanPlayRetry, { once: true });
        });
      }
    },
    []
  );

  // Synchronously preserve mobile user-activation before any async audio lookup
  const primeAudioForBackground = useCallback(() => {
    const shield = bgShieldAudioRef.current;
    if (shield && silentLoopUrlRef.current) {
      if (shield.src !== silentLoopUrlRef.current) {
        shield.src = silentLoopUrlRef.current;
      }
      shield.volume = 0.025;
      if (shield.paused) {
        shield.play().catch(() => {});
      }
    }
    const audio = audioRef.current;
    if (
      audio &&
      audio.paused &&
      (!audio.currentSrc || audio.ended || Boolean(audio.error)) &&
      silentLoopUrlRef.current
    ) {
      bgUnlockingRef.current = true;
      audio.muted = true;
      audio.src = silentLoopUrlRef.current;
      audio
        .play()
        .then(() => {
          audio.muted = false;
          audio.volume = isMuted ? 0 : volume;
          bgUnlockingRef.current = false;
        })
        .catch(() => {
          audio.muted = false;
          audio.volume = isMuted ? 0 : volume;
          bgUnlockingRef.current = false;
        });
    }
  }, [isMuted, volume]);

  // Deduplicated, cached background-audio resolver for any video track
  const resolveBgAudioForTrack = useCallback((track: Track): Promise<Track | null> => {
    if (track.kind !== 'video') return Promise.resolve(track);
    if (bgAudioCacheRef.current.has(track.id)) {
      return Promise.resolve(bgAudioCacheRef.current.get(track.id) ?? null);
    }
    const existing = bgAudioInFlightRef.current.get(track.id);
    if (existing) return existing;

    const url = track.streams[0]?.url || '';
    const artistFirst = track.primaryArtistName || track.artist.split(',')[0].trim();
    const ytId = track.id.startsWith('yt-')
      ? track.id.slice(3)
      : url.startsWith('yt://')
        ? url.slice(5)
        : '';

    const dmFallback: Track | null =
      track.id.startsWith('dm-') && getCachedBackendStatus()
        ? {
            ...track,
            id: `dm-audio-${track.id.replace(/^dm-/, '')}`,
            kind: 'audio',
            streams: [
              {
                quality: '160kbps M4A',
                url: `/api/music/hls-audio?id=${encodeURIComponent(
                  track.id.replace(/^dm-/, '')
                )}&start=0`,
              },
            ],
          }
        : null;

    if (dmFallback) {
      bgAudioCacheRef.current.set(track.id, dmFallback);
    }

    const job = fetchMatchAudioData(track.title, artistFirst, track.duration || 0, ytId)
      .then((matched) => {
        const finalTrack = matched || dmFallback || null;
        bgAudioCacheRef.current.set(track.id, finalTrack);
        bgAudioInFlightRef.current.delete(track.id);
        return finalTrack;
      })
      .catch(() => {
        bgAudioInFlightRef.current.delete(track.id);
        return dmFallback;
      });

    bgAudioInFlightRef.current.set(track.id, job);
    return job;
  }, []);

  // Helper to pre-arm (muted) OR actively promote (unmuted) native <audio> without resetting play gesture
  const attachShadowOrHandoffAudio = useCallback(
    (bgUrl: string, seekSec: number, unmute: boolean, shouldPlay: boolean) => {
      const audio = audioRef.current;
      if (!audio || !bgUrl || bgUrl.startsWith('yt://') || bgUrl.startsWith('dm-embed://')) {
        return false;
      }
      bgUnlockingRef.current = false;
      audio.loop = false;
      audio.muted = !unmute;
      audio.volume = isMuted ? 0 : volume;

      if (matchedBgAudioUrlRef.current === bgUrl && (audio.src || audioHlsRef.current)) {
        if (
          seekSec > 0.5 &&
          Number.isFinite(audio.duration) &&
          Math.abs(audio.currentTime - seekSec) > 1.2 &&
          seekSec < audio.duration - 1.5
        ) {
          audio.currentTime = seekSec;
        }
        if (shouldPlay && audio.paused) {
          audio.play().catch(() => {});
        } else if (!shouldPlay && !audio.paused) {
          audio.pause();
        }
        return true;
      }

      matchedBgAudioUrlRef.current = bgUrl;
      attachMediaStream(audio, bgUrl, audioHlsRef, shouldPlay);
      if (seekSec > 1) {
        const applySeek = () => {
          audio.removeEventListener('loadedmetadata', applySeek);
          if (Number.isFinite(audio.duration) && seekSec < audio.duration - 2) {
            audio.currentTime = seekSec;
          }
        };
        audio.addEventListener('loadedmetadata', applySeek, { once: true });
      }
      return true;
    },
    [attachMediaStream, isMuted, volume]
  );

  // Core Play Track handler (Ad-Free Audio + Video Playlist + Pre-Armed Screen-Off Shadow Sync)
  const playTrack = useCallback(
    (track: Track, contextList?: Track[]) => {
      const url = selectStreamUrl(track, quality);
      if (!url) {
        showToast('No playable stream found for this item.');
        return;
      }

      const isEmbedStream = url.startsWith('yt://') || url.startsWith('dm-embed://');
      const isVideoItem = track.kind === 'video';

      // If clicking the exact same track, toggle play/pause
      if (currentTrack?.id === track.id) {
        if (bgHandoffActiveRef.current && audioRef.current) {
          if (audioRef.current.paused) audioRef.current.play().catch(() => {});
          else audioRef.current.pause();
          return;
        }
        if (url.startsWith('yt://') && ytControlRef.current) {
          if (isPlaying) ytControlRef.current.pause();
          else {
            primeAudioForBackground();
            ytControlRef.current.play();
          }
          return;
        }
        if (url.startsWith('dm-embed://') && dmControlRef.current) {
          if (isPlaying) dmControlRef.current.pause();
          else {
            primeAudioForBackground();
            dmControlRef.current.play();
          }
          return;
        }
        const el =
          isVideoItem && !videoAudioOnlyRef.current && videoRef.current
            ? videoRef.current
            : audioRef.current;
        if (el) {
          if (el.paused) el.play().catch(() => {});
          else el.pause();
          return;
        }
      }

      if (currentTrack && currentTrack.id !== track.id) {
        setHistory((prev) => [currentTrack, ...prev.slice(0, 29)]);
      }

      if (contextList && contextList.length > 1) {
        const idx = contextList.findIndex((t) => t.id === track.id);
        if (idx !== -1) {
          const upcoming = contextList.slice(idx + 1);
          if (upcoming.length > 0) {
            setQueue(upcoming);
          }
        }
      }

      currentTrackIdRef.current = track.id;
      isEmbedTrackRef.current = isEmbedStream;
      matchedBgAudioUrlRef.current = '';
      matchedBgAudioRef.current = null;
      setCurrentTrack(track);
      setCurrentTime(0);
      setDuration(track.duration || 0);
      setIsBuffering(true);
      setIsPlaying(true);

      const wantAudioBackgroundNow = isVideoItem && (videoAudioOnlyRef.current || document.hidden);

      if (isVideoItem && !wantAudioBackgroundNow) {
        setNowPlayingOpen(true);
      }

      const stopAudioElement = () => {
        if (audioHlsRef.current) {
          audioHlsRef.current.destroy();
          audioHlsRef.current = null;
        }
        if (audioRef.current && !audioRef.current.paused) {
          audioRef.current.pause();
        }
      };

      const stopVideoElement = () => {
        if (videoHlsRef.current) {
          videoHlsRef.current.destroy();
          videoHlsRef.current = null;
        }
        if (videoRef.current && !videoRef.current.paused) {
          videoRef.current.pause();
        }
      };

      // Always keep sub-audible shield alive synchronously for embeds/videos
      const shield = bgShieldAudioRef.current;
      if ((isVideoItem || isEmbedStream) && shield && silentLoopUrlRef.current) {
        if (shield.src !== silentLoopUrlRef.current) shield.src = silentLoopUrlRef.current;
        shield.volume = 0.025;
        shield.play().catch(() => {});
      }

      if (isVideoItem) {
        const cachedMatch = bgAudioCacheRef.current.get(track.id) ?? null;
        const cachedBgUrl = cachedMatch ? selectStreamUrl(cachedMatch, quality) : '';
        const hasValidCachedBg =
          Boolean(cachedBgUrl) &&
          !cachedBgUrl.startsWith('yt://') &&
          !cachedBgUrl.startsWith('dm-embed://');

        if (cachedMatch && hasValidCachedBg) {
          matchedBgAudioRef.current = { trackId: track.id, audioTrack: cachedMatch };
        }

        if (wantAudioBackgroundNow) {
          stopVideoElement();
          ytControlRef.current?.pause();
          dmControlRef.current?.pause();
          bgShadowSyncRef.current = false;

          if (hasValidCachedBg) {
            bgHandoffActiveRef.current = true;
            attachShadowOrHandoffAudio(cachedBgUrl, 0, true, true);
          } else {
            bgHandoffActiveRef.current = false;
            const audio = audioRef.current;
            if (audio && silentLoopUrlRef.current) {
              bgUnlockingRef.current = false;
              audio.loop = true;
              audio.muted = false;
              audio.volume = 0.025;
              audio.src = silentLoopUrlRef.current;
              audio.play().catch(() => {});
            }
          }
        } else {
          // Pre-arm native <audio> in MUTED shadow mode synchronously inside the user tap gesture!
          // That way locking the screen / switching tabs NEVER needs a fresh user gesture to .play().
          bgHandoffActiveRef.current = false;
          bgShadowSyncRef.current = true;

          if (hasValidCachedBg) {
            attachShadowOrHandoffAudio(cachedBgUrl, 0, false, true);
          } else if (audioRef.current && silentLoopUrlRef.current) {
            const audio = audioRef.current;
            bgUnlockingRef.current = false;
            audio.loop = true;
            audio.muted = true;
            audio.volume = isMuted ? 0 : volume;
            audio.src = silentLoopUrlRef.current;
            audio.play().catch(() => {});
          }
        }

        // Resolve full native HTML5 <audio> counterpart in background if not yet cached
        resolveBgAudioForTrack(track)
          .then((matched) => {
            if (!matched || currentTrackIdRef.current !== track.id) return;
            matchedBgAudioRef.current = { trackId: track.id, audioTrack: matched };
            const bgUrl = selectStreamUrl(matched, quality);
            if (!bgUrl || bgUrl.startsWith('yt://') || bgUrl.startsWith('dm-embed://')) return;

            const shouldUnmute = videoAudioOnlyRef.current || document.hidden;
            const cur =
              videoRef.current && !videoRef.current.paused
                ? videoRef.current.currentTime
                : playbackPosRef.current.currentTime;

            if (shouldUnmute) {
              if (videoRef.current && !videoRef.current.paused) videoRef.current.pause();
              ytControlRef.current?.pause();
              dmControlRef.current?.pause();
              bgShadowSyncRef.current = false;
              bgHandoffActiveRef.current = true;
              attachShadowOrHandoffAudio(bgUrl, cur, true, isPlayingRef.current);
            } else if (bgShadowSyncRef.current && matchedBgAudioUrlRef.current !== bgUrl) {
              // Upgrade muted shadow <audio> to the real matched audio track right now while screen is ON
              attachShadowOrHandoffAudio(bgUrl, cur, false, isPlayingRef.current);
            }
          })
          .catch(() => {});

        if (wantAudioBackgroundNow) {
          if (!isEmbedStream && !hasValidCachedBg && audioRef.current) {
            // Native video in background with no separate audio match: stream direct URL via <audio>
            bgShadowSyncRef.current = false;
            bgHandoffActiveRef.current = true;
            attachShadowOrHandoffAudio(url, 0, true, true);
          }
          return;
        }

        if (isEmbedStream) {
          stopVideoElement();
          return;
        }

        const attachVideoOnTick = (attempt = 0) => {
          const vid = videoRef.current;
          if (!vid) {
            if (attempt < 5) requestAnimationFrame(() => attachVideoOnTick(attempt + 1));
            return;
          }
          vid.muted = isMuted;
          vid.volume = isMuted ? 0 : volume;
          attachMediaStream(vid, url, videoHlsRef, true, () => {
            setIsBuffering(false);
          });
        };
        attachVideoOnTick();
        return;
      }

      // Standard Audio Track playback
      bgHandoffActiveRef.current = false;
      bgShadowSyncRef.current = false;
      matchedBgAudioUrlRef.current = '';
      stopVideoElement();
      const audio = audioRef.current;
      if (audio) {
        bgUnlockingRef.current = false;
        audio.loop = false;
        audio.muted = false;
        audio.volume = isMuted ? 0 : volume;
        attachMediaStream(audio, url, audioHlsRef, true, () => {
          setIsPlaying(false);
          setIsBuffering(false);
        });
      } else {
        stopAudioElement();
      }
    },
    [
      attachMediaStream,
      attachShadowOrHandoffAudio,
      currentTrack,
      isMuted,
      isPlaying,
      primeAudioForBackground,
      quality,
      resolveBgAudioForTrack,
      showToast,
      volume,
    ]
  );

  // If quality changes mid-playback for an audio track, swap stream cleanly keeping timestamp
  useEffect(() => {
    if (!currentTrack) return;
    const audio = audioRef.current;
    if (
      !audio ||
      !audio.src ||
      isEmbedTrackRef.current ||
      bgHandoffActiveRef.current ||
      bgShadowSyncRef.current
    ) {
      return;
    }
    const newUrl = selectStreamUrl(currentTrack, quality);
    if (
      !newUrl ||
      newUrl.startsWith('yt://') ||
      newUrl.startsWith('dm-embed://') ||
      audio.src === newUrl
    ) {
      return;
    }
    const savedTime = audio.currentTime;
    const wasPlaying = !audio.paused;
    audio.src = newUrl;
    audio.currentTime = savedTime;
    if (wasPlaying) {
      audio.play().catch(() => {});
    }
  }, [quality, currentTrack]);

  // Sync volume & mute to audio, video, and cross-platform bridges
  useEffect(() => {
    const effectiveVol = isMuted ? 0 : volume;
    if (audioRef.current) audioRef.current.volume = effectiveVol;
    if (videoRef.current) {
      videoRef.current.muted = isMuted;
      videoRef.current.volume = effectiveVol;
    }
    if (ytControlRef.current) {
      ytControlRef.current.setVolume(volume);
      ytControlRef.current.setMute(isMuted);
    }
    if (dmControlRef.current) {
      dmControlRef.current.setVolume(volume);
      dmControlRef.current.setMute(isMuted);
    }
  }, [volume, isMuted]);

  const togglePlay = useCallback(() => {
    if (!currentTrack) return;
    if (bgHandoffActiveRef.current && audioRef.current) {
      if (audioRef.current.paused) audioRef.current.play().catch(() => {});
      else audioRef.current.pause();
      return;
    }
    if (bgShadowSyncRef.current && audioRef.current) {
      if (isPlaying) audioRef.current.pause();
      else audioRef.current.play().catch(() => {});
    }
    const streamUrl = selectStreamUrl(currentTrack, quality);
    if (streamUrl.startsWith('yt://') && ytControlRef.current) {
      if (isPlaying) ytControlRef.current.pause();
      else ytControlRef.current.play();
      return;
    }
    if (streamUrl.startsWith('dm-embed://') && dmControlRef.current) {
      if (isPlaying) dmControlRef.current.pause();
      else dmControlRef.current.play();
      return;
    }

    const el =
      currentTrack.kind === 'video' && !videoAudioOnlyRef.current && videoRef.current
        ? videoRef.current
        : audioRef.current;
    if (!el) return;
    if (el.paused) {
      el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [currentTrack, isPlaying, quality]);

  const handleSeek = useCallback(
    (time: number) => {
      if (bgHandoffActiveRef.current && audioRef.current) {
        audioRef.current.currentTime = time;
        setCurrentTime(time);
        return;
      }
      if (bgShadowSyncRef.current && matchedBgAudioUrlRef.current && audioRef.current) {
        audioRef.current.currentTime = time;
      }
      const streamUrl = currentTrack ? selectStreamUrl(currentTrack, quality) : '';
      if (streamUrl.startsWith('yt://')) {
        ytControlRef.current?.seekTo(time);
        setCurrentTime(time);
        return;
      }
      if (streamUrl.startsWith('dm-embed://')) {
        dmControlRef.current?.seekTo(time);
        setCurrentTime(time);
        return;
      }
      const el =
        currentTrack?.kind === 'video' && !videoAudioOnlyRef.current && videoRef.current
          ? videoRef.current
          : audioRef.current;
      if (!el) return;
      el.currentTime = time;
      setCurrentTime(time);
    },
    [currentTrack, quality]
  );

  const handleNext = useCallback(async () => {
    if (!currentTrack) return;

    if (repeat === 'one') {
      if (bgHandoffActiveRef.current && audioRef.current) {
        audioRef.current.currentTime = 0;
        audioRef.current.play().catch(() => {});
        return;
      }
      const streamUrl = selectStreamUrl(currentTrack, quality);
      if (streamUrl.startsWith('yt://')) {
        ytControlRef.current?.seekTo(0);
        ytControlRef.current?.play();
        return;
      }
      if (streamUrl.startsWith('dm-embed://')) {
        dmControlRef.current?.seekTo(0);
        dmControlRef.current?.play();
        return;
      }
      const el = getActiveMediaElement();
      if (el) {
        el.currentTime = 0;
        el.play().catch(() => {});
      }
      return;
    }

    if (queue.length > 0) {
      const nextIndex = shuffle ? Math.floor(Math.random() * queue.length) : 0;
      const nextTrack = queue[nextIndex];
      const remaining = queue.filter((_, idx) => idx !== nextIndex);
      if (repeat === 'all') {
        remaining.push(currentTrack);
      }
      setQueue(remaining);
      if (
        nextTrack.kind === 'audio' &&
        (nextTrack.id.startsWith('yt-') || nextTrack.id.startsWith('dm-'))
      ) {
        void playExternalRef.current(nextTrack);
      } else {
        playTrack(nextTrack);
      }
      return;
    }

    if (repeat === 'all') {
      const el = getActiveMediaElement();
      if (el) {
        el.currentTime = 0;
        el.play().catch(() => {});
      }
      return;
    }

    if (autoplayRadio) {
      // Hold background audio focus across async radio lookup
      const shield = bgShieldAudioRef.current;
      if (shield && silentLoopUrlRef.current) {
        if (shield.src !== silentLoopUrlRef.current) shield.src = silentLoopUrlRef.current;
        shield.volume = 0.025;
        shield.play().catch(() => {});
      }
      try {
        const tracks = await fetchSuggestionsData(currentTrack.artist, currentTrack.id);
        if (tracks.length > 0) {
          const [first, ...rest] = tracks;
          setQueue(rest);
          playTrack(first);
          return;
        }
      } catch {
        // fallback to stop
      }
    }

    setIsPlaying(false);
  }, [
    autoplayRadio,
    currentTrack,
    getActiveMediaElement,
    playTrack,
    quality,
    queue,
    repeat,
    shuffle,
  ]);

  const handlePrev = useCallback(() => {
    if (playbackPosRef.current.currentTime > 4) {
      handleSeek(0);
      return;
    }
    if (history.length > 0) {
      const [prevTrack, ...restHistory] = history;
      setHistory(restHistory);
      if (currentTrack) {
        setQueue((q) => [currentTrack, ...q]);
      }
      if (
        prevTrack.kind === 'audio' &&
        (prevTrack.id.startsWith('yt-') || prevTrack.id.startsWith('dm-'))
      ) {
        void playExternalRef.current(prevTrack);
      } else {
        playTrack(prevTrack);
      }
    } else {
      handleSeek(0);
    }
  }, [currentTrack, handleSeek, history, playTrack]);

  useEffect(() => {
    playbackPosRef.current = { currentTime, duration };
  }, [currentTime, duration]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.setAttribute('playsinline', 'true');
      audioRef.current.setAttribute('webkit-playsinline', 'true');
    }
    // Build 2-second 8kHz mono PCM near-silent (-68dB) WAV loop so OS/Chromium
    // keeps hardware audio focus & lock-screen MediaSession alive in background
    const sampleRate = 8000;
    const numSamples = sampleRate * 2;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    const writeStr = (offset: number, s: string) => {
      for (let i = 0; i < s.length; i += 1) {
        view.setUint8(offset + i, s.charCodeAt(i));
      }
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);
    for (let i = 0; i < numSamples; i += 1) {
      const sample = Math.round(Math.sin((i / sampleRate) * Math.PI * 2 * 30) * 14);
      view.setInt16(44 + i * 2, sample, true);
    }
    const blob = new Blob([buffer], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    silentLoopUrlRef.current = url;
    if (bgShieldAudioRef.current) {
      bgShieldAudioRef.current.src = url;
      bgShieldAudioRef.current.volume = 0.025;
    }
    return () => {
      URL.revokeObjectURL(url);
      silentLoopUrlRef.current = null;
    };
  }, []);

  // Keep OS audio focus & MediaSession active during screen-off / cross-platform playback
  useEffect(() => {
    const shield = bgShieldAudioRef.current;
    if (!shield) return;
    const shouldShield =
      isPlaying &&
      (isEmbedTrackRef.current || (currentTrack?.kind === 'video' && !bgHandoffActiveRef.current));
    if (shouldShield) {
      if (silentLoopUrlRef.current && shield.src !== silentLoopUrlRef.current) {
        shield.src = silentLoopUrlRef.current;
      }
      shield.volume = 0.025;
      if (shield.paused) {
        shield.play().catch(() => {});
      }
    } else if (!shield.paused) {
      shield.pause();
    }
  }, [isPlaying, currentTrack]);

  // Attach native <video> listeners cleanly when playing native/HLS video playlists
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;

    const onTimeUpdate = () => {
      if (bgHandoffActiveRef.current || videoAudioOnlyRef.current) return;
      setCurrentTime(vid.currentTime);
      if (
        bgShadowSyncRef.current &&
        matchedBgAudioUrlRef.current &&
        audioRef.current &&
        !audioRef.current.paused &&
        Number.isFinite(audioRef.current.duration) &&
        Math.abs(audioRef.current.currentTime - vid.currentTime) > 2.2
      ) {
        audioRef.current.currentTime = vid.currentTime;
      }
    };
    const onLoadedMetadata = () => {
      if (Number.isFinite(vid.duration) && vid.duration > 0) {
        setDuration(vid.duration);
      }
      setIsBuffering(false);
    };
    const onPlay = () => {
      if (bgHandoffActiveRef.current || videoAudioOnlyRef.current) return;
      setIsPlaying(true);
      setIsBuffering(false);
    };
    const onPause = () => {
      if (bgHandoffActiveRef.current || videoAudioOnlyRef.current || document.hidden) return;
      setIsPlaying(false);
    };
    const onWaiting = () => setIsBuffering(true);
    const onCanPlay = () => setIsBuffering(false);
    const onEnded = () => {
      if (bgHandoffActiveRef.current || videoAudioOnlyRef.current) return;
      handleNextRef.current();
    };

    vid.addEventListener('timeupdate', onTimeUpdate);
    vid.addEventListener('loadedmetadata', onLoadedMetadata);
    vid.addEventListener('play', onPlay);
    vid.addEventListener('pause', onPause);
    vid.addEventListener('waiting', onWaiting);
    vid.addEventListener('canplay', onCanPlay);
    vid.addEventListener('ended', onEnded);
    return () => {
      vid.removeEventListener('timeupdate', onTimeUpdate);
      vid.removeEventListener('loadedmetadata', onLoadedMetadata);
      vid.removeEventListener('play', onPlay);
      vid.removeEventListener('pause', onPause);
      vid.removeEventListener('waiting', onWaiting);
      vid.removeEventListener('canplay', onCanPlay);
      vid.removeEventListener('ended', onEnded);
    };
  }, [currentTrack?.id]);

  // Proactively pre-cache background audio streams for queued videos so track-to-track transitions
  // in background / screen-off start synchronously without any fetch gap
  useEffect(() => {
    const queuedVideos = queue.filter((t) => t.kind === 'video').slice(0, 2);
    for (const qVid of queuedVideos) {
      void resolveBgAudioForTrack(qVid);
    }
  }, [queue, resolveBgAudioForTrack]);

  // Helper to hand off active video track to native HTML5 <audio> synchronously (pre-armed!)
  const switchVideoToAudioHandoff = useCallback(
    (seekTargetSec: number) => {
      if (!currentTrack) return false;
      const matched =
        matchedBgAudioRef.current?.trackId === currentTrack.id
          ? matchedBgAudioRef.current.audioTrack
          : bgAudioCacheRef.current.get(currentTrack.id) ?? null;
      const bgUrl = matched
        ? selectStreamUrl(matched, quality)
        : currentTrack.id.startsWith('dm-') && getCachedBackendStatus()
          ? `/api/music/hls-audio?id=${encodeURIComponent(currentTrack.id.replace(/^dm-/, ''))}&start=0`
          : '';
      if (!bgUrl || bgUrl.startsWith('yt://') || bgUrl.startsWith('dm-embed://')) {
        return false;
      }

      // Pause visual video/embed so only native <audio> plays in background
      if (videoRef.current && !videoRef.current.paused) videoRef.current.pause();
      ytControlRef.current?.pause();
      dmControlRef.current?.pause();

      bgShadowSyncRef.current = false;
      bgHandoffActiveRef.current = true;
      return attachShadowOrHandoffAudio(bgUrl, seekTargetSec, true, true);
    },
    [attachShadowOrHandoffAudio, currentTrack, quality]
  );

  // Automatic Background Handoff on tab switch / screen lock, plus smooth Video resume on return
  useEffect(() => {
    const onVisibilityChange = () => {
      if (!currentTrack) return;
      const url = selectStreamUrl(currentTrack, quality);

      if (document.hidden) {
        if (!isPlayingRef.current) return;
        if (currentTrack.kind === 'video' && !bgHandoffActiveRef.current) {
          const cur =
            videoRef.current && !videoRef.current.paused
              ? videoRef.current.currentTime
              : playbackPosRef.current.currentTime;
          if (switchVideoToAudioHandoff(cur)) {
            return;
          }
        }
        if (url.startsWith('yt://') || url.startsWith('dm-embed://')) {
          const shield = bgShieldAudioRef.current;
          if (shield && shield.paused && silentLoopUrlRef.current) {
            shield.volume = 0.025;
            shield.play().catch(() => {});
          }
          setTimeout(() => {
            if (!document.hidden || !isPlayingRef.current || bgHandoffActiveRef.current) return;
            if (url.startsWith('yt://')) ytControlRef.current?.play();
            else if (url.startsWith('dm-embed://')) dmControlRef.current?.play();
          }, 180);
        } else {
          const audio = audioRef.current;
          if (audio && audio.paused && audio.src && !bgUnlockingRef.current) {
            audio.play().catch(() => {});
          }
        }
      } else if (bgHandoffActiveRef.current && currentTrack.kind === 'video' && !videoAudioOnlyRef.current) {
        // User returned to screen: keep <audio> warm in muted shadow mode and resume visual video at same timestamp
        const audio = audioRef.current;
        const resumeAt = audio ? audio.currentTime : playbackPosRef.current.currentTime;
        const shouldPlay = isPlayingRef.current;
        bgHandoffActiveRef.current = false;
        bgShadowSyncRef.current = true;
        if (audio) {
          audio.muted = true;
          if (!shouldPlay && !audio.paused) audio.pause();
        }

        if (url.startsWith('yt://')) {
          ytControlRef.current?.seekTo(resumeAt);
          if (shouldPlay) ytControlRef.current?.play();
        } else if (url.startsWith('dm-embed://')) {
          dmControlRef.current?.seekTo(resumeAt);
          if (shouldPlay) dmControlRef.current?.play();
        } else if (videoRef.current) {
          if (videoRef.current.src || videoHlsRef.current) {
            videoRef.current.currentTime = resumeAt;
            if (shouldPlay) videoRef.current.play().catch(() => {});
          } else {
            attachMediaStream(videoRef.current, url, videoHlsRef, shouldPlay);
          }
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [attachMediaStream, currentTrack, quality, switchVideoToAudioHandoff]);

  const toggleVideoAudioOnlyMode = useCallback(() => {
    const next = !videoAudioOnlyRef.current;
    videoAudioOnlyRef.current = next;
    setVideoAudioOnlyMode(next);
    if (!currentTrack || currentTrack.kind !== 'video') return;
    const url = selectStreamUrl(currentTrack, quality);

    if (next) {
      const cur =
        videoRef.current && Number.isFinite(videoRef.current.currentTime)
          ? videoRef.current.currentTime
          : playbackPosRef.current.currentTime;
      if (switchVideoToAudioHandoff(cur)) {
        showToast('Audio Mode active — screen-off playback ready');
      } else {
        showToast('Background audio bridge active');
      }
    } else if (bgHandoffActiveRef.current) {
      const resumeAt = audioRef.current?.currentTime || playbackPosRef.current.currentTime;
      const shouldPlay = isPlayingRef.current;
      bgHandoffActiveRef.current = false;
      bgShadowSyncRef.current = true;
      if (audioRef.current) {
        audioRef.current.muted = true;
        if (!shouldPlay && !audioRef.current.paused) audioRef.current.pause();
      }
      if (url.startsWith('yt://')) {
        ytControlRef.current?.seekTo(resumeAt);
        if (shouldPlay) ytControlRef.current?.play();
      } else if (url.startsWith('dm-embed://')) {
        dmControlRef.current?.seekTo(resumeAt);
        if (shouldPlay) dmControlRef.current?.play();
      } else if (videoRef.current) {
        if (videoRef.current.src || videoHlsRef.current) {
          videoRef.current.currentTime = resumeAt;
          if (shouldPlay) videoRef.current.play().catch(() => {});
        } else {
          attachMediaStream(videoRef.current, url, videoHlsRef, shouldPlay);
        }
      }
      showToast('Returned to Video Player');
    }
  }, [attachMediaStream, currentTrack, quality, showToast, switchVideoToAudioHandoff]);

  useEffect(() => {
    playTrackRef.current = playTrack;
    handleNextRef.current = handleNext;
    handlePrevRef.current = handlePrev;
  }, [playTrack, handleNext, handlePrev]);

  // Pre-fetch upcoming Audio Radio suggestions BEFORE the current song ends so
  // background / screen-off track transitions start synchronously without an async fetch gap.
  useEffect(() => {
    if (!currentTrack || queue.length > 0 || !autoplayRadio) {
      return;
    }
    let cancelled = false;

    const timer = setTimeout(() => {
      fetchSuggestionsData(currentTrack.artist, currentTrack.id)
        .then((tracks) => {
          if (cancelled || tracks.length === 0) return;
          setQueue((prev) => (prev.length === 0 ? tracks : prev));
        })
        .catch(() => {});
    }, 1500);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [currentTrack, queue.length, autoplayRadio]);

  // MediaSession API: Lock Screen & Background controls
  useEffect(() => {
    if (!currentTrack || !('mediaSession' in navigator)) return;

    const artworkList: MediaImage[] = [];
    if (currentTrack.artwork.large) {
      artworkList.push({ src: currentTrack.artwork.large, sizes: '512x512' });
    }
    if (currentTrack.artwork.medium) {
      artworkList.push({ src: currentTrack.artwork.medium, sizes: '150x150' });
    }

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: `${currentTrack.album}${currentTrack.year ? ` (${currentTrack.year})` : ''}`,
        artwork: artworkList,
      });
    } catch {
      // ignore invalid MediaMetadata fields on older browsers
    }

    const streamUrl = selectStreamUrl(currentTrack, quality);
    const isYtStream = streamUrl.startsWith('yt://');
    const isDmStream = streamUrl.startsWith('dm-embed://');

    const safeSetHandler = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null
    ) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // unsupported action in this browser
      }
    };

    safeSetHandler('play', () => {
      if (bgHandoffActiveRef.current && audioRef.current) {
        audioRef.current.play().catch(() => {});
        return;
      }
      if (isYtStream && ytControlRef.current) {
        ytControlRef.current.play();
        return;
      }
      if (isDmStream && dmControlRef.current) {
        dmControlRef.current.play();
        return;
      }
      getActiveMediaElement()?.play().catch(() => {});
    });
    safeSetHandler('pause', () => {
      if (bgHandoffActiveRef.current && audioRef.current) {
        audioRef.current.pause();
        return;
      }
      if (isYtStream && ytControlRef.current) {
        ytControlRef.current.pause();
        return;
      }
      if (isDmStream && dmControlRef.current) {
        dmControlRef.current.pause();
        return;
      }
      getActiveMediaElement()?.pause();
    });
    safeSetHandler('stop', () => {
      if (bgHandoffActiveRef.current && audioRef.current) {
        audioRef.current.pause();
        return;
      }
      if (isYtStream && ytControlRef.current) {
        ytControlRef.current.pause();
        return;
      }
      if (isDmStream && dmControlRef.current) {
        dmControlRef.current.pause();
        return;
      }
      getActiveMediaElement()?.pause();
    });
    safeSetHandler('previoustrack', () => {
      handlePrevRef.current();
    });
    safeSetHandler('nexttrack', () => {
      handleNextRef.current();
    });
    safeSetHandler('seekto', (details) => {
      if (typeof details.seekTime !== 'number') return;
      if (bgHandoffActiveRef.current && audioRef.current) {
        audioRef.current.currentTime = details.seekTime;
        setCurrentTime(details.seekTime);
        return;
      }
      if (isYtStream && ytControlRef.current) {
        ytControlRef.current.seekTo(details.seekTime);
        setCurrentTime(details.seekTime);
        return;
      }
      if (isDmStream && dmControlRef.current) {
        dmControlRef.current.seekTo(details.seekTime);
        setCurrentTime(details.seekTime);
        return;
      }
      const el = getActiveMediaElement();
      if (el) {
        el.currentTime = details.seekTime;
        setCurrentTime(details.seekTime);
      }
    });
    safeSetHandler('seekbackward', (details) => {
      const offset = details.seekOffset || 10;
      if (bgHandoffActiveRef.current && audioRef.current) {
        const next = Math.max(0, audioRef.current.currentTime - offset);
        audioRef.current.currentTime = next;
        setCurrentTime(next);
        return;
      }
      if (isYtStream && ytControlRef.current) {
        const next = Math.max(0, playbackPosRef.current.currentTime - offset);
        ytControlRef.current.seekTo(next);
        setCurrentTime(next);
        return;
      }
      if (isDmStream && dmControlRef.current) {
        const next = Math.max(0, playbackPosRef.current.currentTime - offset);
        dmControlRef.current.seekTo(next);
        setCurrentTime(next);
        return;
      }
      const el = getActiveMediaElement();
      if (el) {
        const next = Math.max(0, el.currentTime - offset);
        el.currentTime = next;
        setCurrentTime(next);
      }
    });
    safeSetHandler('seekforward', (details) => {
      const offset = details.seekOffset || 10;
      if (bgHandoffActiveRef.current && audioRef.current) {
        const next = Math.min(
          audioRef.current.duration || 0,
          audioRef.current.currentTime + offset
        );
        audioRef.current.currentTime = next;
        setCurrentTime(next);
        return;
      }
      if (isYtStream && ytControlRef.current) {
        const next = Math.min(
          playbackPosRef.current.duration || 0,
          playbackPosRef.current.currentTime + offset
        );
        ytControlRef.current.seekTo(next);
        setCurrentTime(next);
        return;
      }
      if (isDmStream && dmControlRef.current) {
        const next = Math.min(
          playbackPosRef.current.duration || 0,
          playbackPosRef.current.currentTime + offset
        );
        dmControlRef.current.seekTo(next);
        setCurrentTime(next);
        return;
      }
      const el = getActiveMediaElement();
      if (el) {
        const next = Math.min(el.duration || 0, el.currentTime + offset);
        el.currentTime = next;
        setCurrentTime(next);
      }
    });
  }, [currentTrack, getActiveMediaElement, quality]);

  // Keep MediaSession playbackState & positionState synced
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';

    const el = getActiveMediaElement();
    const activeDur = el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration;
    const activePos = el ? el.currentTime : currentTime;
    const activeRate = el?.playbackRate || 1;
    if (
      activeDur > 0 &&
      Number.isFinite(activePos) &&
      activePos >= 0 &&
      'setPositionState' in navigator.mediaSession
    ) {
      try {
        navigator.mediaSession.setPositionState({
          duration: activeDur,
          playbackRate: activeRate,
          position: Math.min(activePos, activeDur),
        });
      } catch {
        // ignore invalid position bounds
      }
    }
  }, [isPlaying, currentTime, duration, getActiveMediaElement]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      const isTyping = tag === 'input' || tag === 'textarea';

      if (e.key === '/' && !isTyping) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (isTyping) return;

      if (e.code === 'Space' && currentTrack) {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight' && currentTrack) {
        const el = getActiveMediaElement();
        if (el) handleSeek(Math.min(el.duration || 0, el.currentTime + 5));
      } else if (e.key === 'ArrowLeft' && currentTrack) {
        const el = getActiveMediaElement();
        if (el) handleSeek(Math.max(0, el.currentTime - 5));
      } else if (e.key.toLowerCase() === 'm') {
        setIsMuted((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentTrack, getActiveMediaElement, handleSeek, togglePlay]);

  // Resolve any pasted YouTube, Dailymotion, or direct audio/video link into a playable Video/Audio Playlist
  const resolveAndPlayLink = useCallback(
    async (rawInput: string) => {
      const clean = rawInput.trim();
      if (!clean) return;
      primeAudioForBackground();
      setExternalLinkUrl(clean);
      setView('search');
      setLinkResolving(true);
      setLinkError('');
      setSearchError('');
      try {
        const resolved = await resolveExternalLinkData(clean);
        if (resolved.items.length === 0) {
          setLinkError(
            'Could not load tracks or videos from this link. Check the YouTube, Dailymotion, or audio URL.'
          );
          return;
        }
        setImportedLinkResult(resolved);
        setSubmittedQuery(resolved.title || clean);
        // Auto-start first video/track and load the full link playlist into queue
        playTrack(resolved.items[0], resolved.items);
        if (resolved.items.length > 1) {
          showToast(`Playing "${resolved.title}" (${resolved.items.length} items queued)`);
        } else {
          showToast(`Playing: ${resolved.items[0].title}`);
        }
      } catch (err) {
        setLinkError(
          err instanceof Error ? err.message : 'Unable to resolve this playlist or video link.'
        );
      } finally {
        setLinkResolving(false);
      }
    },
    [playTrack, primeAudioForBackground, showToast]
  );

  // Search Execution (automatically detects pasted links too!)
  const runSearch = useCallback(
    async (queryText: string) => {
      const clean = queryText.trim();
      if (!clean) return;
      if (looksLikeMediaUrl(clean)) {
        await resolveAndPlayLink(clean);
        return;
      }

      const reqId = ++searchSeqRef.current;

      setSearchQuery(clean);
      setSubmittedQuery(clean);
      setView('search');
      setSearchLoading(true);
      setSearchError('');
      setLinkError('');
      setSearchTab('all');
      setSelectedYear('all');

      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      try {
        const data = await Promise.race([
          fetchSearchData(clean, 24),
          new Promise<never>((_, reject) => {
            timeoutId = setTimeout(() => reject(new Error('Search timed out')), 9500);
          }),
        ]);
        if (reqId !== searchSeqRef.current) return;
        setSearchResults(data);
      } catch {
        if (reqId !== searchSeqRef.current) return;
        setSearchError('Search took too long or network failed. Please try again.');
        setSearchResults(null);
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        if (reqId === searchSeqRef.current) {
          setSearchLoading(false);
        }
      }
    },
    [resolveAndPlayLink]
  );

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (looksLikeMediaUrl(searchQuery)) {
      primeAudioForBackground();
    }
    void runSearch(searchQuery);
  };

  // Drill into Album, Playlist, or Singer
  const openCollection = useCallback(
    async (type: 'album' | 'playlist' | 'artist', id: string, nameFallback?: string) => {
      if (view !== 'detail') setPreviousView(view);
      setView('detail');
      setDetailLoading(true);
      setDetailError('');
      setDetail(null);
      setSelectedYear('all');

      try {
        const data = await fetchCollectionData(type, id, nameFallback);
        setDetail(data);
      } catch {
        setDetailError('Could not load details right now. Please go back and try again.');
      } finally {
        setDetailLoading(false);
      }
    },
    [view]
  );

  // Open local MP3 / M4A / WAV / FLAC audio files directly from device (100% ad-free)
  const handleLocalFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    const localTracks: Track[] = files.map((file, idx) => {
      const url = URL.createObjectURL(file);
      const cleanName = file.name.replace(/\.[^/.]+$/, '');
      return {
        id: `local-${Date.now()}-${idx}`,
        kind: 'audio',
        title: cleanName,
        artist: 'Local Device Audio',
        album: 'Local Audio',
        year: new Date(file.lastModified).getFullYear().toString(),
        releaseDate: new Date(file.lastModified).toLocaleDateString('en-IN', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        }),
        duration: 0,
        language: 'Audio',
        artwork: { small: '', medium: '', large: '' },
        streams: [{ quality: 'Local', url }],
      };
    });

    playTrack(localTracks[0], localTracks);
    showToast(
      localTracks.length > 1
        ? `Playing ${localTracks[0].title} (+${localTracks.length - 1} queued)`
        : `Playing local audio: ${localTracks[0].title}`
    );
    e.target.value = '';
  };

  const playCollectionNonstop = (tracks: Track[], shuffled = false) => {
    const audioTracks = tracks.filter((t) => t.kind === 'audio');
    if (audioTracks.length === 0) return;
    const list = shuffled ? [...audioTracks].sort(() => Math.random() - 0.5) : audioTracks;
    playTrack(list[0], list);
    showToast(`Playing ${list.length} tracks non-stop`);
  };

  const addManyToQueue = useCallback(
    (tracks: Track[]) => {
      if (tracks.length === 0) return;
      setQueue((prev) => {
        const next = [...prev];
        next.push(...tracks);
        return next;
      });
      showToast(`Added ${tracks.length} items to Up Next queue`);
    },
    [showToast]
  );

  const availableSearchYears = useMemo(() => {
    if (!searchResults) return [];
    const years = new Set<string>();
    for (const t of [...searchResults.tracks, ...searchResults.similar]) {
      if (t.year && /^\d{4}$/.test(t.year)) years.add(t.year);
    }
    return Array.from(years).sort((a, b) => Number(b) - Number(a));
  }, [searchResults]);

  const availableDetailYears = useMemo(() => {
    if (!detail) return [];
    const years = new Set<string>();
    for (const t of detail.tracks) {
      if (t.year && /^\d{4}$/.test(t.year)) years.add(t.year);
    }
    return Array.from(years).sort((a, b) => Number(b) - Number(a));
  }, [detail]);

  const filteredSearchTracks = useMemo(() => {
    if (!searchResults) return [];
    const matched = searchResults.tracks.filter(
      (t) =>
        matchesEra(t.year, eraFilter) &&
        (selectedYear === 'all' || t.year === selectedYear)
    );
    return sortTracksByOrder(matched, sortOrder);
  }, [searchResults, eraFilter, selectedYear, sortOrder]);

  const filteredSearchSimilar = useMemo(() => {
    if (!searchResults) return [];
    const matched = searchResults.similar.filter(
      (t) =>
        matchesEra(t.year, eraFilter) &&
        (selectedYear === 'all' || t.year === selectedYear)
    );
    return sortTracksByOrder(matched, sortOrder);
  }, [searchResults, eraFilter, selectedYear, sortOrder]);

  const filteredDetailTracks = useMemo(() => {
    if (!detail) return [];
    const matched = detail.tracks.filter(
      (t) =>
        matchesEra(t.year, eraFilter) &&
        (selectedYear === 'all' || t.year === selectedYear)
    );
    return sortTracksByOrder(matched, sortOrder);
  }, [detail, eraFilter, selectedYear, sortOrder]);

  // Play any cross-platform / missing song purely as ad-free Background Audio
  const playExternalAsAudio = useCallback(
    async (track: Track, contextList?: Track[]) => {
      // Synchronously hold user-activation gesture on <audio> BEFORE awaiting network calls
      primeAudioForBackground();

      const cleanLabel =
        track.title
          .replace(/#\S+/g, ' ')
          .replace(/\|.*$/, ' ')
          .replace(/\(.*?\)|\[.*?\]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || track.title;
      showToast(`Loading background audio for "${cleanLabel}"...`);

      const buildQueueContext = (resolved: Track): Track[] | undefined => {
        if (!contextList || contextList.length <= 1) return contextList;
        const idx = contextList.findIndex((t) => t.id === track.id);
        if (idx === -1) return [resolved, ...contextList];
        return [resolved, ...contextList.slice(idx + 1)];
      };

      try {
        const directAudio = await resolveBgAudioForTrack(track);
        if (directAudio) {
          playTrack(directAudio, buildQueueContext(directAudio));
          return;
        }

        const audioVersion = { ...track, kind: 'audio' as const };
        playTrack(audioVersion, buildQueueContext(audioVersion));
        showToast(`Playing "${cleanLabel}" in background audio`);
      } catch {
        const audioVersion = { ...track, kind: 'audio' as const };
        playTrack(audioVersion, buildQueueContext(audioVersion));
        showToast(`Playing "${cleanLabel}" in background audio`);
      }
    },
    [playTrack, primeAudioForBackground, resolveBgAudioForTrack, showToast]
  );

  useEffect(() => {
    playExternalRef.current = playExternalAsAudio;
  }, [playExternalAsAudio]);

  const handleResolveLinkSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await resolveAndPlayLink(externalLinkUrl);
  };

  const playCollectionBackgroundAudio = useCallback(
    async (items: Track[]) => {
      if (items.length === 0) return;
      primeAudioForBackground();
      const [first, ...rest] = items;
      await playExternalAsAudio(first, [first, ...rest]);
    },
    [playExternalAsAudio, primeAudioForBackground]
  );

  const currentStreamUrl = currentTrack ? selectStreamUrl(currentTrack, quality) : '';

  const cycleRepeat = () => {
    setRepeat((prev) => (prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off'));
  };

  const cycleQuality = () => {
    setQuality((prev) =>
      prev === '320kbps' ? '160kbps' : prev === '160kbps' ? '96kbps' : '320kbps'
    );
  };

  const handleEraShortcut = (era: EraFilter) => {
    setEraFilter(era);
    const eraQueries: Record<EraFilter, string> = {
      all: 'hindi hits',
      classic: 'kishore kumar lata mangeshkar classics',
      retro: '90s bollywood romantic hits',
      modern: '2010s bollywood hits arijit pritam',
      latest: 'new hindi songs 2025',
    };
    runSearch(eraQueries[era]);
  };

  const handleOpenBhojpuriArtists = () => {
    setView('discover');
    requestAnimationFrame(() => {
      setTimeout(() => {
        const el = document.getElementById('bhojpuri-artists-section');
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          runSearch('pawan singh khesari lal bhojpuri hits');
        }
      }, 60);
    });
  };

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#F3F4F6] flex flex-col md:flex-row">
      {/* Sub-audible Keep-Alive audio element (no display:none so OS preserves background focus) */}
      <audio ref={bgShieldAudioRef} loop preload="auto" aria-hidden="true" />

      {/* Hidden persistent HTML5 Audio element for background MP3/AAC playback */}
      <audio
        ref={audioRef}
        preload="auto"
        onTimeUpdate={() => {
          if (
            bgShadowSyncRef.current ||
            bgUnlockingRef.current ||
            (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
          ) {
            return;
          }
          const audio = audioRef.current;
          if (!audio) return;
          setCurrentTime(audio.currentTime);
        }}
        onLoadedMetadata={() => {
          if (
            bgShadowSyncRef.current ||
            bgUnlockingRef.current ||
            (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
          ) {
            return;
          }
          if (audioRef.current && Number.isFinite(audioRef.current.duration)) {
            setDuration(audioRef.current.duration);
          }
          setIsBuffering(false);
        }}
        onPlay={() => {
          if (
            bgShadowSyncRef.current ||
            bgUnlockingRef.current ||
            (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
          ) {
            return;
          }
          setIsPlaying(true);
          setIsBuffering(false);
        }}
        onPause={() => {
          if (
            bgShadowSyncRef.current ||
            bgUnlockingRef.current ||
            (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
          ) {
            return;
          }
          setIsPlaying(false);
        }}
        onWaiting={() => {
          if (
            bgShadowSyncRef.current ||
            bgUnlockingRef.current ||
            (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
          ) {
            return;
          }
          setIsBuffering(true);
        }}
        onCanPlay={() => {
          if (bgShadowSyncRef.current || bgUnlockingRef.current) return;
          setIsBuffering(false);
        }}
        onEnded={() => {
          if (
            bgShadowSyncRef.current ||
            bgUnlockingRef.current ||
            (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
          ) {
            return;
          }
          handleNextRef.current();
        }}
        onError={() => {
          if (
            bgShadowSyncRef.current ||
            bgUnlockingRef.current ||
            (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
          ) {
            return;
          }
          if (bgHandoffActiveRef.current) {
            // If handoff stream fails mid-background, keep embed fallback alive silently
            bgHandoffActiveRef.current = false;
            setIsBuffering(false);
            return;
          }
          setIsBuffering(false);
          setIsPlaying(false);
          showToast('Stream unavailable for this track. Trying next...');
          handleNextRef.current();
        }}
      />

      {/* Hidden local file input for device audio files */}
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac"
        multiple
        onChange={handleLocalFiles}
        className="hidden"
      />

      {/* Desktop Left Navigation Sidebar */}
      <aside className="hidden md:flex md:flex-col md:w-64 lg:w-68 shrink-0 bg-[#0F1115] border-r border-white/[0.06] h-screen sticky top-0 px-4 py-6 overflow-y-auto">
        <div className="px-2 mb-7">
          <button
            type="button"
            onClick={() => setView('discover')}
            className="text-left focus-visible:outline-none"
          >
            <span className="font-display text-2xl font-bold tracking-tight text-white">
              Swara
            </span>
          </button>
          <p className="text-xs text-zinc-500 mt-1">
            Ad-Free Music & Background Audio
          </p>
        </div>

        <nav className="space-y-1" aria-label="Primary navigation">
          {(
            [
              { id: 'discover', label: 'Discover', icon: Compass },
              { id: 'search', label: 'Search All', icon: Search },
              { id: 'favorites', label: `Favorites (${favorites.length})`, icon: Heart },
              { id: 'queue', label: `Up Next (${queue.length})`, icon: ListMusic },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]'
                }`}
              >
                <Icon size={18} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="mt-7 pt-5 border-t border-white/[0.06]">
          <p className="px-2 text-xs font-medium text-zinc-500 mb-2.5">
            Old to New Eras
          </p>
          <div className="space-y-1">
            {ERA_OPTIONS.filter((e) => e.id !== 'all').map((era) => (
              <button
                key={era.id}
                type="button"
                onClick={() => handleEraShortcut(era.id)}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
                  eraFilter === era.id && view === 'search'
                    ? 'bg-white/[0.08] text-emerald-400'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]'
                }`}
              >
                <span>{era.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="mt-5 pt-5 border-t border-white/[0.06]">
          <p className="px-2 text-xs font-medium text-zinc-500 mb-2.5">
            Regional Artists
          </p>
          <button
            type="button"
            onClick={handleOpenBhojpuriArtists}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-emerald-400 hover:text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/15 border border-emerald-500/20 transition-colors"
          >
            <Mic2 size={14} />
            <span>Bhojpuri Artists</span>
          </button>
        </div>

        <div className="mt-6 pt-5 border-t border-white/[0.06]">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs font-medium bg-white/[0.05] hover:bg-white/[0.09] text-zinc-200 border border-white/[0.07] transition-colors whitespace-nowrap"
          >
            <FolderOpen size={15} />
            <span>Open Local Audio</span>
          </button>
        </div>

        <div className="mt-auto pt-6">
          <div className="px-2">
            <p className="text-xs text-zinc-500 mb-2">Audio Stream Bitrate</p>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-white/[0.04]">
              {(['320kbps', '160kbps', '96kbps'] as AudioQuality[]).map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setQuality(q)}
                  className={`py-1.5 text-[11px] font-mono tabular-nums rounded-md transition-colors ${
                    quality === q
                      ? 'bg-emerald-500 text-zinc-950 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {q.replace('kbps', 'k')}
                </button>
              ))}
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Workspace */}
      <div className="flex-1 min-w-0 flex flex-col pb-28 md:pb-24">
        {/* Top Search Header */}
        <header className="border-b border-white/[0.06] bg-[#0B0C0E]/90 backdrop-blur-md px-4 sm:px-8 py-3.5">
          <div className="max-w-6xl mx-auto flex items-center gap-3 sm:gap-6">
            <button
              type="button"
              onClick={() => setView('discover')}
              className="md:hidden font-display text-xl font-bold text-white whitespace-nowrap shrink-0"
            >
              Swara
            </button>

            <form
              onSubmit={handleSearchSubmit}
              className="flex-1 flex items-center gap-2 max-w-2xl"
            >
              <div className="relative flex-1">
                <Search
                  size={17}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500 pointer-events-none"
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search song, singer, or paste YouTube / playlist / audio link..."
                  className="w-full h-11 pl-10 pr-9 rounded-xl bg-[#14171C] border border-white/[0.08] text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500 transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-zinc-500 hover:text-zinc-200"
                    aria-label="Clear search"
                  >
                    <X size={15} />
                  </button>
                )}
              </div>
              <button
                type="submit"
                className="h-11 px-4 sm:px-5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-sm transition-colors whitespace-nowrap shrink-0"
              >
                Search
              </button>
            </form>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="md:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-white/[0.06] text-zinc-200 shrink-0"
              aria-label="Open local audio file"
              title="Open Local Audio"
            >
              <FolderOpen size={18} />
            </button>
          </div>
        </header>

        {/* Main Scrollable Canvas */}
        <main className="flex-1 px-4 sm:px-8 py-6 max-w-6xl w-full mx-auto space-y-10">
          {/* DISCOVER VIEW */}
          {view === 'discover' && (
            <>
              {/* Hero Studio Listening Banner */}
              <section className="relative rounded-2xl overflow-hidden border border-white/[0.08] bg-[#121419]">
                <div className="grid lg:grid-cols-[1.15fr_1fr] items-stretch">
                  <div className="p-6 sm:p-8 lg:p-10 flex flex-col justify-center relative z-10">
                    <p className="text-xs font-medium text-emerald-400 tracking-wide">
                      Songs · Albums · Playlists · Singers
                    </p>
                    <h1 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight mt-2 text-balance">
                      Non-stop, ad-free music from 1950s classics to 2026 hits
                    </h1>
                    <p className="text-sm text-zinc-300 mt-3 max-w-xl leading-relaxed">
                      Search any word to discover matching tracks, albums, singers, and similar songs with synced lyrics and background lock-screen controls.
                    </p>

                    <div className="flex flex-wrap items-center gap-3 mt-6">
                      <button
                        type="button"
                        onClick={() => {
                          const firstShelf = discover?.shelves[0];
                          if (firstShelf && firstShelf.tracks.length > 0) {
                            playCollectionNonstop(firstShelf.tracks);
                          } else {
                            runSearch('top hindi hits');
                          }
                        }}
                        className="h-11 px-5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-sm inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Play size={16} className="fill-zinc-950" />
                        <span>Play Non-Stop Mix</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="h-11 px-4 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-zinc-100 font-medium text-sm inline-flex items-center gap-2 border border-white/[0.08] transition-colors whitespace-nowrap shrink-0"
                      >
                        <FolderOpen size={16} />
                        <span>Play Local Audio</span>
                      </button>
                    </div>
                  </div>

                  <div className="relative min-h-[210px] lg:min-h-[290px]">
                    <img
                      src={heroImage}
                      alt="Minimalist studio listening room with tube amplifier and vinyl turntable"
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t lg:bg-gradient-to-r from-[#121419] via-[#121419]/40 to-transparent" />
                  </div>
                </div>
              </section>

              {/* Quick Word / Mood Search Bar */}
              <section>
                <div className="flex items-center justify-between gap-4 mb-3">
                  <h2 className="font-display text-lg font-semibold text-white">
                    Browse by Mood, Era & Keyword
                  </h2>
                </div>
                <div className="flex flex-wrap gap-2">
                  {QUICK_SEARCH_WORDS.map((word) => (
                    <button
                      key={word}
                      type="button"
                      onClick={() => runSearch(word)}
                      className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[#14171C] hover:bg-[#1B1F27] text-zinc-200 border border-white/[0.07] transition-colors whitespace-nowrap shrink-0"
                    >
                      {word}
                    </button>
                  ))}
                </div>
              </section>

              {discoverLoading && (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-sm text-zinc-400">
                    <Loader2 size={16} className="animate-spin text-emerald-400" />
                    <span>Loading singers, albums, playlists, and era shelves...</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    {[1, 2, 3, 4].map((n) => (
                      <div
                        key={n}
                        className="h-48 rounded-xl bg-[#14171C] animate-pulse border border-white/[0.04]"
                      />
                    ))}
                  </div>
                </div>
              )}

              {discoverError && !discoverLoading && (
                <div className="p-6 rounded-xl bg-[#14171C] border border-white/[0.08] text-sm text-zinc-300">
                  {discoverError}
                </div>
              )}

              {/* Singer by Singer Section */}
              {discover?.artists && discover.artists.length > 0 && (
                <section>
                  <div className="flex items-end justify-between gap-4 mb-4">
                    <div>
                      <h2 className="font-display text-xl font-semibold text-white">
                        Singer by Singer
                      </h2>
                      <p className="text-xs text-zinc-400 mt-0.5">
                        Open any artist for their full song & album catalog
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
                    {discover.artists.map((artist) => (
                      <button
                        key={artist.id}
                        type="button"
                        onClick={() => openCollection('artist', artist.id, artist.name)}
                        className="group flex flex-col items-center text-center p-3 rounded-xl bg-[#121419] hover:bg-[#181B22] border border-white/[0.06] transition-colors"
                      >
                        <ArtworkImage
                          src={artist.artwork.medium || artist.artwork.small}
                          alt={artist.name}
                          className="w-20 h-20 rounded-full object-cover mb-2.5 group-hover:scale-[1.03] transition-transform"
                        />
                        <p className="text-xs font-medium text-zinc-100 truncate w-full">
                          {artist.name}
                        </p>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Bhojpuri Artists Section */}
              {discover?.bhojpuriArtists && discover.bhojpuriArtists.length > 0 && (
                <section id="bhojpuri-artists-section">
                  <div className="flex items-end justify-between gap-4 mb-4">
                    <div>
                      <h2 className="font-display text-xl font-semibold text-white">
                        Bhojpuri Artists
                      </h2>
                      <p className="text-xs text-zinc-400 mt-0.5">
                        Pawan Singh, Khesari Lal Yadav, Shilpi Raj, Nirahua & more superhit Bhojpuri singers
                      </p>
                    </div>
                    {discover.shelves.find((s) => s.id === 'bhojpuri-hits') && (
                      <button
                        type="button"
                        onClick={() => {
                          const shelf = discover.shelves.find(
                            (s) => s.id === 'bhojpuri-hits'
                          );
                          if (shelf) playCollectionNonstop(shelf.tracks);
                        }}
                        className="px-3.5 py-2 rounded-lg text-xs font-medium bg-emerald-500/15 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/25 transition-colors whitespace-nowrap shrink-0"
                      >
                        Play Bhojpuri Hits
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
                    {discover.bhojpuriArtists.map((artist) => (
                      <button
                        key={artist.id}
                        type="button"
                        onClick={() => openCollection('artist', artist.id, artist.name)}
                        className="group flex flex-col items-center text-center p-3 rounded-xl bg-[#121419] hover:bg-[#181B22] border border-white/[0.06] transition-colors"
                      >
                        <ArtworkImage
                          src={artist.artwork.medium || artist.artwork.small}
                          alt={artist.name}
                          className="w-20 h-20 rounded-full object-cover mb-2.5 group-hover:scale-[1.03] transition-transform"
                        />
                        <p className="text-xs font-medium text-zinc-100 truncate w-full">
                          {artist.name}
                        </p>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Curated Playlists */}
              {discover?.playlists && discover.playlists.length > 0 && (
                <section>
                  <div className="mb-4">
                    <h2 className="font-display text-xl font-semibold text-white">
                      Non-Stop Playlists
                    </h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      Curated mixes ready for continuous playback
                    </p>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                    {discover.playlists.slice(0, 8).map((pl) => (
                      <button
                        key={pl.id}
                        type="button"
                        onClick={() => openCollection('playlist', pl.id)}
                        className="group text-left p-3 rounded-xl bg-[#121419] hover:bg-[#181B22] border border-white/[0.06] transition-colors"
                      >
                        <div className="aspect-square rounded-lg overflow-hidden mb-3">
                          <ArtworkImage
                            src={pl.artwork.large || pl.artwork.medium}
                            alt={pl.title}
                            className="w-full h-full group-hover:scale-[1.03] transition-transform"
                          />
                        </div>
                        <p className="text-sm font-medium text-zinc-100 truncate">
                          {pl.title}
                        </p>
                        <p className="text-xs text-zinc-400 truncate mt-0.5">
                          {pl.language || 'Playlist'}
                          {pl.songCount ? ` · ${pl.songCount} songs` : ''}
                        </p>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Album by Album */}
              {discover?.albums && discover.albums.length > 0 && (
                <section>
                  <div className="mb-4">
                    <h2 className="font-display text-xl font-semibold text-white">
                      Album by Album
                    </h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      Explore complete soundtracks with launch years
                    </p>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                    {discover.albums.slice(0, 8).map((album) => (
                      <button
                        key={album.id}
                        type="button"
                        onClick={() => openCollection('album', album.id)}
                        className="group text-left p-3 rounded-xl bg-[#121419] hover:bg-[#181B22] border border-white/[0.06] transition-colors"
                      >
                        <div className="aspect-square rounded-lg overflow-hidden mb-3">
                          <ArtworkImage
                            src={album.artwork.large || album.artwork.medium}
                            alt={album.title}
                            className="w-full h-full group-hover:scale-[1.03] transition-transform"
                          />
                        </div>
                        <p className="text-sm font-medium text-zinc-100 truncate">
                          {album.title}
                        </p>
                        <p className="text-xs text-zinc-400 truncate mt-0.5">
                          {album.artist}
                          {album.year ? ` · ${album.year}` : ''}
                        </p>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Era Shelves: Old to New Audio Collections */}
              {discover?.shelves
                .filter((shelf) => shelf.kind !== 'video')
                .map((shelf) => (
                  <section key={shelf.id}>
                    <div className="flex items-end justify-between gap-4 mb-4">
                      <div>
                        <p className="text-xs font-mono text-emerald-400 mb-0.5">
                          {shelf.eraLabel}
                        </p>
                        <h2 className="font-display text-xl font-semibold text-white">
                          {shelf.title}
                        </h2>
                        <p className="text-xs text-zinc-400 mt-0.5">{shelf.subtitle}</p>
                      </div>

                      <button
                        type="button"
                        onClick={() => playCollectionNonstop(shelf.tracks)}
                        className="px-3.5 py-2 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.1] text-zinc-200 transition-colors whitespace-nowrap shrink-0"
                      >
                        Play All
                      </button>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
                      {shelf.tracks.slice(0, 6).map((track, idx) => (
                        <TrackRow
                          key={track.id}
                          track={track}
                          index={idx}
                          isCurrent={currentTrack?.id === track.id}
                          isPlaying={isPlaying}
                          isFavorite={favoriteIds.has(track.id)}
                          onPlay={(t) => playTrack(t, shelf.tracks)}
                          onToggleFavorite={toggleFavorite}
                          onAddToQueue={addToQueue}
                          onOpenArtist={(id, name) => openCollection('artist', id, name)}
                          onOpenAlbum={(albumId) => openCollection('album', albumId)}
                        />
                      ))}
                    </div>
                  </section>
                ))}
            </>
          )}

          {/* SEARCH VIEW */}
          {view === 'search' && (
            <section className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-white">
                    {submittedQuery
                      ? `Results for "${submittedQuery}"`
                      : 'Search Songs, Albums, Playlists & Singers'}
                  </h1>
                  <p className="text-xs text-zinc-400 mt-1">
                    Type any word to find matching songs, albums, launch dates, singers, and similar tracks
                  </p>
                </div>

                {/* Date / Era Sort Controls */}
                <div className="flex items-center gap-1 p-1 rounded-lg bg-[#14171C] border border-white/[0.06] self-start sm:self-auto">
                  <ArrowUpDown size={14} className="text-zinc-500 ml-2 mr-1" />
                  {(
                    [
                      { id: 'relevance', label: 'Best Match' },
                      { id: 'oldest', label: 'Oldest First' },
                      { id: 'newest', label: 'Newest First' },
                    ] as Array<{ id: SortOrder; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSortOrder(opt.id)}
                      className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        sortOrder === opt.id
                          ? 'bg-emerald-500 text-zinc-950 font-semibold'
                          : 'text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Era Filter & Year Dropdown Row */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  {ERA_OPTIONS.map((era) => (
                    <button
                      key={era.id}
                      type="button"
                      onClick={() => {
                        setEraFilter(era.id);
                        setSelectedYear('all');
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 border ${
                        eraFilter === era.id
                          ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/40'
                          : 'bg-[#14171C] text-zinc-400 border-white/[0.06] hover:text-zinc-100'
                      }`}
                    >
                      {era.label}
                    </button>
                  ))}
                </div>

                {availableSearchYears.length > 0 && (
                  <label className="flex items-center gap-2 text-xs text-zinc-400">
                    <span>Launch Year:</span>
                    <select
                      value={selectedYear}
                      onChange={(e) => setSelectedYear(e.target.value)}
                      className="h-9 px-3 rounded-lg bg-[#14171C] border border-white/[0.08] text-xs font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-emerald-500"
                    >
                      <option value="all">All Years</option>
                      {availableSearchYears.map((yr) => (
                        <option key={yr} value={yr}>
                          {yr}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              {/* Category Tabs */}
              {searchResults && (
                <div className="flex items-center gap-1 p-1 rounded-xl bg-[#121419] border border-white/[0.06] overflow-x-auto">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'songs', label: `Songs (${filteredSearchTracks.length})` },
                      { id: 'videos', label: `Video Playlist (${searchResults.videos.length})` },
                      { id: 'similar', label: `Similar (${filteredSearchSimilar.length})` },
                      { id: 'albums', label: `Albums (${searchResults.albums.length})` },
                      { id: 'playlists', label: `Playlists (${searchResults.playlists.length})` },
                      { id: 'artists', label: `Singers (${searchResults.artists.length})` },
                    ] as Array<{ id: SearchTab; label: string }>
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setSearchTab(tab.id)}
                      className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                        searchTab === tab.id
                          ? 'bg-[#1F242D] text-white'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              )}

              {/* Imported Link Video & Audio Playlist Panel (works from top header bar or inline link box) */}
              {linkResolving && (
                <div className="flex items-center gap-3 p-5 rounded-2xl bg-[#121419] border border-emerald-500/25 text-sm text-zinc-300">
                  <Loader2 size={18} className="animate-spin text-emerald-400 shrink-0" />
                  <span>Resolving link & building ad-free Video + Background Audio Playlist...</span>
                </div>
              )}

              {linkError && !linkResolving && (
                <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-200">
                  {linkError}
                </div>
              )}

              {importedLinkResult && importedLinkResult.items.length > 0 && !linkResolving && (
                <div className="p-4 sm:p-5 rounded-2xl bg-[#121419] border border-emerald-500/25 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <p className="text-[11px] font-medium text-emerald-400 uppercase tracking-wider">
                        Imported Link Playlist ({importedLinkResult.items.length}{' '}
                        {importedLinkResult.items.length === 1 ? 'item' : 'items'})
                      </p>
                      <h2 className="font-display text-base sm:text-lg font-semibold text-white mt-0.5">
                        {importedLinkResult.title}
                      </h2>
                      <p className="text-xs text-zinc-400 mt-0.5">
                        {importedLinkResult.subtitle}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          playTrack(importedLinkResult.items[0], importedLinkResult.items)
                        }
                        className="h-9 px-3.5 rounded-lg text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-zinc-950 inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Play size={13} className="fill-zinc-950" />
                        <span>Play Video Playlist</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => playCollectionBackgroundAudio(importedLinkResult.items)}
                        className="h-9 px-3 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.1] text-zinc-100 border border-white/[0.08] inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Music size={13} />
                        <span>Background Audio Mix</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {importedLinkResult.items.map((imp) => (
                      <div
                        key={`top-imp-${imp.id}`}
                        className="flex items-center gap-3 p-2.5 rounded-xl bg-[#0B0C0E]/90 border border-white/[0.07]"
                      >
                        <ArtworkImage
                          src={imp.artwork.medium || imp.artwork.small}
                          alt={imp.title}
                          className="w-14 h-10 rounded-md shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-medium text-zinc-100 truncate">
                            {imp.title}
                          </p>
                          <p className="text-[11px] text-zinc-400 truncate mt-0.5">
                            {imp.artist}
                            {imp.duration > 0 ? ` · ${formatDuration(imp.duration)}` : ''}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5 mt-2">
                            <button
                              type="button"
                              onClick={() => playTrack(imp, importedLinkResult.items)}
                              className="h-7 px-2.5 rounded-md text-[11px] font-semibold bg-emerald-500 hover:bg-emerald-400 text-zinc-950 inline-flex items-center gap-1 whitespace-nowrap"
                            >
                              <Film size={11} />
                              <span>Watch Video</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                playExternalAsAudio(imp, importedLinkResult.items)
                              }
                              className="h-7 px-2.5 rounded-md text-[11px] font-medium bg-white/[0.07] hover:bg-white/[0.12] text-zinc-100 inline-flex items-center gap-1 whitespace-nowrap"
                            >
                              <Music size={11} />
                              <span>Bg Audio</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => addToQueue(imp)}
                              className="h-7 px-2 rounded-md text-[11px] font-medium bg-white/[0.05] hover:bg-white/[0.1] text-zinc-300 inline-flex items-center gap-1 whitespace-nowrap"
                              title="Add to Playlist Queue"
                            >
                              <ListPlus size={11} />
                              <span>Queue</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!submittedQuery && !searchLoading && !linkResolving && !importedLinkResult && (
                <div className="p-8 rounded-2xl bg-[#121419] border border-white/[0.06] text-center space-y-4">
                  <p className="text-sm text-zinc-300">
                    Search any song word, singer name, movie album, or paste a YouTube / Dailymotion link above:
                  </p>
                  <div className="flex flex-wrap justify-center gap-2">
                    {QUICK_SEARCH_WORDS.map((word) => (
                      <button
                        key={word}
                        type="button"
                        onClick={() => runSearch(word)}
                        className="px-3.5 py-2 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 transition-colors"
                      >
                        {word}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {searchLoading && (
                <div className="flex items-center gap-3 py-12 justify-center text-sm text-zinc-400">
                  <Loader2 size={20} className="animate-spin text-emerald-400" />
                  <span>Searching songs, video playlists, albums, and singers...</span>
                </div>
              )}

              {searchError && !searchLoading && (
                <div className="p-5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-sm text-rose-200 flex flex-wrap items-center justify-between gap-3">
                  <span>{searchError}</span>
                  {submittedQuery && (
                    <button
                      type="button"
                      onClick={() => runSearch(submittedQuery)}
                      className="px-3.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-xs font-semibold text-white transition-colors"
                    >
                      Retry Search
                    </button>
                  )}
                </div>
              )}

              {searchResults && !searchLoading && (
                <div className="space-y-9">
                  {searchResults.correctedQuery && (
                    <div className="px-4 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-zinc-300 flex flex-wrap items-center gap-1.5">
                      <span>Showing smart match results including:</span>
                      <button
                        type="button"
                        onClick={() => runSearch(searchResults.correctedQuery!)}
                        className="font-semibold text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
                      >
                        {searchResults.correctedQuery}
                      </button>
                    </div>
                  )}

                  {/* Direct Matching Songs */}
                  {(searchTab === 'all' || searchTab === 'songs') && (
                    <div>
                      <div className="flex items-center justify-between gap-4 mb-3">
                        <h2 className="font-display text-lg font-semibold text-white">
                          Songs ({filteredSearchTracks.length})
                        </h2>
                        {filteredSearchTracks.length > 0 && (
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => addManyToQueue(filteredSearchTracks)}
                              className="text-xs font-medium text-zinc-300 hover:text-white"
                            >
                              Queue All Results
                            </button>
                            <button
                              type="button"
                              onClick={() => playCollectionNonstop(filteredSearchTracks)}
                              className="text-xs font-medium text-emerald-400 hover:text-emerald-300"
                            >
                              Play All Non-Stop
                            </button>
                          </div>
                        )}
                      </div>

                      {filteredSearchTracks.length === 0 ? (
                        <p className="text-sm text-zinc-500 py-4">
                          No songs match this year/era filter. Try selecting "All Years" or "All Eras".
                        </p>
                      ) : (
                        <div className="space-y-1">
                          {filteredSearchTracks.map((track, idx) => (
                            <TrackRow
                              key={track.id}
                              track={track}
                              index={idx}
                              isCurrent={currentTrack?.id === track.id}
                              isPlaying={isPlaying}
                              isFavorite={favoriteIds.has(track.id)}
                              onPlay={(t) => {
                                if (t.id.startsWith('yt-') || t.id.startsWith('dm-')) {
                                  void playExternalAsAudio(t, filteredSearchTracks);
                                } else {
                                  playTrack(t, filteredSearchTracks);
                                }
                              }}
                              onToggleFavorite={toggleFavorite}
                              onAddToQueue={addToQueue}
                              onOpenArtist={(id, name) => openCollection('artist', id, name)}
                              onOpenAlbum={(albumId) => openCollection('album', albumId)}
                            />
                          ))}
                        </div>
                      )}

                      {/* Other Platform Audio & Paste Link Fallback */}
                      <div className="mt-6 p-4 sm:p-5 rounded-2xl bg-[#121419] border border-emerald-500/20 space-y-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div>
                            <h3 className="font-display text-sm sm:text-base font-semibold text-white">
                              Song Missing Here? Paste Link or Play Cross-Platform (Video + Background Audio)
                            </h3>
                            <p className="text-xs text-zinc-400 mt-0.5">
                              Paste any YouTube / Dailymotion song or playlist link (here or in the top search bar) to build a non-stop Video Playlist with automatic screen-off background playback.
                            </p>
                          </div>
                        </div>

                        <form
                          onSubmit={handleResolveLinkSubmit}
                          className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1"
                        >
                          <div className="relative flex-1">
                            <Link2
                              size={15}
                              className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500 pointer-events-none"
                            />
                            <input
                              type="url"
                              value={externalLinkUrl}
                              onChange={(e) => setExternalLinkUrl(e.target.value)}
                              placeholder="Paste YouTube / Dailymotion video or playlist link, or direct media URL..."
                              className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#0B0C0E] border border-white/[0.08] text-xs sm:text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={linkResolving}
                            className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-zinc-950 font-semibold text-xs whitespace-nowrap inline-flex items-center justify-center gap-1.5"
                          >
                            {linkResolving ? (
                              <>
                                <Loader2 size={13} className="animate-spin" />
                                <span>Loading Link...</span>
                              </>
                            ) : (
                              <span>Load Playlist / Link</span>
                            )}
                          </button>
                        </form>
                      </div>
                    </div>
                  )}

                  {/* Search Video Playlist Results */}
                  {(searchTab === 'all' || searchTab === 'videos') &&
                    searchResults.videos.length > 0 && (
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                          <div className="flex items-center gap-2">
                            <Video size={17} className="text-emerald-400" />
                            <h2 className="font-display text-lg font-semibold text-white">
                              Video Playlist ({searchResults.videos.length})
                            </h2>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => addManyToQueue(searchResults.videos)}
                              className="h-8 px-3 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.1] text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <ListPlus size={13} />
                              <span>Queue Playlist</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                playCollectionBackgroundAudio(searchResults.videos)
                              }
                              className="h-8 px-3 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.1] text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <Music size={13} />
                              <span>Play Bg Audio Mix</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                playTrack(searchResults.videos[0], searchResults.videos)
                              }
                              className="h-8 px-3.5 rounded-lg text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-zinc-950 inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <Play size={13} className="fill-zinc-950" />
                              <span>Play Video Playlist</span>
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                          {searchResults.videos.slice(0, 12).map((vid) => (
                            <div
                              key={`sv-${vid.id}`}
                              className="rounded-xl bg-[#121419] border border-white/[0.07] overflow-hidden flex flex-col"
                            >
                              <button
                                type="button"
                                onClick={() => playTrack(vid, searchResults.videos)}
                                className="group relative aspect-video w-full overflow-hidden bg-black text-left"
                              >
                                <ArtworkImage
                                  src={vid.artwork.large || vid.artwork.medium}
                                  alt={vid.title}
                                  className="w-full h-full group-hover:scale-[1.03] transition-transform"
                                />
                                <span className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                  <span className="w-11 h-11 rounded-full bg-emerald-500 text-zinc-950 flex items-center justify-center shadow-lg">
                                    <Play size={18} className="fill-zinc-950 ml-0.5" />
                                  </span>
                                </span>
                                {vid.duration > 0 && (
                                  <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/80 text-[10px] font-mono tabular-nums text-zinc-100">
                                    {formatDuration(vid.duration)}
                                  </span>
                                )}
                              </button>

                              <div className="p-3 flex-1 flex flex-col justify-between gap-2.5">
                                <div className="min-w-0">
                                  <p className="text-xs font-medium text-zinc-100 line-clamp-2 leading-snug">
                                    {vid.title}
                                  </p>
                                  <p className="text-[11px] text-zinc-400 truncate mt-1">
                                    {vid.artist}
                                  </p>
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => playTrack(vid, searchResults.videos)}
                                    className="h-7 px-2.5 rounded-md text-[11px] font-semibold bg-emerald-500 hover:bg-emerald-400 text-zinc-950 inline-flex items-center gap-1 whitespace-nowrap"
                                  >
                                    <Film size={11} />
                                    <span>Watch</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      playExternalAsAudio(vid, searchResults.videos)
                                    }
                                    className="h-7 px-2.5 rounded-md text-[11px] font-medium bg-white/[0.07] hover:bg-white/[0.12] text-zinc-100 inline-flex items-center gap-1 whitespace-nowrap"
                                  >
                                    <Music size={11} />
                                    <span>Bg Audio</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => addToQueue(vid)}
                                    className="h-7 px-2 rounded-md text-[11px] font-medium bg-white/[0.05] hover:bg-white/[0.1] text-zinc-300 inline-flex items-center gap-1 whitespace-nowrap"
                                    title="Add video to Up Next playlist"
                                  >
                                    <ListPlus size={11} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                  {/* Milte Julte (Similar) Songs */}
                  {(searchTab === 'all' || searchTab === 'similar') &&
                    filteredSearchSimilar.length > 0 && (
                      <div>
                        <div className="flex items-center justify-between gap-4 mb-3">
                          <div className="flex items-center gap-2">
                            <Sparkles size={16} className="text-emerald-400" />
                            <h2 className="font-display text-lg font-semibold text-white">
                              Similar & Related Songs (Milte Julte)
                            </h2>
                          </div>
                          <button
                            type="button"
                            onClick={() => playCollectionNonstop(filteredSearchSimilar)}
                            className="text-xs font-medium text-emerald-400 hover:text-emerald-300"
                          >
                            Play Similar Mix
                          </button>
                        </div>

                        <div className="space-y-1">
                          {filteredSearchSimilar.map((track, idx) => (
                            <TrackRow
                              key={track.id}
                              track={track}
                              index={idx}
                              isCurrent={currentTrack?.id === track.id}
                              isPlaying={isPlaying}
                              isFavorite={favoriteIds.has(track.id)}
                              onPlay={(t) => playTrack(t, filteredSearchSimilar)}
                              onToggleFavorite={toggleFavorite}
                              onAddToQueue={addToQueue}
                              onOpenArtist={(id, name) => openCollection('artist', id, name)}
                              onOpenAlbum={(albumId) => openCollection('album', albumId)}
                            />
                          ))}
                        </div>
                      </div>
                    )}

                  {/* Matching Albums */}
                  {(searchTab === 'all' || searchTab === 'albums') &&
                    searchResults.albums.length > 0 && (
                      <div>
                        <h2 className="font-display text-lg font-semibold text-white mb-3">
                          Albums ({searchResults.albums.length})
                        </h2>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                          {searchResults.albums.map((album) => (
                            <AlbumCard
                              key={album.id}
                              album={album}
                              onOpen={() => openCollection('album', album.id)}
                            />
                          ))}
                        </div>
                      </div>
                    )}

                  {/* Matching Playlists */}
                  {(searchTab === 'all' || searchTab === 'playlists') &&
                    searchResults.playlists.length > 0 && (
                      <div>
                        <h2 className="font-display text-lg font-semibold text-white mb-3">
                          Playlists ({searchResults.playlists.length})
                        </h2>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                          {searchResults.playlists.map((pl) => (
                            <PlaylistCard
                              key={pl.id}
                              playlist={pl}
                              onOpen={() => openCollection('playlist', pl.id)}
                            />
                          ))}
                        </div>
                      </div>
                    )}

                  {/* Matching Singers */}
                  {(searchTab === 'all' || searchTab === 'artists') &&
                    searchResults.artists.length > 0 && (
                      <div>
                        <h2 className="font-display text-lg font-semibold text-white mb-3">
                          Singers ({searchResults.artists.length})
                        </h2>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          {searchResults.artists.map((artist) => (
                            <ArtistCard
                              key={artist.id}
                              artist={artist}
                              onOpen={() => openCollection('artist', artist.id, artist.name)}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                </div>
              )}
            </section>
          )}

          {/* COLLECTION DETAIL VIEW (Album / Playlist / Singer) */}
          {view === 'detail' && (
            <section className="space-y-6">
              <button
                type="button"
                onClick={() => setView(previousView === 'detail' ? 'discover' : previousView)}
                className="inline-flex items-center gap-2 text-sm text-zinc-400 hover:text-white transition-colors"
              >
                <ArrowLeft size={16} />
                <span>Back</span>
              </button>

              {detailLoading && (
                <div className="flex items-center gap-3 py-12 justify-center text-sm text-zinc-400">
                  <Loader2 size={20} className="animate-spin text-emerald-400" />
                  <span>Loading tracks...</span>
                </div>
              )}

              {detailError && !detailLoading && (
                <div className="p-6 rounded-xl bg-rose-500/10 border border-rose-500/20 text-sm text-rose-200">
                  {detailError}
                </div>
              )}

              {detail && !detailLoading && (
                <>
                  <div className="flex flex-col sm:flex-row items-start sm:items-end gap-6 p-6 rounded-2xl bg-[#121419] border border-white/[0.07]">
                    <ArtworkImage
                      src={detail.artwork}
                      alt={detail.title}
                      className={`w-36 h-36 sm:w-44 sm:h-44 shrink-0 shadow-xl ${
                        detail.type === 'artist' ? 'rounded-full' : 'rounded-xl'
                      }`}
                      iconSize={36}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-emerald-400 uppercase tracking-wider">
                        {detail.type === 'artist'
                          ? 'Singer Discography'
                          : detail.type === 'album'
                            ? 'Full Album'
                            : 'Curated Playlist'}
                      </p>
                      <h1 className="font-display text-2xl sm:text-3xl font-bold text-white mt-1 text-balance">
                        {detail.title}
                      </h1>
                      {detail.subtitle && (
                        <p className="text-sm text-zinc-300 mt-1">{detail.subtitle}</p>
                      )}
                      {detail.meta && (
                        <p className="text-xs font-mono text-zinc-400 mt-1.5">
                          {detail.meta}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2.5 mt-5">
                        <button
                          type="button"
                          onClick={() => playCollectionNonstop(filteredDetailTracks, false)}
                          className="h-10 px-5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs inline-flex items-center gap-2 transition-colors whitespace-nowrap"
                        >
                          <Play size={15} className="fill-zinc-950" />
                          <span>Play All Non-Stop</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => playCollectionNonstop(filteredDetailTracks, true)}
                          className="h-10 px-4 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-zinc-100 font-medium text-xs inline-flex items-center gap-2 transition-colors whitespace-nowrap"
                        >
                          <Shuffle size={15} />
                          <span>Shuffle</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Era / Sort Bar inside Detail */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {ERA_OPTIONS.map((era) => (
                        <button
                          key={era.id}
                          type="button"
                          onClick={() => setEraFilter(era.id)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                            eraFilter === era.id
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : 'bg-[#14171C] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {era.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-2">
                      {availableDetailYears.length > 0 && (
                        <select
                          value={selectedYear}
                          onChange={(e) => setSelectedYear(e.target.value)}
                          aria-label="Filter by launch year"
                          className="h-9 px-3 rounded-lg bg-[#14171C] border border-white/[0.08] text-xs font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-emerald-500"
                        >
                          <option value="all">All Years</option>
                          {availableDetailYears.map((yr) => (
                            <option key={yr} value={yr}>
                              {yr}
                            </option>
                          ))}
                        </select>
                      )}

                      <div className="flex items-center gap-1 p-1 rounded-lg bg-[#14171C]">
                        {(
                          [
                            { id: 'relevance', label: 'Default' },
                            { id: 'oldest', label: 'Oldest First' },
                            { id: 'newest', label: 'Newest First' },
                          ] as Array<{ id: SortOrder; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setSortOrder(opt.id)}
                            className={`px-2.5 py-1 text-xs rounded-md transition-colors ${
                              sortOrder === opt.id
                                ? 'bg-emerald-500 text-zinc-950 font-semibold'
                                : 'text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1">
                    {filteredDetailTracks.map((track, idx) => (
                      <TrackRow
                        key={track.id}
                        track={track}
                        index={idx}
                        isCurrent={currentTrack?.id === track.id}
                        isPlaying={isPlaying}
                        isFavorite={favoriteIds.has(track.id)}
                        onPlay={(t) => playTrack(t, filteredDetailTracks)}
                        onToggleFavorite={toggleFavorite}
                        onAddToQueue={addToQueue}
                        onOpenArtist={(id, name) => openCollection('artist', id, name)}
                        onOpenAlbum={(albumId) => openCollection('album', albumId)}
                      />
                    ))}
                  </div>

                  {detail.albums && detail.albums.length > 0 && (
                    <div className="pt-4">
                      <h2 className="font-display text-xl font-semibold text-white mb-4">
                        Albums by {detail.title}
                      </h2>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                        {detail.albums.map((album) => (
                          <AlbumCard
                            key={album.id}
                            album={album}
                            onOpen={() => openCollection('album', album.id)}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {/* FAVORITES VIEW */}
          {view === 'favorites' && (
            <section className="space-y-6">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-white">
                    Saved Favorites
                  </h1>
                  <p className="text-xs text-zinc-400 mt-1">
                    {favorites.length} {favorites.length === 1 ? 'track' : 'tracks'} saved on this device
                  </p>
                </div>
                {favorites.length > 0 && (
                  <button
                    type="button"
                    onClick={() => playCollectionNonstop(favorites)}
                    className="h-10 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <Play size={14} className="fill-zinc-950" />
                    <span>Play All</span>
                  </button>
                )}
              </div>

              {favorites.length === 0 ? (
                <div className="p-10 rounded-2xl bg-[#121419] border border-white/[0.06] text-center space-y-3">
                  <Heart size={28} className="mx-auto text-zinc-600" />
                  <p className="text-sm text-zinc-300">No favorite tracks yet.</p>
                  <button
                    type="button"
                    onClick={() => setView('discover')}
                    className="px-4 py-2 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] text-xs font-medium text-white"
                  >
                    Explore Music
                  </button>
                </div>
              ) : (
                <div className="space-y-1">
                  {favorites.map((track, idx) => (
                    <TrackRow
                      key={track.id}
                      track={track}
                      index={idx}
                      isCurrent={currentTrack?.id === track.id}
                      isPlaying={isPlaying}
                      isFavorite={true}
                      onPlay={(t) => playTrack(t, favorites)}
                      onToggleFavorite={toggleFavorite}
                      onAddToQueue={addToQueue}
                      onOpenArtist={(id, name) => openCollection('artist', id, name)}
                      onOpenAlbum={(albumId) => openCollection('album', albumId)}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {/* QUEUE VIEW */}
          {view === 'queue' && (
            <section className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-white">
                    Up Next Queue
                  </h1>
                  <p className="text-xs text-zinc-400 mt-1">
                    Continuous playback order & automatic radio continuation
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setAutoplayRadio((prev) => !prev)}
                    className={`h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors ${
                      autoplayRadio
                        ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                        : 'bg-[#14171C] text-zinc-400 border-white/[0.06]'
                    }`}
                  >
                    <Radio size={14} />
                    <span>Autoplay Radio: {autoplayRadio ? 'On' : 'Off'}</span>
                  </button>

                  {queue.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setQueue([])}
                      className="h-9 px-3 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-white/[0.1] text-zinc-300 inline-flex items-center gap-1.5"
                    >
                      <Trash2 size={14} />
                      <span>Clear</span>
                    </button>
                  )}
                </div>
              </div>

              {currentTrack && (
                <div>
                  <p className="text-xs font-medium text-zinc-500 mb-2">Now Playing</p>
                  <TrackRow
                    track={currentTrack}
                    isCurrent={true}
                    isPlaying={isPlaying}
                    isFavorite={favoriteIds.has(currentTrack.id)}
                    onPlay={(t) => playTrack(t)}
                    onToggleFavorite={toggleFavorite}
                  />
                </div>
              )}

              <div>
                <p className="text-xs font-medium text-zinc-500 mb-2">
                  Queued Tracks ({queue.length})
                </p>
                {queue.length === 0 ? (
                  <div className="p-8 rounded-2xl bg-[#121419] border border-white/[0.06] text-center text-sm text-zinc-400">
                    Queue is empty. {autoplayRadio ? 'Similar songs will automatically play next when the current track finishes.' : 'Add tracks with the + button.'}
                  </div>
                ) : (
                  <div className="space-y-1">
                    {queue.map((track, idx) => (
                      <TrackRow
                        key={`${track.id}-${idx}`}
                        track={track}
                        index={idx}
                        isCurrent={false}
                        isPlaying={false}
                        isFavorite={favoriteIds.has(track.id)}
                        onPlay={(t) => playTrack(t, queue.slice(idx))}
                        onToggleFavorite={toggleFavorite}
                        onRemoveFromQueue={removeFromQueue}
                      />
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}
        </main>
      </div>

      {/* Toast Feedback */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-32 md:bottom-24 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-xl bg-[#1C2028] text-xs font-medium text-zinc-100 border border-white/[0.1] shadow-lg whitespace-nowrap"
        >
          {toastMessage}
        </div>
      )}

      {/* Persistent Bottom Area (Respecting 15% mobile sticky cap: 56px mini-player + 48px nav = 104px) */}
      <div className="fixed bottom-0 left-0 right-0 z-30 md:left-64 lg:left-68">
        <PlayerBar
          currentTrack={currentTrack}
          isPlaying={isPlaying}
          isBuffering={isBuffering}
          currentTime={currentTime}
          duration={duration}
          volume={volume}
          isMuted={isMuted}
          shuffle={shuffle}
          repeat={repeat}
          quality={quality}
          isFavorite={currentTrack ? favoriteIds.has(currentTrack.id) : false}
          queueCount={queue.length}
          isVideoAudioOnly={videoAudioOnlyMode}
          onTogglePlay={togglePlay}
          onPrev={handlePrev}
          onNext={handleNext}
          onSeek={handleSeek}
          onVolumeChange={(v) => {
            setVolume(v);
            if (v > 0 && isMuted) setIsMuted(false);
          }}
          onToggleMute={() => setIsMuted((m) => !m)}
          onToggleShuffle={() => setShuffle((s) => !s)}
          onCycleRepeat={cycleRepeat}
          onToggleFavorite={() => currentTrack && toggleFavorite(currentTrack)}
          onCycleQuality={cycleQuality}
          onOpenQueue={() => setView('queue')}
          onOpenNowPlaying={() => setNowPlayingOpen(true)}
          onSwitchMedia={toggleVideoAudioOnlyMode}
        />

        {/* Mobile Bottom Tab Bar (48px height) */}
        <nav
          className="md:hidden grid grid-cols-4 h-12 bg-[#0E1014]/95 backdrop-blur-lg border-t border-white/[0.08]"
          aria-label="Mobile navigation"
        >
          {(
            [
              { id: 'discover', label: 'Home', icon: Compass },
              { id: 'search', label: 'Search', icon: Search },
              { id: 'favorites', label: 'Liked', icon: Heart },
              { id: 'queue', label: 'Queue', icon: ListMusic },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors ${
                  active ? 'text-emerald-400' : 'text-zinc-400'
                }`}
              >
                <Icon size={18} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Expanded Now Playing Video Playlist, Audio & Synced Lyrics Sheet */}
      <NowPlayingSheet
        open={nowPlayingOpen}
        track={currentTrack}
        streamUrl={currentStreamUrl}
        isPlaying={isPlaying}
        isBuffering={isBuffering}
        currentTime={currentTime}
        duration={duration}
        shuffle={shuffle}
        repeat={repeat}
        quality={quality}
        volume={volume}
        isMuted={isMuted}
        isFavorite={currentTrack ? favoriteIds.has(currentTrack.id) : false}
        queue={queue}
        videoRef={videoRef}
        isVideoAudioOnly={videoAudioOnlyMode}
        onToggleVideoAudioOnly={toggleVideoAudioOnlyMode}
        onPlayQueueItem={(qTrack, qIdx) => playTrack(qTrack, queue.slice(qIdx))}
        onClose={() => setNowPlayingOpen(false)}
        onTogglePlay={togglePlay}
        onPrev={handlePrev}
        onNext={handleNext}
        onSeek={handleSeek}
        onToggleShuffle={() => setShuffle((s) => !s)}
        onCycleRepeat={cycleRepeat}
        onSelectQuality={setQuality}
        onVolumeChange={(v) => {
          setVolume(v);
          if (v > 0 && isMuted) setIsMuted(false);
        }}
        onToggleMute={() => setIsMuted((m) => !m)}
        onToggleFavorite={() => currentTrack && toggleFavorite(currentTrack)}
        onOpenArtist={(id, name) => openCollection('artist', id, name)}
        ytControlRef={ytControlRef}
        dmControlRef={dmControlRef}
        onYtTimeUpdate={(cur, dur) => {
          if (bgHandoffActiveRef.current) return;
          setCurrentTime(cur);
          if (dur > 0) setDuration(dur);
          if (
            bgShadowSyncRef.current &&
            matchedBgAudioUrlRef.current &&
            audioRef.current &&
            !audioRef.current.paused &&
            Number.isFinite(audioRef.current.duration) &&
            Math.abs(audioRef.current.currentTime - cur) > 2.2
          ) {
            audioRef.current.currentTime = cur;
          }
        }}
        onEmbedLoaded={() => {
          if (bgHandoffActiveRef.current) {
            ytControlRef.current?.pause();
            dmControlRef.current?.pause();
            return;
          }
          setIsBuffering(false);
        }}
        onEmbedEnded={() => {
          if (bgHandoffActiveRef.current) return;
          handleNextRef.current();
        }}
        onEmbedPlayState={(playing) => {
          if (bgHandoffActiveRef.current) {
            if (playing) {
              ytControlRef.current?.pause();
              dmControlRef.current?.pause();
            }
            return;
          }
          if (!playing && document.hidden && isPlayingRef.current) {
            setTimeout(() => {
              if (!document.hidden || !isPlayingRef.current || bgHandoffActiveRef.current) return;
              const url = currentTrack ? selectStreamUrl(currentTrack, quality) : '';
              if (url.startsWith('yt://')) ytControlRef.current?.play();
              else if (url.startsWith('dm-embed://')) dmControlRef.current?.play();
            }, 120);
            return;
          }
          setIsPlaying(playing);
          if (playing) setIsBuffering(false);
        }}
        onEmbedWaiting={(waiting) => {
          if (bgHandoffActiveRef.current) return;
          setIsBuffering(waiting);
        }}
      />
    </div>
  );
}

function AlbumCard({
  album,
  onOpen,
}: {
  album: AlbumSummary;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group text-left p-3 rounded-xl bg-[#121419] hover:bg-[#181B22] border border-white/[0.06] transition-colors"
    >
      <div className="aspect-square rounded-lg overflow-hidden mb-3 relative">
        <ArtworkImage
          src={album.artwork.large || album.artwork.medium}
          alt={album.title}
          className="w-full h-full group-hover:scale-[1.03] transition-transform"
        />
        <span className="absolute bottom-2 right-2 w-8 h-8 rounded-full bg-black/70 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
          <Disc3 size={15} />
        </span>
      </div>
      <p className="text-sm font-medium text-zinc-100 truncate">{album.title}</p>
      <p className="text-xs text-zinc-400 truncate mt-0.5">
        {album.artist}
        {album.year ? ` · ${album.year}` : ''}
      </p>
    </button>
  );
}

function PlaylistCard({
  playlist,
  onOpen,
}: {
  playlist: PlaylistSummary;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group text-left p-3 rounded-xl bg-[#121419] hover:bg-[#181B22] border border-white/[0.06] transition-colors"
    >
      <div className="aspect-square rounded-lg overflow-hidden mb-3">
        <ArtworkImage
          src={playlist.artwork.large || playlist.artwork.medium}
          alt={playlist.title}
          className="w-full h-full group-hover:scale-[1.03] transition-transform"
        />
      </div>
      <p className="text-sm font-medium text-zinc-100 truncate">{playlist.title}</p>
      <p className="text-xs text-zinc-400 truncate mt-0.5">
        {playlist.language || 'Playlist'}
        {playlist.songCount ? ` · ${playlist.songCount} songs` : ''}
      </p>
    </button>
  );
}

function ArtistCard({
  artist,
  onOpen,
}: {
  artist: ArtistSummary;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex items-center gap-3 p-3 rounded-xl bg-[#121419] hover:bg-[#181B22] border border-white/[0.06] transition-colors text-left"
    >
      <ArtworkImage
        src={artist.artwork.medium || artist.artwork.small}
        alt={artist.name}
        className="w-12 h-12 rounded-full shrink-0"
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-zinc-100 truncate">{artist.name}</p>
        <p className="text-xs text-zinc-500 flex items-center gap-1 mt-0.5">
          <Mic2 size={11} />
          <span>Singer</span>
        </p>
      </div>
    </button>
  );
}
