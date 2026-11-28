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
  ArrowLeftRight,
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
  Lock,
  Mic2,
  Music,
  Pause,
  Play,
  Radio,
  Search,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Video,
  Volume2,
  X,
} from 'lucide-react';
import heroImage from './assets/images/hero_listening_room_1794531039131.jpg';
import { ArtworkImage } from './components/ArtworkImage';
import { Equalizer } from './components/Equalizer';
import { LyricsOverlay } from './components/LyricsOverlay';
import {
  ensureYouTubeIframeApi,
  NowPlayingSheet,
  type YouTubePlayerControls,
} from './components/NowPlayingSheet';
import { PlayerBar } from './components/PlayerBar';
import { ScreenLockOverlay } from './components/ScreenLockOverlay';
import { TrackRow } from './components/TrackRow';
import { YouTubeBrandIcon, YouTubeHub } from './components/YouTubeHub';
import type {
  AlbumSummary,
  AppView,
  ArtistSummary,
  AudioQuality,
  CollectionDetail,
  CrossfadeDuration,
  DiscoverPayload,
  EqualizerPresetId,
  EraFilter,
  PlaylistSummary,
  RepeatMode,
  ResolvedLinkResponse,
  SearchResponse,
  SortOrder,
  Track,
} from './types/music';
import {
  clampNormGain,
  formatDbBadge,
  linearToDb,
  loadNormEnabled,
  loadTrackNormGains,
  NORM_MAKEUP_LINEAR,
  persistTrackNormGains,
  saveNormEnabled,
  TARGET_RMS_DBFS,
} from './utils/audioNormalizer';
import {
  clampEqDb,
  DEFAULT_EQ_CONFIG,
  EQ_BANDS,
  EQ_PRESETS,
  FLAT_EQ_GAINS,
  getEqPresetLabel,
  isEqNonFlat,
  type EqGains,
  type EqualizerConfig,
} from './utils/equalizer';
import { formatDuration, selectStreamUrl } from './utils/format';
import {
  fetchCollectionData,
  fetchDiscoverData,
  fetchMatchAudioData,
  fetchMatchVideoData,
  fetchSearchData,
  fetchSuggestionsData,
  fetchYouTubeFeedData,
  getCachedBackendStatus,
  resolveExternalLinkData,
} from './utils/musicClient';

const FAVORITES_STORAGE_KEY = 'swara_favorites_v1';
const QUALITY_STORAGE_KEY = 'swara_quality_v1';
const CROSSFADE_STORAGE_KEY = 'swara_crossfade_v1';
const EQ_STORAGE_KEY = 'swara_eq_v1';
const SCREEN_LOCK_STORAGE_KEY = 'swara_screen_lock_v1';
const CROSSFADE_OPTIONS: CrossfadeDuration[] = [0, 3, 5, 8];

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

interface CrossfadeSession {
  timerId: number | null;
  fallbackStartTimer: number | null;
  outDeck: 0 | 1;
  inDeck: 0 | 1;
  startedAt: number | null;
  durationMs: number;
  elapsedBeforePauseMs: number;
  paused: boolean;
  progress: number;
}

export default function App() {
  const deck0Ref = useRef<HTMLAudioElement | null>(null);
  const deck1Ref = useRef<HTMLAudioElement | null>(null);
  const deckHls0Ref = useRef<Hls | null>(null);
  const deckHls1Ref = useRef<Hls | null>(null);
  const activeDeckRef = useRef<0 | 1>(0);
  const crossfadeSessionRef = useRef<CrossfadeSession | null>(null);
  const crossfadeTriggeredForTrackIdRef = useRef<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoHlsRef = useRef<Hls | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const playTrackRef = useRef<(track: Track, list?: Track[]) => void>(() => {});
  const playExternalRef = useRef<(track: Track, list?: Track[]) => Promise<void>>(async () => {});
  const handleNextRef = useRef<() => void>(() => {});
  const handlePrevRef = useRef<() => void>(() => {});
  const searchSeqRef = useRef(0);
  const ytSearchSeqRef = useRef(0);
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
  const [crossfadeSec, setCrossfadeSec] = useState<CrossfadeDuration>(() => {
    try {
      const saved = Number(localStorage.getItem(CROSSFADE_STORAGE_KEY));
      if (saved === 0 || saved === 3 || saved === 5 || saved === 8) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return 5;
  });
  const [isCrossfading, setIsCrossfading] = useState(false);
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [lyricsOverlayOpen, setLyricsOverlayOpen] = useState(false);
  const [eqOpen, setEqOpen] = useState(false);
  const [eqConfig, setEqConfig] = useState<EqualizerConfig>(() => {
    try {
      const raw = localStorage.getItem(EQ_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<EqualizerConfig>;
        if (
          typeof parsed.enabled === 'boolean' &&
          Array.isArray(parsed.gains) &&
          parsed.gains.length === 10
        ) {
          return {
            enabled: parsed.enabled,
            preset: (parsed.preset as EqualizerPresetId) || 'custom',
            gains: parsed.gains.map((v) => clampEqDb(Number(v))) as EqGains,
            preamp: clampEqDb(Number(parsed.preamp ?? 0), -6, 6),
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_EQ_CONFIG;
  });
  const [eqAnalyserNode, setEqAnalyserNode] = useState<AnalyserNode | null>(null);
  const [volumeNormEnabled, setVolumeNormEnabled] = useState<boolean>(() => loadNormEnabled());
  const [normGainDb, setNormGainDb] = useState<number>(0);
  const [bgHandoffActive, setBgHandoffActive] = useState<boolean>(false);
  const [screenLocked, setScreenLocked] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SCREEN_LOCK_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [ytVideos, setYtVideos] = useState<Track[]>([]);
  const [ytLoading, setYtLoading] = useState(false);
  const [ytError, setYtError] = useState('');
  const [ytCategory, setYtCategory] = useState('trending');
  const [ytQuery, setYtQuery] = useState('trending hindi official video songs 2025');
  const [videoAudioOnlyMode, setVideoAudioOnlyMode] = useState(false);
  const [toastMessage, setToastMessage] = useState('');
  const ytControlRef = useRef<YouTubePlayerControls | null>(null);
  const dmControlRef = useRef<YouTubePlayerControls | null>(null);
  const embedFallbackTriedRef = useRef<Set<string>>(new Set());
  const corsRetryAttemptedRef = useRef<Set<string>>(new Set());
  const consecutiveFailuresRef = useRef<number>(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const eqPreampNodeRef = useRef<GainNode | null>(null);
  const eqFiltersRef = useRef<BiquadFilterNode[]>([]);
  const eqAnalyserRef = useRef<AnalyserNode | null>(null);
  const deckNormGainsRef = useRef<WeakMap<HTMLMediaElement, GainNode>>(new WeakMap());
  const normCompNodeRef = useRef<DynamicsCompressorNode | null>(null);
  const normMakeupNodeRef = useRef<GainNode | null>(null);
  const trackNormMapRef = useRef<Record<string, number>>(loadTrackNormGains());
  const currentNormLinearRef = useRef<number>(1);
  const volumeNormEnabledRef = useRef<boolean>(volumeNormEnabled);
  const normPersistTickRef = useRef<number>(0);
  const connectedMediaSourcesRef = useRef<WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>>(
    new WeakMap()
  );
  const eqConfigRef = useRef<EqualizerConfig>(eqConfig);
  const screenLockedRef = useRef(screenLocked);
  const bgUnlockingRef = useRef(false);
  const isPlayingRef = useRef(false);
  const currentTrackIdRef = useRef<string | null>(null);
  const currentTrackRef = useRef<Track | null>(null);
  const isEmbedTrackRef = useRef(false);
  const bgShieldAudioRef = useRef<HTMLAudioElement | null>(null);
  const silentLoopUrlRef = useRef<string | null>(null);
  const crossfadeSecRef = useRef<CrossfadeDuration>(crossfadeSec);
  const masterVolumeRef = useRef({ volume, isMuted });
  const queueRef = useRef<Track[]>(queue);
  const shuffleRef = useRef(shuffle);
  const repeatRef = useRef(repeat);

  crossfadeSecRef.current = crossfadeSec;
  masterVolumeRef.current = { volume, isMuted };
  queueRef.current = queue;
  shuffleRef.current = shuffle;
  repeatRef.current = repeat;
  currentTrackRef.current = currentTrack;
  screenLockedRef.current = screenLocked;
  eqConfigRef.current = eqConfig;
  volumeNormEnabledRef.current = volumeNormEnabled;

  const setHandoffActive = useCallback((active: boolean) => {
    bgHandoffActiveRef.current = active;
    setBgHandoffActive(active);
  }, []);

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

  useEffect(() => {
    try {
      localStorage.setItem(CROSSFADE_STORAGE_KEY, String(crossfadeSec));
    } catch {
      // ignore
    }
  }, [crossfadeSec]);

  useEffect(() => {
    try {
      localStorage.setItem(SCREEN_LOCK_STORAGE_KEY, screenLocked ? '1' : '0');
    } catch {
      // ignore
    }
  }, [screenLocked]);

  // Persist & apply 10-band Web Audio API Equalizer + Auto Volume Normalization DSP
  const applyNormToGraph = useCallback(
    (enabled: boolean, trimLinear: number, timeConstant = 0.08) => {
      const ctx = audioCtxRef.current;
      const comp = normCompNodeRef.current;
      const makeup = normMakeupNodeRef.current;
      if (!ctx || !comp || !makeup) return;

      const now = ctx.currentTime;
      const activeAudioEl =
        activeDeckRef.current === 0 ? deck0Ref.current : deck1Ref.current;
      const targetEls = crossfadeSessionRef.current
        ? [activeAudioEl]
        : [deck0Ref.current, deck1Ref.current, videoRef.current];

      for (const el of targetEls) {
        if (!el) continue;
        const deckGain = deckNormGainsRef.current.get(el);
        if (deckGain) {
          deckGain.gain.setTargetAtTime(
            enabled ? clampNormGain(trimLinear) : 1,
            now,
            timeConstant
          );
        }
      }

      if (enabled) {
        comp.threshold.setTargetAtTime(-18, now, 0.04);
        comp.knee.setTargetAtTime(18, now, 0.04);
        comp.ratio.setTargetAtTime(3.6, now, 0.04);
        comp.attack.setTargetAtTime(0.012, now, 0.02);
        comp.release.setTargetAtTime(0.25, now, 0.02);
        makeup.gain.setTargetAtTime(NORM_MAKEUP_LINEAR, now, 0.05);
      } else {
        comp.threshold.setTargetAtTime(0, now, 0.04);
        comp.knee.setTargetAtTime(0, now, 0.04);
        comp.ratio.setTargetAtTime(1, now, 0.04);
        makeup.gain.setTargetAtTime(1, now, 0.04);
      }
    },
    []
  );

  const applyEqConfigToGraph = useCallback((cfg: EqualizerConfig) => {
    const ctx = audioCtxRef.current;
    const preamp = eqPreampNodeRef.current;
    const filters = eqFiltersRef.current;
    if (!ctx || !preamp || filters.length === 0) return;

    const now = ctx.currentTime;
    const preampLinear = cfg.enabled ? Math.pow(10, cfg.preamp / 20) : 1;
    preamp.gain.setTargetAtTime(preampLinear, now, 0.02);

    filters.forEach((filter, idx) => {
      const targetDb = cfg.enabled ? (cfg.gains[idx] ?? 0) : 0;
      filter.gain.setTargetAtTime(targetDb, now, 0.02);
    });
  }, []);

  const ensureEqGraph = useCallback(() => {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      if (!audioCtxRef.current) {
        const ctx = new AudioCtx();
        const preamp = ctx.createGain();
        const normComp = ctx.createDynamicsCompressor();
        const normMakeup = ctx.createGain();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.78;

        const filters: BiquadFilterNode[] = EQ_BANDS.map((band) => {
          const filter = ctx.createBiquadFilter();
          filter.type = band.type;
          filter.frequency.value = band.hz;
          filter.Q.value = band.q;
          filter.gain.value = 0;
          return filter;
        });

        let head: AudioNode = preamp;
        for (const f of filters) {
          head.connect(f);
          head = f;
        }
        head.connect(normComp);
        normComp.connect(normMakeup);
        normMakeup.connect(analyser);
        analyser.connect(ctx.destination);

        audioCtxRef.current = ctx;
        eqPreampNodeRef.current = preamp;
        eqFiltersRef.current = filters;
        normCompNodeRef.current = normComp;
        normMakeupNodeRef.current = normMakeup;
        eqAnalyserRef.current = analyser;
        setEqAnalyserNode(analyser);
      }

      const ctx = audioCtxRef.current;
      const preamp = eqPreampNodeRef.current;
      if (ctx && preamp) {
        for (const mediaEl of [deck0Ref.current, deck1Ref.current, videoRef.current]) {
          if (mediaEl && !connectedMediaSourcesRef.current.has(mediaEl)) {
            try {
              const source = ctx.createMediaElementSource(mediaEl);
              const elTrim = ctx.createGain();
              source.connect(elTrim);
              elTrim.connect(preamp);
              connectedMediaSourcesRef.current.set(mediaEl, source);
              deckNormGainsRef.current.set(mediaEl, elTrim);
            } catch {
              // skip if element cannot attach cleanly
            }
          }
        }
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        applyEqConfigToGraph(eqConfigRef.current);
        applyNormToGraph(volumeNormEnabledRef.current, currentNormLinearRef.current, 0.04);
      }
    } catch {
      // browser blocked AudioContext creation
    }
  }, [applyEqConfigToGraph, applyNormToGraph]);

  useEffect(() => {
    try {
      localStorage.setItem(EQ_STORAGE_KEY, JSON.stringify(eqConfig));
    } catch {
      // ignore
    }
    applyEqConfigToGraph(eqConfig);
  }, [eqConfig, applyEqConfigToGraph]);

  // Apply calibrated per-track normalization trim immediately when switching songs
  useEffect(() => {
    if (!currentTrack) {
      currentNormLinearRef.current = 1;
      setNormGainDb(0);
      return;
    }
    const calibrated = trackNormMapRef.current[currentTrack.id] ?? 1;
    currentNormLinearRef.current = calibrated;
    setNormGainDb(volumeNormEnabled ? linearToDb(calibrated) : 0);
    applyNormToGraph(volumeNormEnabled, calibrated, 0.06);
  }, [currentTrack?.id, volumeNormEnabled, applyNormToGraph]);

  // Real-time RMS loudness leveling loop (volume-slider compensated, silence-gated, deadzone-smoothed)
  useEffect(() => {
    if (!isPlaying || !volumeNormEnabled || !currentTrack || isCrossfading) return;
    const analyser = eqAnalyserRef.current;
    if (!analyser) return;

    const floatBuf = new Float32Array(analyser.fftSize);
    const trackId = currentTrack.id;

    const timer = window.setInterval(() => {
      if (isEmbedTrackRef.current && !bgHandoffActiveRef.current) return;
      const masterVol = masterVolumeRef.current.isMuted ? 0 : masterVolumeRef.current.volume;
      if (masterVol < 0.05) return;

      analyser.getFloatTimeDomainData(floatBuf);
      let sumSq = 0;
      for (let i = 0; i < floatBuf.length; i += 1) {
        const s = floatBuf[i];
        sumSq += s * s;
      }
      const postRms = Math.sqrt(sumSq / floatBuf.length);
      // Compensate for HTMLMediaElement.volume so user's slider never causes false gain boosts
      const sourceNormRms = postRms / masterVol;
      const measuredDbfs = 20 * Math.log10(Math.max(sourceNormRms, 1e-5));

      // Skip silence / quiet fade-ins to prevent noise pumping
      if (measuredDbfs < -46 || measuredDbfs > -0.5) return;

      const errorDb = TARGET_RMS_DBFS - measuredDbfs;
      if (Math.abs(errorDb) < 1.2) return;

      // Trim loud songs faster than boosting quiet songs to avoid any volume jumps
      const rate = errorDb < 0 ? 0.24 : 0.14;
      const stepDb = Math.max(-2.4, Math.min(1.8, errorDb)) * rate;
      const nextLinear = clampNormGain(currentNormLinearRef.current * Math.pow(10, stepDb / 20));
      currentNormLinearRef.current = nextLinear;
      applyNormToGraph(true, nextLinear, 0.45);

      const nextDb = linearToDb(nextLinear);
      setNormGainDb((prev) => (Math.abs(prev - nextDb) >= 0.2 ? nextDb : prev));

      trackNormMapRef.current[trackId] = nextLinear;
      normPersistTickRef.current += 1;
      if (normPersistTickRef.current % 6 === 0) {
        persistTrackNormGains(trackNormMapRef.current);
      }
    }, 220);

    return () => {
      window.clearInterval(timer);
      persistTrackNormGains(trackNormMapRef.current);
    };
  }, [isPlaying, volumeNormEnabled, currentTrack?.id, isCrossfading, applyNormToGraph]);

  const handleToggleVolumeNorm = useCallback(() => {
    ensureEqGraph();
    setVolumeNormEnabled((prev) => {
      const next = !prev;
      saveNormEnabled(next);
      volumeNormEnabledRef.current = next;
      const trim = currentNormLinearRef.current;
      setNormGainDb(next ? linearToDb(trim) : 0);
      applyNormToGraph(next, trim, 0.05);
      showToast(
        next
          ? 'Auto Volume Normalization On (Consistent Level)'
          : 'Auto Volume Normalization Off'
      );
      return next;
    });
  }, [applyNormToGraph, ensureEqGraph, showToast]);

  const openEqualizer = useCallback(() => {
    ensureEqGraph();
    setEqOpen(true);
  }, [ensureEqGraph]);

  const handleToggleEqEnabled = useCallback(() => {
    ensureEqGraph();
    setEqConfig((prev) => {
      const next = { ...prev, enabled: !prev.enabled };
      showToast(next.enabled ? `Equalizer On (${getEqPresetLabel(next.preset)})` : 'Equalizer Bypassed');
      return next;
    });
  }, [ensureEqGraph, showToast]);

  const handleSelectEqPreset = useCallback(
    (presetId: Exclude<EqualizerPresetId, 'custom'>) => {
      ensureEqGraph();
      const found = EQ_PRESETS.find((p) => p.id === presetId);
      if (!found) return;
      setEqConfig({
        enabled: true,
        preset: found.id,
        gains: [...found.gains] as EqGains,
        preamp: found.preamp,
      });
      showToast(`EQ Preset: ${found.label}`);
    },
    [ensureEqGraph, showToast]
  );

  const handleEqBandChange = useCallback(
    (bandIndex: number, gainDb: number) => {
      ensureEqGraph();
      const clamped = clampEqDb(gainDb, -12, 12);
      setEqConfig((prev) => {
        const nextGains = [...prev.gains] as EqGains;
        nextGains[bandIndex] = clamped;
        return {
          ...prev,
          enabled: true,
          preset: 'custom',
          gains: nextGains,
        };
      });
    },
    [ensureEqGraph]
  );

  const handleEqPreampChange = useCallback(
    (preampDb: number) => {
      ensureEqGraph();
      setEqConfig((prev) => ({
        ...prev,
        enabled: true,
        preamp: clampEqDb(preampDb, -6, 6),
      }));
    },
    [ensureEqGraph]
  );

  const handleEqReset = useCallback(() => {
    ensureEqGraph();
    setEqConfig({
      enabled: true,
      preset: 'flat',
      gains: [...FLAT_EQ_GAINS],
      preamp: 0,
    });
    showToast('Equalizer reset to Flat (0 dB)');
  }, [ensureEqGraph, showToast]);

  const loadYouTubeFeed = useCallback(
    async (categoryId: string, queryText: string, autoPlayFirst = false) => {
      const clean = queryText.trim() || 'trending hindi official video songs 2025';
      const reqId = ++ytSearchSeqRef.current;
      setYtCategory(categoryId);
      setYtQuery(clean);
      setYtLoading(true);
      setYtError('');
      try {
        const tracks = await fetchYouTubeFeedData(clean, 18);
        if (reqId !== ytSearchSeqRef.current) return;
        setYtVideos(tracks);
        if (tracks.length === 0) {
          setYtError('No matching YouTube videos found. Try another search or paste a YouTube link.');
          return;
        }
        if (autoPlayFirst) {
          setVideoAudioOnlyMode(false);
          videoAudioOnlyRef.current = false;
          playTrackRef.current(tracks[0], tracks);
          showToast(`Playing ad-free YouTube playlist (${tracks.length} videos)`);
        }
      } catch {
        if (reqId !== ytSearchSeqRef.current) return;
        setYtError('Could not load YouTube video feed right now.');
      } finally {
        if (reqId === ytSearchSeqRef.current) {
          setYtLoading(false);
        }
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (view === 'youtube' && ytVideos.length === 0 && !ytLoading) {
      void loadYouTubeFeed(ytCategory, ytQuery);
    }
  }, [view, ytVideos.length, ytLoading, ytCategory, ytQuery, loadYouTubeFeed]);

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

  // Pre-warm YouTube IFrame API on idle so opening any YouTube video starts immediately
  useEffect(() => {
    const timer = setTimeout(() => {
      void ensureYouTubeIframeApi();
    }, 400);
    return () => clearTimeout(timer);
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

  const getDeckElement = useCallback((idx: 0 | 1): HTMLAudioElement | null => {
    return idx === 0 ? deck0Ref.current : deck1Ref.current;
  }, []);

  const getDeckHlsSlot = useCallback((idx: 0 | 1): { current: Hls | null } => {
    return idx === 0 ? deckHls0Ref : deckHls1Ref;
  }, []);

  const getActiveAudioElement = useCallback((): HTMLAudioElement | null => {
    return getDeckElement(activeDeckRef.current);
  }, [getDeckElement]);

  const getActiveAudioHlsSlot = useCallback((): { current: Hls | null } => {
    return getDeckHlsSlot(activeDeckRef.current);
  }, [getDeckHlsSlot]);

  const getIdleAudioElement = useCallback((): HTMLAudioElement | null => {
    const idleIdx: 0 | 1 = activeDeckRef.current === 0 ? 1 : 0;
    return getDeckElement(idleIdx);
  }, [getDeckElement]);

  const getActiveMediaElement = useCallback((): HTMLMediaElement | null => {
    if (
      currentTrack?.kind === 'video' &&
      !videoAudioOnlyRef.current &&
      !bgHandoffActiveRef.current &&
      videoRef.current
    ) {
      return videoRef.current;
    }
    return getActiveAudioElement();
  }, [currentTrack?.kind, getActiveAudioElement]);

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

      const isAlreadyPreloaded =
        el.dataset.preloadedUrl === url && el.readyState >= 2 && el.src;
      delete el.dataset.preloadedUrl;
      if (isAlreadyPreloaded) {
        try {
          el.currentTime = 0;
        } catch {
          // ignore
        }
      } else {
        el.src = url;
      }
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
    const audio = getActiveAudioElement();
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
  }, [getActiveAudioElement, isMuted, volume]);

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

  // Equal-power volume curve across both concurrent audio decks
  const applyCrossfadeGains = useCallback(
    (progress: number) => {
      const session = crossfadeSessionRef.current;
      if (!session) return;
      const masterVol = masterVolumeRef.current.isMuted ? 0 : masterVolumeRef.current.volume;
      const p = Math.min(1, Math.max(0, progress));
      const outGain = Math.cos(p * Math.PI * 0.5);
      const inGain = Math.sin(p * Math.PI * 0.5);

      const outEl = getDeckElement(session.outDeck);
      const inEl = getDeckElement(session.inDeck);
      if (outEl && !outEl.muted) {
        outEl.volume = Math.max(0, Math.min(1, masterVol * outGain));
      }
      if (inEl && !inEl.muted) {
        inEl.volume = Math.max(0, Math.min(1, masterVol * inGain));
      }
    },
    [getDeckElement]
  );

  // Cleanly conclude or cancel an active crossfade transition
  const finishCrossfade = useCallback(
    (stopOutgoing = true) => {
      const session = crossfadeSessionRef.current;
      if (!session) return;
      if (session.timerId !== null) {
        window.clearInterval(session.timerId);
        session.timerId = null;
      }
      if (session.fallbackStartTimer !== null) {
        window.clearTimeout(session.fallbackStartTimer);
        session.fallbackStartTimer = null;
      }

      const masterVol = masterVolumeRef.current.isMuted ? 0 : masterVolumeRef.current.volume;
      if (stopOutgoing) {
        const outHls = getDeckHlsSlot(session.outDeck);
        if (outHls.current) {
          outHls.current.destroy();
          outHls.current = null;
        }
        const outEl = getDeckElement(session.outDeck);
        if (outEl) {
          if (!outEl.paused) outEl.pause();
          outEl.volume = masterVol;
          try {
            outEl.currentTime = 0;
          } catch {
            // ignore seek reset before unload
          }
        }
      }

      const inEl = getDeckElement(session.inDeck);
      if (inEl && !inEl.muted) {
        inEl.volume = masterVol;
      }

      crossfadeSessionRef.current = null;
      setIsCrossfading(false);
    },
    [getDeckElement, getDeckHlsSlot]
  );

  // Start or resume the 40ms volume-ramp loop once incoming deck starts playing audio
  const beginCrossfadeRamp = useCallback(() => {
    const session = crossfadeSessionRef.current;
    if (!session || session.timerId !== null) return;
    if (session.fallbackStartTimer !== null) {
      window.clearTimeout(session.fallbackStartTimer);
      session.fallbackStartTimer = null;
    }

    session.startedAt = Date.now();
    session.paused = false;

    const tick = () => {
      const active = crossfadeSessionRef.current;
      if (!active) return;
      if (active.paused || active.startedAt === null) return;

      const outEl = getDeckElement(active.outDeck);
      const elapsed = active.elapsedBeforePauseMs + (Date.now() - active.startedAt);
      const p = Math.min(1, Math.max(0, elapsed / active.durationMs));
      active.progress = p;
      applyCrossfadeGains(p);

      if (p >= 1 || !outEl || outEl.paused || outEl.ended) {
        finishCrossfade(true);
      }
    };

    tick();
    session.timerId = window.setInterval(tick, 40);
  }, [applyCrossfadeGains, finishCrossfade, getDeckElement]);

  // Begin concurrent dual-deck crossfade to an audio-playable next track
  const startCrossfadeToTrack = useCallback(
    (
      targetTrack: Track,
      streamUrl: string,
      resolvedAudioTrack: Track | null,
      updatedQueue: Track[],
      overlapSec: number
    ) => {
      if (crossfadeSessionRef.current) {
        finishCrossfade(true);
      }

      const prevTrack = currentTrackRef.current;
      if (prevTrack && prevTrack.id !== targetTrack.id) {
        crossfadeTriggeredForTrackIdRef.current = prevTrack.id;
        setHistory((prev) => [prevTrack, ...prev.slice(0, 29)]);
      }
      setQueue(updatedQueue);

      const outDeck = activeDeckRef.current;
      const inDeck: 0 | 1 = outDeck === 0 ? 1 : 0;
      const outEl = getDeckElement(outDeck);
      const inEl = getDeckElement(inDeck);
      const inHlsSlot = getDeckHlsSlot(inDeck);

      if (!inEl || !outEl || outEl.paused) {
        return false;
      }

      const remainingOutSec =
        Number.isFinite(outEl.duration) && outEl.duration > 0
          ? Math.max(1.2, outEl.duration - outEl.currentTime)
          : overlapSec;
      const effectiveOverlapSec = Math.min(overlapSec, remainingOutSec);

      activeDeckRef.current = inDeck;
      currentTrackIdRef.current = targetTrack.id;
      isEmbedTrackRef.current = false;
      bgShadowSyncRef.current = false;
      setHandoffActive(targetTrack.kind === 'video');
      matchedBgAudioUrlRef.current = resolvedAudioTrack ? streamUrl : '';
      matchedBgAudioRef.current = resolvedAudioTrack
        ? { trackId: targetTrack.id, audioTrack: resolvedAudioTrack }
        : null;

      setCurrentTrack(targetTrack);
      setCurrentTime(0);
      setDuration(targetTrack.duration || 0);
      setIsPlaying(true);
      setIsBuffering(true);

      bgUnlockingRef.current = false;
      inEl.loop = false;
      inEl.muted = false;
      inEl.volume = 0;

      const durationMs = Math.max(1200, Math.round(effectiveOverlapSec * 1000));
      const fallbackStartTimer = window.setTimeout(() => {
        beginCrossfadeRamp();
      }, 1200);

      crossfadeSessionRef.current = {
        timerId: null,
        fallbackStartTimer,
        outDeck,
        inDeck,
        startedAt: null,
        durationMs,
        elapsedBeforePauseMs: 0,
        paused: false,
        progress: 0,
      };
      setIsCrossfading(true);

      attachMediaStream(inEl, streamUrl, inHlsSlot, true, () => {
        if (crossfadeSessionRef.current?.inDeck === inDeck) {
          finishCrossfade(true);
        }
        setIsPlaying(false);
        setIsBuffering(false);
        handleNextRef.current();
      });

      return true;
    },
    [attachMediaStream, beginCrossfadeRamp, finishCrossfade, getDeckElement, getDeckHlsSlot, setHandoffActive]
  );

  // Resolve a native <audio> URL synchronously for any queued track (including cached video audio)
  const resolveSyncAudioStreamForTrack = useCallback(
    (
      track: Track
    ): { streamUrl: string; resolvedAudioTrack: Track | null } | null => {
      if (track.kind === 'video') {
        const allowAudioForVideo =
          videoAudioOnlyRef.current || bgHandoffActiveRef.current || document.hidden;
        if (!allowAudioForVideo) return null;

        const cachedMatch = bgAudioCacheRef.current.get(track.id) ?? null;
        const cachedUrl = cachedMatch ? selectStreamUrl(cachedMatch, quality) : '';
        if (
          cachedMatch &&
          cachedUrl &&
          !cachedUrl.startsWith('yt://') &&
          !cachedUrl.startsWith('dm-embed://')
        ) {
          return { streamUrl: cachedUrl, resolvedAudioTrack: cachedMatch };
        }
        if (track.id.startsWith('dm-') && getCachedBackendStatus()) {
          const dmUrl = `/api/music/hls-audio?id=${encodeURIComponent(
            track.id.replace(/^dm-/, '')
          )}&start=0`;
          return {
            streamUrl: dmUrl,
            resolvedAudioTrack: {
              ...track,
              id: `dm-audio-${track.id.replace(/^dm-/, '')}`,
              kind: 'audio',
              streams: [{ quality: '160kbps M4A', url: dmUrl }],
            },
          };
        }
        const directVideoUrl = selectStreamUrl(track, quality);
        if (
          directVideoUrl &&
          !directVideoUrl.startsWith('yt://') &&
          !directVideoUrl.startsWith('dm-embed://')
        ) {
          return { streamUrl: directVideoUrl, resolvedAudioTrack: null };
        }
        return null;
      }

      const cachedAudioMatch = bgAudioCacheRef.current.get(track.id);
      if (cachedAudioMatch) {
        const cachedAudioUrl = selectStreamUrl(cachedAudioMatch, quality);
        if (
          cachedAudioUrl &&
          !cachedAudioUrl.startsWith('yt://') &&
          !cachedAudioUrl.startsWith('dm-embed://')
        ) {
          return { streamUrl: cachedAudioUrl, resolvedAudioTrack: cachedAudioMatch };
        }
      }

      const url = selectStreamUrl(track, quality);
      if (!url || url.startsWith('yt://') || url.startsWith('dm-embed://')) {
        return null;
      }
      return { streamUrl: url, resolvedAudioTrack: null };
    },
    [quality]
  );

  // Helper to pre-arm (muted) OR actively promote (unmuted) native <audio> without resetting play gesture
  const attachShadowOrHandoffAudio = useCallback(
    (bgUrl: string, seekSec: number, unmute: boolean, shouldPlay: boolean) => {
      const audio = getActiveAudioElement();
      const audioHlsSlot = getActiveAudioHlsSlot();
      if (!audio || !bgUrl || bgUrl.startsWith('yt://') || bgUrl.startsWith('dm-embed://')) {
        return false;
      }
      bgUnlockingRef.current = false;
      audio.loop = false;
      audio.muted = !unmute;
      audio.volume = isMuted ? 0 : volume;

      if (matchedBgAudioUrlRef.current === bgUrl && (audio.src || audioHlsSlot.current)) {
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
      attachMediaStream(audio, bgUrl, audioHlsSlot, shouldPlay);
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
    [attachMediaStream, getActiveAudioElement, getActiveAudioHlsSlot, isMuted, volume]
  );

  // Core Play Track handler (Ad-Free Audio + Video Playlist + Dual-Deck Crossfade + Screen-Off Shadow Sync)
  const playTrack = useCallback(
    (track: Track, contextList?: Track[]) => {
      ensureEqGraph();
      const url = selectStreamUrl(track, quality);
      if (!url) {
        showToast('No playable stream found for this item.');
        return;
      }

      const isEmbedStream = url.startsWith('yt://') || url.startsWith('dm-embed://');
      const isVideoItem = track.kind === 'video';

      // If clicking the exact same track, toggle play/pause
      if (currentTrack?.id === track.id) {
        const curAudio = getActiveAudioElement();
        if (bgHandoffActiveRef.current && curAudio) {
          if (curAudio.paused) curAudio.play().catch(() => {});
          else curAudio.pause();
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
            : curAudio;
        if (el) {
          if (el.paused) el.play().catch(() => {});
          else el.pause();
          return;
        }
      }

      // Compute upcoming queue whenever a contextList is provided (clear stale queue even on 1-item or last-item)
      let upcomingFromContext: Track[] | null = null;
      if (contextList !== undefined) {
        const idx = contextList.findIndex((t) => t.id === track.id);
        upcomingFromContext =
          idx !== -1
            ? contextList.slice(idx + 1)
            : contextList.filter((t) => t.id !== track.id);
      }

      // Smooth dual-deck crossfade when switching between active native audio streams
      const activeAudioEl = getActiveAudioElement();
      const canManualCrossfade =
        crossfadeSecRef.current > 0 &&
        !crossfadeSessionRef.current &&
        !isVideoItem &&
        !isEmbedStream &&
        activeAudioEl &&
        !activeAudioEl.paused &&
        !bgShadowSyncRef.current &&
        !bgUnlockingRef.current &&
        !(isEmbedTrackRef.current && !bgHandoffActiveRef.current) &&
        !(currentTrack?.kind === 'video' && !bgHandoffActiveRef.current);

      if (canManualCrossfade) {
        const updatedQ = upcomingFromContext ?? queueRef.current;
        const quickFadeSec = Math.min(crossfadeSecRef.current, 3);
        if (startCrossfadeToTrack(track, url, null, updatedQ, quickFadeSec)) {
          return;
        }
      }

      // Cancel any ongoing crossfade before hard-starting a track
      finishCrossfade(true);
      crossfadeTriggeredForTrackIdRef.current = null;

      if (currentTrack && currentTrack.id !== track.id) {
        setHistory((prev) => [currentTrack, ...prev.slice(0, 29)]);
      }

      if (upcomingFromContext !== null) {
        setQueue(upcomingFromContext);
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
        const hlsSlot = getActiveAudioHlsSlot();
        if (hlsSlot.current) {
          hlsSlot.current.destroy();
          hlsSlot.current = null;
        }
        const curAudio = getActiveAudioElement();
        if (curAudio && !curAudio.paused) {
          curAudio.pause();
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

      if (!url.startsWith('yt://')) {
        ytControlRef.current?.pause();
      }
      if (!url.startsWith('dm-embed://')) {
        dmControlRef.current?.pause();
      }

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
            setHandoffActive(true);
            attachShadowOrHandoffAudio(cachedBgUrl, 0, true, true);
          } else {
            setHandoffActive(false);
            const audio = getActiveAudioElement();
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
          setHandoffActive(false);
          bgShadowSyncRef.current = true;

          if (hasValidCachedBg) {
            attachShadowOrHandoffAudio(cachedBgUrl, 0, false, true);
          } else {
            const audio = getActiveAudioElement();
            if (audio && silentLoopUrlRef.current) {
              bgUnlockingRef.current = false;
              audio.loop = true;
              audio.muted = true;
              audio.volume = isMuted ? 0 : volume;
              audio.src = silentLoopUrlRef.current;
              audio.play().catch(() => {});
            }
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
              setHandoffActive(true);
              attachShadowOrHandoffAudio(bgUrl, cur, true, isPlayingRef.current);
            } else if (bgShadowSyncRef.current && matchedBgAudioUrlRef.current !== bgUrl) {
              // Upgrade muted shadow <audio> to the real matched audio track right now while screen is ON
              attachShadowOrHandoffAudio(bgUrl, cur, false, isPlayingRef.current);
            }
          })
          .catch(() => {});

        if (wantAudioBackgroundNow) {
          if (!isEmbedStream && !hasValidCachedBg && getActiveAudioElement()) {
            // Native video in background with no separate audio match: stream direct URL via <audio>
            bgShadowSyncRef.current = false;
            setHandoffActive(true);
            attachShadowOrHandoffAudio(url, 0, true, true);
          } else if (isEmbedStream && !hasValidCachedBg) {
            stopAudioElement();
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

      // Guard: never pass yt:// or dm-embed:// to HTML5 <audio>
      if (isEmbedStream) {
        setHandoffActive(false);
        bgShadowSyncRef.current = false;
        matchedBgAudioUrlRef.current = '';
        stopAudioElement();
        stopVideoElement();
        return;
      }

      // Standard Audio Track playback
      setHandoffActive(false);
      bgShadowSyncRef.current = false;
      matchedBgAudioUrlRef.current = '';
      stopVideoElement();

      // Instant zero-wait swap if the idle deck already pre-buffered this exact track!
      const idleIdx: 0 | 1 = activeDeckRef.current === 0 ? 1 : 0;
      const idleEl = getDeckElement(idleIdx);
      const isHlsUrl =
        url.includes('/api/music/hls-manifest') || /\.m3u8(\?|$)/i.test(url);
      if (
        !isHlsUrl &&
        idleEl &&
        idleEl.dataset.preloadedUrl === url &&
        idleEl.readyState >= 2 &&
        !crossfadeSessionRef.current
      ) {
        stopAudioElement();
        activeDeckRef.current = idleIdx;
        delete idleEl.dataset.preloadedUrl;
        bgUnlockingRef.current = false;
        idleEl.loop = false;
        idleEl.muted = false;
        idleEl.volume = isMuted ? 0 : volume;
        try {
          idleEl.currentTime = 0;
        } catch {
          // ignore
        }
        setIsBuffering(false);
        idleEl.play().catch(() => {
          setIsPlaying(false);
        });
        return;
      }

      const audio = getActiveAudioElement();
      const hlsSlot = getActiveAudioHlsSlot();
      if (audio) {
        bgUnlockingRef.current = false;
        audio.loop = false;
        audio.muted = false;
        audio.volume = isMuted ? 0 : volume;
        attachMediaStream(audio, url, hlsSlot, true, () => {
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
      ensureEqGraph,
      finishCrossfade,
      getActiveAudioElement,
      getActiveAudioHlsSlot,
      getDeckElement,
      isMuted,
      isPlaying,
      primeAudioForBackground,
      quality,
      resolveBgAudioForTrack,
      setHandoffActive,
      showToast,
      startCrossfadeToTrack,
      volume,
    ]
  );

  // If quality changes mid-playback for an audio track, swap stream cleanly keeping timestamp
  useEffect(() => {
    if (!currentTrack) return;
    if (crossfadeSessionRef.current) return;
    const audio = getActiveAudioElement();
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
  }, [quality, currentTrack, getActiveAudioElement]);

  // Sync volume & mute to both crossfade audio decks, video, and cross-platform bridges
  useEffect(() => {
    const effectiveVol = isMuted ? 0 : volume;
    if (crossfadeSessionRef.current) {
      applyCrossfadeGains(crossfadeSessionRef.current.progress);
    } else {
      const activeAudio = getActiveAudioElement();
      if (activeAudio) activeAudio.volume = effectiveVol;
    }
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
  }, [volume, isMuted, applyCrossfadeGains, getActiveAudioElement]);

  const togglePlay = useCallback(() => {
    if (!currentTrack) return;
    ensureEqGraph();
    const activeAudio = getActiveAudioElement();
    const session = crossfadeSessionRef.current;

    if (session && activeAudio) {
      const outEl = getDeckElement(session.outDeck);
      const inEl = getDeckElement(session.inDeck);
      if (activeAudio.paused) {
        session.paused = false;
        session.startedAt = Date.now();
        if (outEl && session.progress < 1) outEl.play().catch(() => {});
        inEl?.play().catch(() => {});
      } else {
        if (!session.paused && session.startedAt !== null) {
          session.elapsedBeforePauseMs += Date.now() - session.startedAt;
          session.paused = true;
          session.startedAt = null;
        }
        if (outEl && !outEl.paused) outEl.pause();
        if (inEl && !inEl.paused) inEl.pause();
      }
      return;
    }

    if (bgHandoffActiveRef.current && activeAudio) {
      if (activeAudio.paused) activeAudio.play().catch(() => {});
      else activeAudio.pause();
      return;
    }
    if (bgShadowSyncRef.current && activeAudio) {
      if (isPlaying) activeAudio.pause();
      else activeAudio.play().catch(() => {});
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
        : activeAudio;
    if (!el) return;
    if (el.paused) {
      el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [currentTrack, ensureEqGraph, getActiveAudioElement, getDeckElement, isPlaying, quality]);

  const handleSeek = useCallback(
    (time: number) => {
      if (crossfadeSessionRef.current) {
        finishCrossfade(true);
      }
      const activeAudio = getActiveAudioElement();
      if (bgHandoffActiveRef.current && activeAudio) {
        activeAudio.currentTime = time;
        setCurrentTime(time);
        return;
      }
      if (bgShadowSyncRef.current && matchedBgAudioUrlRef.current && activeAudio) {
        activeAudio.currentTime = time;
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
          : activeAudio;
      if (!el) return;
      el.currentTime = time;
      setCurrentTime(time);
    },
    [currentTrack, finishCrossfade, getActiveAudioElement, quality]
  );

  const handleNext = useCallback(async () => {
    if (!currentTrack) return;

    if (crossfadeSessionRef.current) {
      finishCrossfade(true);
    }

    const activeAudio = getActiveAudioElement();

    if (repeat === 'one') {
      if (bgHandoffActiveRef.current && activeAudio) {
        activeAudio.currentTime = 0;
        activeAudio.play().catch(() => {});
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
        if (currentTrack.kind === 'video' || currentTrack.id.startsWith('yt-')) {
          const ytNext = await fetchYouTubeFeedData(
            `${currentTrack.artist} ${currentTrack.title} official video song`,
            12
          );
          const filteredYt = ytNext.filter((t) => t.id !== currentTrack.id);
          if (filteredYt.length > 0) {
            const [first, ...rest] = filteredYt;
            setQueue(rest);
            playTrack(first);
            return;
          }
        }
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
    finishCrossfade,
    getActiveAudioElement,
    getActiveMediaElement,
    playTrack,
    quality,
    queue,
    repeat,
    shuffle,
  ]);

  const handlePrev = useCallback(() => {
    if (crossfadeSessionRef.current) {
      finishCrossfade(true);
    }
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
  }, [currentTrack, finishCrossfade, handleSeek, history, playTrack]);

  useEffect(() => {
    playbackPosRef.current = { currentTime, duration };
  }, [currentTime, duration]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    for (const el of [deck0Ref.current, deck1Ref.current]) {
      if (el) {
        el.setAttribute('playsinline', 'true');
        el.setAttribute('webkit-playsinline', 'true');
      }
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
      const activeFade = crossfadeSessionRef.current;
      if (activeFade?.timerId !== null && activeFade?.timerId !== undefined) {
        window.clearInterval(activeFade.timerId);
      }
      if (activeFade?.fallbackStartTimer !== null && activeFade?.fallbackStartTimer !== undefined) {
        window.clearTimeout(activeFade.fallbackStartTimer);
      }
      URL.revokeObjectURL(url);
      silentLoopUrlRef.current = null;
    };
  }, []);

  // Buffering stall watchdog: never leave search result songs stuck spinning endlessly on slow/stalled streams
  useEffect(() => {
    if (!isPlaying || !isBuffering || !currentTrack || isCrossfading) return;
    const trackId = currentTrack.id;
    const startTime = playbackPosRef.current.currentTime;
    const isEmbed = isEmbedTrackRef.current && !bgHandoffActiveRef.current;
    const timeoutMs = isEmbed ? 9000 : 7500;

    const timer = window.setTimeout(() => {
      if (currentTrackIdRef.current !== trackId || !isPlayingRef.current) return;
      if (isEmbed) {
        setIsBuffering(false);
        return;
      }
      const audio = getActiveAudioElement();
      if (!audio) {
        setIsBuffering(false);
        return;
      }
      const advanced = Math.abs(audio.currentTime - startTime) > 0.35;
      if (advanced || audio.readyState >= 3) {
        setIsBuffering(false);
        return;
      }
      if (bgHandoffActiveRef.current) {
        setHandoffActive(false);
        setIsBuffering(false);
        return;
      }
      consecutiveFailuresRef.current += 1;
      setIsBuffering(false);
      if (consecutiveFailuresRef.current >= 3 || (queueRef.current.length === 0 && !autoplayRadio)) {
        consecutiveFailuresRef.current = 0;
        setIsPlaying(false);
        showToast('Audio stream timed out. Please pick another track or video version.');
        return;
      }
      showToast('Stream loading timed out -> playing next...');
      handleNextRef.current();
    }, timeoutMs);

    return () => window.clearTimeout(timer);
  }, [isPlaying, isBuffering, currentTrack?.id, isCrossfading, autoplayRadio, getActiveAudioElement, setHandoffActive, showToast]);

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
      const activeAudio = getActiveAudioElement();
      if (
        bgShadowSyncRef.current &&
        matchedBgAudioUrlRef.current &&
        activeAudio &&
        !activeAudio.paused &&
        Number.isFinite(activeAudio.duration) &&
        Math.abs(activeAudio.currentTime - vid.currentTime) > 2.2
      ) {
        activeAudio.currentTime = vid.currentTime;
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

  // Staggered background audio warming + idle-deck audio pre-buffering for instant Next/Auto-Next playback
  useEffect(() => {
    if (!currentTrack || isBuffering || isCrossfading) return;
    const timer = setTimeout(() => {
      if (crossfadeSessionRef.current) return;

      // 1. Pre-buffer the next direct native audio track on the idle deck
      const nextTrack = queue[0];
      if (nextTrack && nextTrack.kind === 'audio') {
        const nextUrl = selectStreamUrl(nextTrack, quality);
        const isHls =
          nextUrl.includes('/api/music/hls-manifest') || /\.m3u8(\?|$)/i.test(nextUrl);
        if (
          nextUrl &&
          !isHls &&
          !nextUrl.startsWith('yt://') &&
          !nextUrl.startsWith('dm-embed://')
        ) {
          const idleEl = getIdleAudioElement();
          if (idleEl && idleEl.paused && idleEl.dataset.preloadedUrl !== nextUrl) {
            idleEl.muted = true;
            idleEl.preload = 'auto';
            idleEl.dataset.preloadedUrl = nextUrl;
            idleEl.src = nextUrl;
            idleEl.load();
          }
        }
      }

      // 2. Warm the next queued video's background audio match (1 item to avoid bandwidth contention)
      const nextVideo = queue.find((t) => t.kind === 'video');
      if (nextVideo) {
        void resolveBgAudioForTrack(nextVideo);
      }
    }, 750);
    return () => clearTimeout(timer);
  }, [currentTrack, getIdleAudioElement, isBuffering, isCrossfading, quality, queue, resolveBgAudioForTrack]);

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
      setHandoffActive(true);
      return attachShadowOrHandoffAudio(bgUrl, seekTargetSec, true, true);
    },
    [attachShadowOrHandoffAudio, currentTrack, quality, setHandoffActive]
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
          const audio = getActiveAudioElement();
          if (audio && audio.paused && audio.src && !bgUnlockingRef.current) {
            audio.play().catch(() => {});
          }
        }
      } else if (bgHandoffActiveRef.current && currentTrack.kind === 'video' && !videoAudioOnlyRef.current) {
        // User returned to screen: keep <audio> warm in muted shadow mode and resume visual video at same timestamp
        finishCrossfade(true);
        const audio = getActiveAudioElement();
        const resumeAt = audio ? audio.currentTime : playbackPosRef.current.currentTime;
        const shouldPlay = isPlayingRef.current;
        setHandoffActive(false);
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
  }, [attachMediaStream, currentTrack, finishCrossfade, getActiveAudioElement, quality, setHandoffActive, switchVideoToAudioHandoff]);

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
      finishCrossfade(true);
      const activeAudio = getActiveAudioElement();
      const resumeAt = activeAudio?.currentTime || playbackPosRef.current.currentTime;
      const shouldPlay = isPlayingRef.current;
      setHandoffActive(false);
      bgShadowSyncRef.current = true;
      if (activeAudio) {
        activeAudio.muted = true;
        if (!shouldPlay && !activeAudio.paused) activeAudio.pause();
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
  }, [attachMediaStream, currentTrack, finishCrossfade, getActiveAudioElement, quality, setHandoffActive, showToast, switchVideoToAudioHandoff]);

  useEffect(() => {
    playTrackRef.current = playTrack;
    handleNextRef.current = handleNext;
    handlePrevRef.current = handlePrev;
  }, [playTrack, handleNext, handlePrev]);

  // Pre-fetch upcoming Audio/YouTube Radio suggestions BEFORE the current track ends so
  // background / screen-off / locked track transitions start smoothly without stalling.
  useEffect(() => {
    if (!currentTrack || queue.length > 0 || !autoplayRadio) {
      return;
    }
    let cancelled = false;

    const timer = setTimeout(() => {
      const fetchPromise =
        currentTrack.kind === 'video' || currentTrack.id.startsWith('yt-')
          ? fetchYouTubeFeedData(`${currentTrack.artist} ${currentTrack.title} video song`, 12).then(
              (list) => list.filter((t) => t.id !== currentTrack.id)
            )
          : fetchSuggestionsData(currentTrack.artist, currentTrack.id);

      fetchPromise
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
      const activeAudio = getActiveAudioElement();
      if (bgHandoffActiveRef.current && activeAudio) {
        activeAudio.play().catch(() => {});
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
      const activeAudio = getActiveAudioElement();
      if (bgHandoffActiveRef.current && activeAudio) {
        activeAudio.pause();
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
      const activeAudio = getActiveAudioElement();
      if (bgHandoffActiveRef.current && activeAudio) {
        activeAudio.pause();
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
      const activeAudio = getActiveAudioElement();
      if (bgHandoffActiveRef.current && activeAudio) {
        activeAudio.currentTime = details.seekTime;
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
      const activeAudio = getActiveAudioElement();
      if (bgHandoffActiveRef.current && activeAudio) {
        const next = Math.max(0, activeAudio.currentTime - offset);
        activeAudio.currentTime = next;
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
      const activeAudio = getActiveAudioElement();
      if (bgHandoffActiveRef.current && activeAudio) {
        const next = Math.min(
          activeAudio.duration || 0,
          activeAudio.currentTime + offset
        );
        activeAudio.currentTime = next;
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
  }, [currentTrack, getActiveAudioElement, getActiveMediaElement, quality]);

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

  // Keyboard shortcuts (completely disabled while Screen Lock is active)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (screenLockedRef.current) return;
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
    async (rawInput: string, stayInYouTube = false) => {
      const clean = rawInput.trim();
      if (!clean) return;
      primeAudioForBackground();
      setExternalLinkUrl(clean);
      const keepYouTubeView = stayInYouTube || view === 'youtube';
      if (!keepYouTubeView) {
        setView('search');
      }
      setLinkResolving(true);
      setLinkError('');
      setSearchError('');
      try {
        const resolved = await resolveExternalLinkData(clean);
        if (resolved.items.length === 0) {
          setLinkError(
            'Could not load tracks or videos from this link. Check the YouTube, Dailymotion, or audio URL.'
          );
          if (keepYouTubeView) {
            showToast('Could not load tracks or videos from this link.');
          }
          return;
        }
        setImportedLinkResult(resolved);
        setSubmittedQuery(resolved.title || clean);
        const hasVideoItems = resolved.items.some(
          (item) => item.kind === 'video' || item.id.startsWith('yt-')
        );
        if (keepYouTubeView || hasVideoItems) {
          setYtVideos(resolved.items);
          setYtCategory('custom');
          setYtQuery(resolved.title || clean);
          setYtError('');
          if (keepYouTubeView) {
            setView('youtube');
          }
        }
        if (hasVideoItems) {
          setVideoAudioOnlyMode(false);
          videoAudioOnlyRef.current = false;
        }
        // Auto-start first video/track and load the full link playlist into queue
        playTrack(resolved.items[0], resolved.items);
        if (resolved.items.length > 1) {
          showToast(`Playing "${resolved.title}" (${resolved.items.length} items queued)`);
        } else {
          showToast(`Playing: ${resolved.items[0].title}`);
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to resolve this playlist or video link.';
        setLinkError(msg);
        if (keepYouTubeView) {
          showToast(msg);
        }
      } finally {
        setLinkResolving(false);
      }
    },
    [playTrack, primeAudioForBackground, showToast, view]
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
    const clean = searchQuery.trim();
    if (!clean) return;
    if (looksLikeMediaUrl(clean)) {
      primeAudioForBackground();
      void resolveAndPlayLink(clean, view === 'youtube');
      return;
    }
    if (view === 'youtube') {
      primeAudioForBackground();
      void loadYouTubeFeed('custom', clean, true);
      return;
    }
    void runSearch(clean);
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

  // Play any cross-platform / YouTube song cleanly: uses cached/matched studio <audio> or instant YouTube audio bridge
  const playExternalAsAudio = useCallback(
    async (track: Track, contextList?: Track[]) => {
      // Synchronously hold user-activation gesture on <audio> BEFORE any work
      primeAudioForBackground();

      const cleanLabel =
        track.title
          .replace(/#\S+/g, ' ')
          .replace(/\|.*$/, ' ')
          .replace(/\(.*?\)|\[.*?\]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || track.title;

      const buildQueueContext = (resolved: Track): Track[] | undefined => {
        if (!contextList || contextList.length <= 1) return contextList;
        const idx = contextList.findIndex((t) => t.id === track.id);
        if (idx === -1) return [resolved, ...contextList];
        return [resolved, ...contextList.slice(idx + 1)];
      };

      const playViaEmbedBridge = () => {
        const rawUrl = track.streams[0]?.url || '';
        const isEmbed = rawUrl.startsWith('yt://') || rawUrl.startsWith('dm-embed://');
        if (isEmbed) {
          setVideoAudioOnlyMode(true);
          videoAudioOnlyRef.current = true;
          const bridgeTrack: Track = { ...track, kind: 'video' };
          playTrack(bridgeTrack, buildQueueContext(bridgeTrack));
        } else {
          playTrack({ ...track, kind: 'audio' }, buildQueueContext(track));
        }
      };

      const cachedAudio = bgAudioCacheRef.current.get(track.id);
      if (cachedAudio) {
        playTrack(cachedAudio, buildQueueContext(cachedAudio));
        return;
      }

      // On static GitHub Pages hosting without backend, start embed bridge immediately in user tap gesture
      if (!getCachedBackendStatus() && track.streams[0]?.url?.startsWith('yt://')) {
        playViaEmbedBridge();
        showToast(`Playing "${cleanLabel}"`);
        return;
      }

      showToast(`Loading "${cleanLabel}"...`);
      try {
        const directAudio = await Promise.race([
          resolveBgAudioForTrack(track),
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 2200)),
        ]);
        if (directAudio) {
          playTrack(directAudio, buildQueueContext(directAudio));
          return;
        }
        playViaEmbedBridge();
        showToast(`Playing "${cleanLabel}" in background audio`);
      } catch {
        playViaEmbedBridge();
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

  // Zero-error recovery if a YouTube embed video disables 3rd-party playback (101/150)
  const handleEmbedFallback = useCallback(
    async (failedTrack: Track) => {
      if (embedFallbackTriedRef.current.has(failedTrack.id)) {
        handleNextRef.current();
        return;
      }
      embedFallbackTriedRef.current.add(failedTrack.id);
      if (embedFallbackTriedRef.current.size > 40) {
        embedFallbackTriedRef.current.clear();
        embedFallbackTriedRef.current.add(failedTrack.id);
      }

      try {
        const matched = await fetchMatchVideoData(
          failedTrack.title,
          failedTrack.artist,
          failedTrack.album
        );
        if (currentTrackIdRef.current !== failedTrack.id) return;
        if (matched.video) {
          const cleanVideo: Track = {
            ...matched.video,
            title: failedTrack.title,
            artist: failedTrack.artist,
            artwork: failedTrack.artwork?.large ? failedTrack.artwork : matched.video.artwork,
          };
          showToast('Switched to ad-free mirror stream');
          playTrackRef.current(cleanVideo, [cleanVideo, ...queueRef.current]);
          return;
        }
      } catch {
        // try audio fallback next
      }

      try {
        const bgAudio = await resolveBgAudioForTrack(failedTrack);
        if (currentTrackIdRef.current !== failedTrack.id) return;
        if (bgAudio) {
          showToast('Playing ad-free studio audio version');
          playTrackRef.current(bgAudio, [bgAudio, ...queueRef.current]);
          return;
        }
      } catch {
        // advance to next video cleanly
      }

      if (currentTrackIdRef.current !== failedTrack.id) return;

      showToast('Skipping restricted video -> playing next');
      handleNextRef.current();
    },
    [resolveBgAudioForTrack, showToast]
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

  const cycleCrossfade = useCallback(() => {
    setCrossfadeSec((prev) => {
      const idx = CROSSFADE_OPTIONS.indexOf(prev);
      const next = CROSSFADE_OPTIONS[(idx + 1) % CROSSFADE_OPTIONS.length];
      showToast(
        next === 0
          ? 'Playlist Crossfade turned Off'
          : `Playlist Crossfade set to ${next}s overlap`
      );
      if (next === 0 && crossfadeSessionRef.current) {
        finishCrossfade(true);
      }
      return next;
    });
  }, [finishCrossfade, showToast]);

  const handleDeckTimeUpdate = (deckIdx: 0 | 1) => {
    if (deckIdx !== activeDeckRef.current) return;
    if (
      bgShadowSyncRef.current ||
      bgUnlockingRef.current ||
      (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
    ) {
      return;
    }
    const audio = getDeckElement(deckIdx);
    if (!audio) return;
    setCurrentTime(audio.currentTime);

    // Near-end automatic dual-deck playlist crossfade
    const fadeSec = crossfadeSecRef.current;
    if (
      fadeSec > 0 &&
      !crossfadeSessionRef.current &&
      repeatRef.current !== 'one' &&
      !audio.paused &&
      Number.isFinite(audio.duration) &&
      audio.duration > Math.max(12, fadeSec * 2 + 2) &&
      crossfadeTriggeredForTrackIdRef.current !== currentTrackIdRef.current &&
      !(currentTrackRef.current?.kind === 'video' && !bgHandoffActiveRef.current)
    ) {
      const remainingSec = audio.duration - audio.currentTime;
      if (remainingSec > 0.25 && remainingSec <= fadeSec) {
        const q = queueRef.current;
        if (q.length > 0) {
          const nextIndex = shuffleRef.current ? Math.floor(Math.random() * q.length) : 0;
          const nextTrack = q[nextIndex];
          const remainingQ = q.filter((_, idx) => idx !== nextIndex);
          if (repeatRef.current === 'all' && currentTrackRef.current) {
            remainingQ.push(currentTrackRef.current);
          }
          const resolved = resolveSyncAudioStreamForTrack(nextTrack);
          if (resolved) {
            crossfadeTriggeredForTrackIdRef.current = currentTrackIdRef.current;
            startCrossfadeToTrack(
              nextTrack,
              resolved.streamUrl,
              resolved.resolvedAudioTrack,
              remainingQ,
              fadeSec
            );
          }
        }
      }
    }
  };

  const handleDeckLoadedMetadata = (deckIdx: 0 | 1) => {
    if (deckIdx !== activeDeckRef.current) return;
    if (
      bgShadowSyncRef.current ||
      bgUnlockingRef.current ||
      (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
    ) {
      return;
    }
    const audio = getDeckElement(deckIdx);
    if (audio && Number.isFinite(audio.duration)) {
      setDuration(audio.duration);
    }
    setIsBuffering(false);
  };

  const handleDeckPlay = (deckIdx: 0 | 1) => {
    if (deckIdx !== activeDeckRef.current) return;
    if (
      bgShadowSyncRef.current ||
      bgUnlockingRef.current ||
      (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
    ) {
      return;
    }
    consecutiveFailuresRef.current = 0;
    setIsPlaying(true);
    setIsBuffering(false);
    if (crossfadeSessionRef.current?.inDeck === deckIdx) {
      beginCrossfadeRamp();
    }
  };

  const handleDeckPause = (deckIdx: 0 | 1) => {
    if (deckIdx !== activeDeckRef.current) {
      if (crossfadeSessionRef.current?.outDeck === deckIdx && crossfadeSessionRef.current.progress >= 0.92) {
        finishCrossfade(true);
      }
      return;
    }
    if (
      bgShadowSyncRef.current ||
      bgUnlockingRef.current ||
      (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
    ) {
      return;
    }
    setIsPlaying(false);
  };

  const handleDeckWaiting = (deckIdx: 0 | 1) => {
    if (deckIdx !== activeDeckRef.current) return;
    if (
      bgShadowSyncRef.current ||
      bgUnlockingRef.current ||
      (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
    ) {
      return;
    }
    setIsBuffering(true);
  };

  const handleDeckCanPlay = (deckIdx: 0 | 1) => {
    if (deckIdx !== activeDeckRef.current) return;
    if (bgShadowSyncRef.current || bgUnlockingRef.current) return;
    setIsBuffering(false);
    if (crossfadeSessionRef.current?.inDeck === deckIdx) {
      beginCrossfadeRamp();
    }
  };

  const handleDeckEnded = (deckIdx: 0 | 1) => {
    if (deckIdx !== activeDeckRef.current) {
      if (crossfadeSessionRef.current?.outDeck === deckIdx) {
        finishCrossfade(true);
      }
      return;
    }
    if (
      bgShadowSyncRef.current ||
      bgUnlockingRef.current ||
      (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
    ) {
      return;
    }
    handleNextRef.current();
  };

  const handleDeckError = (deckIdx: 0 | 1) => {
    if (deckIdx !== activeDeckRef.current) return;
    if (
      bgShadowSyncRef.current ||
      bgUnlockingRef.current ||
      (isEmbedTrackRef.current && !bgHandoffActiveRef.current)
    ) {
      return;
    }

    const audio = getDeckElement(deckIdx);
    const failedSrc = audio?.currentSrc || audio?.src || '';
    if (
      audio &&
      failedSrc &&
      /^https?:\/\//i.test(failedSrc) &&
      !failedSrc.includes('/api/music/stream-proxy') &&
      getCachedBackendStatus() &&
      !corsRetryAttemptedRef.current.has(failedSrc)
    ) {
      corsRetryAttemptedRef.current.add(failedSrc);
      if (corsRetryAttemptedRef.current.size > 40) {
        corsRetryAttemptedRef.current.clear();
        corsRetryAttemptedRef.current.add(failedSrc);
      }
      audio.src = `/api/music/stream-proxy?url=${encodeURIComponent(failedSrc)}`;
      audio.play().catch(() => {});
      return;
    }

    if (crossfadeSessionRef.current?.inDeck === deckIdx) {
      finishCrossfade(true);
    }
    if (bgHandoffActiveRef.current) {
      setHandoffActive(false);
      setIsBuffering(false);
      return;
    }
    consecutiveFailuresRef.current += 1;
    setIsBuffering(false);
    setIsPlaying(false);
    if (consecutiveFailuresRef.current >= 3 || (queueRef.current.length === 0 && !autoplayRadio)) {
      consecutiveFailuresRef.current = 0;
      showToast('Stream unavailable for this track. Try searching another version.');
      return;
    }
    showToast('Stream unavailable for this track. Trying next...');
    handleNextRef.current();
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

      {/* Dual persistent HTML5 Audio decks for smooth crossfade, EQ DSP & background playback */}
      {([0, 1] as const).map((deckIdx) => (
        <audio
          key={deckIdx}
          ref={deckIdx === 0 ? deck0Ref : deck1Ref}
          crossOrigin="anonymous"
          preload="auto"
          onTimeUpdate={() => handleDeckTimeUpdate(deckIdx)}
          onLoadedMetadata={() => handleDeckLoadedMetadata(deckIdx)}
          onPlay={() => handleDeckPlay(deckIdx)}
          onPause={() => handleDeckPause(deckIdx)}
          onWaiting={() => handleDeckWaiting(deckIdx)}
          onCanPlay={() => handleDeckCanPlay(deckIdx)}
          onEnded={() => handleDeckEnded(deckIdx)}
          onError={() => handleDeckError(deckIdx)}
        />
      ))}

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
              { id: 'youtube', label: 'YouTube Ad-Free', isYouTube: true },
              { id: 'search', label: 'Search All', icon: Search },
              { id: 'favorites', label: `Favorites (${favorites.length})`, icon: Heart },
              { id: 'queue', label: `Up Next (${queue.length})`, icon: ListMusic },
            ] as Array<
              | { id: AppView; label: string; icon: typeof Compass; isYouTube?: false }
              | { id: AppView; label: string; isYouTube: true }
            >
          ).map((item) => {
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? item.isYouTube
                      ? 'bg-red-500/15 text-red-400 border border-red-500/25'
                      : 'bg-emerald-500/15 text-emerald-400'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]'
                }`}
              >
                {item.isYouTube ? (
                  <YouTubeBrandIcon size={18} />
                ) : (
                  <item.icon size={18} />
                )}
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

        <div className="mt-6 pt-5 border-t border-white/[0.06] space-y-2">
          <button
            type="button"
            onClick={openEqualizer}
            className={`w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs font-medium border transition-colors whitespace-nowrap ${
              isEqNonFlat(eqConfig)
                ? 'bg-emerald-500/15 hover:bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                : 'bg-white/[0.05] hover:bg-white/[0.09] text-zinc-200 border-white/[0.07]'
            }`}
          >
            <SlidersHorizontal size={15} />
            <span>
              {isEqNonFlat(eqConfig)
                ? `EQ · ${getEqPresetLabel(eqConfig.preset)}`
                : 'Audio Equalizer'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleToggleVolumeNorm}
            aria-pressed={volumeNormEnabled}
            className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-xs font-medium border transition-colors whitespace-nowrap ${
              volumeNormEnabled
                ? 'bg-emerald-500/15 hover:bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                : 'bg-white/[0.05] hover:bg-white/[0.09] text-zinc-300 border-white/[0.07]'
            }`}
            title="Keep all songs at a consistent volume level automatically"
          >
            <span className="inline-flex items-center gap-2">
              <Volume2 size={14} />
              <span>Auto Volume</span>
            </span>
            <span className="font-mono tabular-nums text-[11px]">
              {volumeNormEnabled ? `On · ${formatDbBadge(normGainDb)}` : 'Off'}
            </span>
          </button>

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

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setView('youtube')}
                className={`h-11 px-3 sm:px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-2 border transition-colors whitespace-nowrap ${
                  view === 'youtube'
                    ? 'bg-red-600 text-white border-red-500'
                    : 'bg-red-500/10 hover:bg-red-500/20 text-red-300 border-red-500/25'
                }`}
                title="Open YouTube Ad-Free Video App"
              >
                <YouTubeBrandIcon size={17} />
                <span className="hidden sm:inline">YouTube</span>
              </button>

              <button
                type="button"
                onClick={() => setScreenLocked(true)}
                className="h-11 px-3 sm:px-3.5 rounded-xl text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 border border-white/[0.08] inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                title="Lock screen controls (Unlock PIN: 1234)"
                aria-label="Lock Screen (PIN 1234)"
              >
                <Lock size={15} className="text-red-400" />
                <span className="hidden lg:inline">Lock</span>
              </button>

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
                              onClick={() => {
                                setVideoAudioOnlyMode(false);
                                videoAudioOnlyRef.current = false;
                                playTrack(searchResults.videos[0], searchResults.videos);
                              }}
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
                                onClick={() => {
                                  setVideoAudioOnlyMode(false);
                                  videoAudioOnlyRef.current = false;
                                  playTrack(vid, searchResults.videos);
                                }}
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
                                    onClick={() => {
                                      setVideoAudioOnlyMode(false);
                                      videoAudioOnlyRef.current = false;
                                      playTrack(vid, searchResults.videos);
                                    }}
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

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={cycleCrossfade}
                    className={`h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors ${
                      crossfadeSec > 0
                        ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                        : 'bg-[#14171C] text-zinc-400 border-white/[0.06]'
                    }`}
                    title="Smooth overlap between queued songs (Off / 3s / 5s / 8s)"
                  >
                    <ArrowLeftRight size={14} />
                    <span>Crossfade: {crossfadeSec === 0 ? 'Off' : `${crossfadeSec}s`}</span>
                  </button>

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

          {/* YOUTUBE AD-FREE APP VIEW */}
          {view === 'youtube' && (
            <YouTubeHub
              videos={ytVideos}
              loading={ytLoading}
              error={ytError}
              activeQuery={ytQuery}
              activeCategory={ytCategory}
              currentTrack={currentTrack}
              isPlaying={isPlaying}
              screenLocked={screenLocked}
              queueCount={queue.length}
              onSelectCategory={(catId, q) => {
                void loadYouTubeFeed(catId, q, false);
              }}
              onSearchOrLink={(inputText) => {
                primeAudioForBackground();
                if (looksLikeMediaUrl(inputText)) {
                  void resolveAndPlayLink(inputText, true);
                } else {
                  void loadYouTubeFeed('custom', inputText, true);
                }
              }}
              onPlayVideo={(vid, list) => {
                setVideoAudioOnlyMode(false);
                videoAudioOnlyRef.current = false;
                const idx = list.findIndex((t) => t.id === vid.id);
                const ordered = idx >= 0 ? [vid, ...list.slice(idx + 1)] : list;
                playTrack(vid, ordered);
              }}
              onPlayBgAudio={(vid, list) => {
                const idx = list.findIndex((t) => t.id === vid.id);
                const ordered = idx >= 0 ? [vid, ...list.slice(idx + 1)] : list;
                void playExternalAsAudio(vid, ordered);
              }}
              onAddToQueue={addToQueue}
              onQueueAll={(list) => {
                if (list.length === 0) return;
                setQueue((prev) => [...prev, ...list]);
                showToast(`Queued ${list.length} YouTube videos for Auto-Next`);
              }}
              onLockScreen={() => setScreenLocked(true)}
              onOpenNowPlaying={() => setNowPlayingOpen(true)}
              onTogglePlay={togglePlay}
              onPrev={handlePrev}
              onNext={handleNext}
            />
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
          crossfadeSec={crossfadeSec}
          isCrossfading={isCrossfading}
          isFavorite={currentTrack ? favoriteIds.has(currentTrack.id) : false}
          queueCount={queue.length}
          isVideoAudioOnly={videoAudioOnlyMode}
          eqActive={isEqNonFlat(eqConfig)}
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
          onCycleCrossfade={cycleCrossfade}
          onOpenEqualizer={openEqualizer}
          onOpenLyrics={() => currentTrack && setLyricsOverlayOpen(true)}
          onLockScreen={() => setScreenLocked(true)}
          onOpenQueue={() => setView('queue')}
          onOpenNowPlaying={() => setNowPlayingOpen(true)}
          onSwitchMedia={toggleVideoAudioOnlyMode}
        />

        {/* Mobile Bottom Tab Bar (48px height) */}
        <nav
          className="md:hidden grid grid-cols-5 h-12 bg-[#0E1014]/95 backdrop-blur-lg border-t border-white/[0.08]"
          aria-label="Mobile navigation"
        >
          {(
            [
              { id: 'discover', label: 'Home', icon: Compass },
              { id: 'youtube', label: 'YouTube', isYouTube: true },
              { id: 'search', label: 'Search', icon: Search },
              { id: 'favorites', label: 'Liked', icon: Heart },
              { id: 'queue', label: 'Queue', icon: ListMusic },
            ] as Array<
              | { id: AppView; label: string; icon: typeof Compass; isYouTube?: false }
              | { id: AppView; label: string; isYouTube: true }
            >
          ).map((item) => {
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors ${
                  active
                    ? item.isYouTube
                      ? 'text-red-400'
                      : 'text-emerald-400'
                    : 'text-zinc-400'
                }`}
              >
                {item.isYouTube ? (
                  <YouTubeBrandIcon size={18} />
                ) : (
                  <item.icon size={18} />
                )}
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
        crossfadeSec={crossfadeSec}
        isCrossfading={isCrossfading}
        volume={volume}
        isMuted={isMuted}
        isFavorite={currentTrack ? favoriteIds.has(currentTrack.id) : false}
        queue={queue}
        videoRef={videoRef}
        isVideoAudioOnly={videoAudioOnlyMode}
        bgHandoffActive={bgHandoffActive}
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
        onCycleCrossfade={cycleCrossfade}
        eqActive={isEqNonFlat(eqConfig)}
        eqPresetLabel={getEqPresetLabel(eqConfig.preset)}
        onOpenEqualizer={openEqualizer}
        onOpenLyricsOverlay={() => setLyricsOverlayOpen(true)}
        onLockScreen={() => setScreenLocked(true)}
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
          const activeAudio = getActiveAudioElement();
          if (
            bgShadowSyncRef.current &&
            matchedBgAudioUrlRef.current &&
            activeAudio &&
            !activeAudio.paused &&
            Number.isFinite(activeAudio.duration) &&
            Math.abs(activeAudio.currentTime - cur) > 2.2
          ) {
            activeAudio.currentTime = cur;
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
        onEmbedFallback={(failedTrack) => {
          void handleEmbedFallback(failedTrack);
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

      {/* Full-Screen Karaoke Synced Lyrics Overlay */}
      <LyricsOverlay
        open={lyricsOverlayOpen}
        track={currentTrack}
        currentTime={currentTime}
        duration={duration}
        isPlaying={isPlaying}
        isBuffering={isBuffering}
        onClose={() => setLyricsOverlayOpen(false)}
        onSeek={handleSeek}
        onTogglePlay={togglePlay}
        onPrev={handlePrev}
        onNext={handleNext}
      />

      {/* Strict PIN 1234 Screen Lock Shield */}
      <ScreenLockOverlay
        locked={screenLocked}
        track={currentTrack}
        currentTime={currentTime}
        duration={duration}
        isPlaying={isPlaying}
        queueCount={queue.length}
        onUnlock={() => {
          setScreenLocked(false);
          showToast('Screen unlocked');
        }}
      />

      {/* 10-Band Studio Audio Equalizer & Auto Volume Normalization Modal */}
      <Equalizer
        open={eqOpen}
        config={eqConfig}
        isPlaying={isPlaying}
        isEmbedAudio={
          Boolean(
            currentStreamUrl &&
              (currentStreamUrl.startsWith('yt://') ||
                currentStreamUrl.startsWith('dm-embed://'))
          ) && !bgHandoffActive
        }
        volumeNormEnabled={volumeNormEnabled}
        normGainDb={normGainDb}
        analyserNode={eqAnalyserNode}
        onClose={() => setEqOpen(false)}
        onToggleEnabled={handleToggleEqEnabled}
        onToggleVolumeNorm={handleToggleVolumeNorm}
        onSelectPreset={handleSelectEqPreset}
        onBandChange={handleEqBandChange}
        onPreampChange={handleEqPreampChange}
        onReset={handleEqReset}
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
