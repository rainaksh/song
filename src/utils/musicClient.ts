import type {
  AlbumSummary,
  ArtistSummary,
  CollectionDetail,
  DiscoverPayload,
  LyricLine,
  LyricsResponse,
  PlaylistSummary,
  ResolvedLinkResponse,
  SearchResponse,
  Track,
} from '../types/music';
import { decodeHtmlEntities } from './format';

const SAAVN_DIRECT_BASE = 'https://saavn.sumit.co/api';
const PIPED_CORS_HOSTS = [
  'https://api.piped.private.coffee',
  'https://pipedapi.ducks.party',
];
let saavnCooldownUntil = 0;
let pipedCooldownUntil = 0;

function isStaticHostingEnv(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return (
    window.location.protocol === 'file:' ||
    host.endsWith('.github.io') ||
    host.endsWith('.pages.dev') ||
    host.endsWith('.netlify.app')
  );
}

async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs = 4500
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface ClientCacheEntry<T> {
  expiresAt: number;
  value: T;
}

function getClientCache<T>(map: Map<string, ClientCacheEntry<T>>, key: string): T | undefined {
  const hit = map.get(key);
  if (!hit) return undefined;
  if (hit.expiresAt <= Date.now()) {
    map.delete(key);
    return undefined;
  }
  return hit.value;
}

function setClientCache<T>(
  map: Map<string, ClientCacheEntry<T>>,
  key: string,
  value: T,
  ttlMs: number,
  maxEntries = 120
) {
  if (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { expiresAt: Date.now() + ttlMs, value });
}

const discoverClientCache = new Map<string, ClientCacheEntry<DiscoverPayload>>();
const searchClientCache = new Map<string, ClientCacheEntry<SearchResponse>>();
const collectionClientCache = new Map<string, ClientCacheEntry<CollectionDetail>>();
const ytFeedClientCache = new Map<string, ClientCacheEntry<Track[]>>();
const matchAudioClientCache = new Map<string, ClientCacheEntry<Track | null>>();

let backendDetected: boolean | null = isStaticHostingEnv() ? false : null;
let backendProbePromise: Promise<boolean> | null = null;

export async function isBackendAvailable(): Promise<boolean> {
  if (isStaticHostingEnv()) {
    backendDetected = false;
    return false;
  }
  if (backendDetected !== null) return backendDetected;
  if (backendProbePromise) return backendProbePromise;

  backendProbePromise = (async () => {
    try {
      const res = await fetchWithTimeout('/api/health', undefined, 1200);
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.includes('application/json')) {
        backendDetected = false;
        return false;
      }
      const data = (await res.json()) as { ok?: boolean };
      backendDetected = Boolean(data?.ok);
      return backendDetected;
    } catch {
      backendDetected = false;
      return false;
    }
  })();

  return backendProbePromise;
}

export function getCachedBackendStatus(): boolean {
  return backendDetected === true;
}

interface RawSaavnImage {
  quality?: string;
  url?: string;
}

interface RawSaavnDownload {
  quality?: string;
  url?: string;
}

interface RawSaavnArtist {
  id?: string;
  name?: string;
  role?: string;
  image?: RawSaavnImage[];
}

interface RawSaavnSong {
  id?: string;
  name?: string;
  year?: string | number | null;
  releaseDate?: string | null;
  duration?: number | string | null;
  language?: string;
  label?: string;
  album?: { id?: string; name?: string };
  artists?: {
    primary?: RawSaavnArtist[];
    all?: RawSaavnArtist[];
  };
  image?: RawSaavnImage[];
  downloadUrl?: RawSaavnDownload[];
}

interface RawSaavnAlbum {
  id?: string;
  name?: string;
  title?: string;
  description?: string;
  year?: string | number | null;
  language?: string;
  songCount?: number | null;
  image?: RawSaavnImage[];
  artists?: {
    primary?: RawSaavnArtist[];
    all?: RawSaavnArtist[];
  };
  songs?: RawSaavnSong[];
}

interface RawSaavnPlaylist {
  id?: string;
  name?: string;
  title?: string;
  description?: string;
  subtitle?: string;
  songCount?: number | null;
  language?: string;
  image?: RawSaavnImage[];
  songs?: RawSaavnSong[];
}

interface RawItunesVideo {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  releaseDate?: string;
  trackTimeMillis?: number;
  primaryGenreName?: string;
  artworkUrl100?: string;
  previewUrl?: string;
}

function pickImages(images?: RawSaavnImage[]) {
  const list = images || [];
  const small = list.find((i) => i.quality === '50x50')?.url || list[0]?.url || '';
  const medium =
    list.find((i) => i.quality === '150x150')?.url ||
    list[list.length - 1]?.url ||
    small;
  const large =
    list.find((i) => i.quality === '500x500')?.url ||
    list[list.length - 1]?.url ||
    medium;
  return { small, medium, large };
}

function formatLaunchDate(
  isoOrDate: string | null | undefined,
  yearFallback: string
): string {
  if (isoOrDate) {
    const parsed = new Date(isoOrDate);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    }
  }
  return yearFallback || 'Unknown';
}

function normalizeSong(raw: RawSaavnSong): Track | null {
  if (!raw.id || !raw.downloadUrl || raw.downloadUrl.length === 0) return null;
  const primaryArtists = raw.artists?.primary?.length
    ? raw.artists.primary
    : raw.artists?.all || [];
  const artistNames = primaryArtists
    .map((a) => decodeHtmlEntities(a.name || ''))
    .filter(Boolean);

  const streams = (raw.downloadUrl || [])
    .filter((d) => Boolean(d.url && d.quality))
    .map((d) => ({ quality: d.quality as string, url: d.url as string }));
  if (streams.length === 0) return null;

  const yearStr = raw.year ? String(raw.year) : '';
  return {
    id: raw.id,
    kind: 'audio',
    title: decodeHtmlEntities(raw.name || 'Untitled Track'),
    artist:
      artistNames.length > 0 ? artistNames.slice(0, 3).join(', ') : 'Unknown Artist',
    primaryArtistId: primaryArtists[0]?.id,
    primaryArtistName: artistNames[0] || undefined,
    album: decodeHtmlEntities(raw.album?.name || 'Single'),
    albumId: raw.album?.id,
    year: yearStr,
    releaseDate: formatLaunchDate(raw.releaseDate, yearStr),
    duration: Number(raw.duration) || 0,
    language: raw.language
      ? raw.language.charAt(0).toUpperCase() + raw.language.slice(1)
      : '',
    label: raw.label ? decodeHtmlEntities(raw.label) : undefined,
    artwork: pickImages(raw.image),
    streams,
  };
}

function normalizeAlbum(raw: RawSaavnAlbum): AlbumSummary | null {
  if (!raw.id) return null;
  const primary = raw.artists?.primary?.length
    ? raw.artists.primary
    : raw.artists?.all || [];
  const artist =
    primary
      .map((a) => decodeHtmlEntities(a.name || ''))
      .filter(Boolean)
      .slice(0, 2)
      .join(', ') || 'Various Artists';

  return {
    id: raw.id,
    title: decodeHtmlEntities(raw.name || raw.title || 'Untitled Album'),
    artist,
    year: raw.year ? String(raw.year) : '',
    language: raw.language
      ? raw.language.charAt(0).toUpperCase() + raw.language.slice(1)
      : '',
    songCount: raw.songCount ?? undefined,
    artwork: pickImages(raw.image),
  };
}

function normalizePlaylist(raw: RawSaavnPlaylist): PlaylistSummary | null {
  if (!raw.id) return null;
  return {
    id: raw.id,
    title: decodeHtmlEntities(raw.name || raw.title || 'Curated Playlist'),
    subtitle: decodeHtmlEntities(raw.description || raw.subtitle || 'Non-stop mix'),
    songCount: raw.songCount ?? undefined,
    language: raw.language
      ? raw.language.charAt(0).toUpperCase() + raw.language.slice(1)
      : '',
    artwork: pickImages(raw.image),
  };
}

function normalizeArtist(raw: RawSaavnArtist): ArtistSummary | null {
  if (!raw.id || !raw.name) return null;
  return {
    id: raw.id,
    name: decodeHtmlEntities(raw.name),
    role: raw.role || 'Singer',
    artwork: pickImages(raw.image),
  };
}

function normalizeItunesVideo(raw: RawItunesVideo): Track | null {
  if (!raw.trackId || !raw.previewUrl) return null;
  const art100 = raw.artworkUrl100 || '';
  const art300 = art100 ? art100.replace('100x100bb', '300x300bb') : '';
  const art600 = art100 ? art100.replace('100x100bb', '600x600bb') : '';
  const yearStr = raw.releaseDate ? raw.releaseDate.slice(0, 4) : '';
  return {
    id: `mv-${raw.trackId}`,
    kind: 'video',
    title: raw.trackName || 'Untitled Music Video',
    artist: raw.artistName || 'Unknown Artist',
    album: raw.collectionName || 'Music Video Single',
    year: yearStr,
    releaseDate: formatLaunchDate(raw.releaseDate, yearStr),
    duration: raw.trackTimeMillis ? Math.round(raw.trackTimeMillis / 1000) : 30,
    language: raw.primaryGenreName || 'Music Video',
    artwork: { small: art100, medium: art300, large: art600 },
    streams: [{ quality: 'HD Video', url: raw.previewUrl }],
  };
}

function dedupeTracks(tracks: Track[], excludeIds = new Set<string>()): Track[] {
  const seen = new Set<string>(excludeIds);
  const out: Track[] = [];
  for (const t of tracks) {
    if (!seen.has(t.id)) {
      seen.add(t.id);
      out.push(t);
    }
  }
  return out;
}

async function directSaavn<T>(endpoint: string, timeoutMs = 2600): Promise<T | null> {
  if (Date.now() < saavnCooldownUntil) return null;
  try {
    const res = await fetchWithTimeout(`${SAAVN_DIRECT_BASE}${endpoint}`, undefined, timeoutMs);
    if (res.status === 429 || res.status >= 500) {
      saavnCooldownUntil = Date.now() + 90_000;
      return null;
    }
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: T };
    return json?.data || null;
  } catch {
    return null;
  }
}

interface RawPipedItem {
  url?: string;
  type?: string;
  title?: string;
  thumbnail?: string;
  uploaderName?: string;
  uploadedDate?: string;
  duration?: number;
}

function extractYtIdFromPipedUrl(rawUrl?: string): string {
  if (!rawUrl) return '';
  const match = rawUrl.match(/[?&]v=([a-zA-Z0-9_-]{6,15})/) || rawUrl.match(/\/(?:watch|shorts|embed)\/([a-zA-Z0-9_-]{6,15})/);
  return match?.[1] || '';
}

async function pipedFetchJson<T>(path: string, timeoutMs = 3200): Promise<T | null> {
  if (Date.now() < pipedCooldownUntil) return null;
  try {
    return await Promise.any(
      PIPED_CORS_HOSTS.map(async (host) => {
        const res = await fetchWithTimeout(`${host}${path}`, undefined, timeoutMs);
        if (!res.ok) throw new Error(`Piped ${res.status}`);
        const data = (await res.json()) as T;
        if (!data) throw new Error('Empty Piped JSON');
        return data;
      })
    );
  } catch {
    pipedCooldownUntil = Date.now() + 20_000;
    return null;
  }
}

function mapPipedItemToTrack(
  raw: RawPipedItem,
  kind: 'audio' | 'video',
  albumLabel: string
): Track | null {
  const vid = extractYtIdFromPipedUrl(raw.url);
  const title = decodeHtmlEntities(raw.title || '').trim();
  const dur = Math.round(Number(raw.duration) || 0);
  if (!vid || !title) return null;
  // Filter out 15s shorts or 2-hour full podcasts/jukeboxes for music search
  if (dur > 0 && (dur < 45 || dur > 960)) return null;
  const artist = decodeHtmlEntities(raw.uploaderName || 'Music').replace(/\s*-\s*Topic$/i, '').trim() || 'Music';
  return {
    id: `yt-${vid}`,
    kind,
    title,
    artist,
    album: albumLabel,
    year: '',
    releaseDate: raw.uploadedDate || (kind === 'video' ? 'Full Video' : 'Full Song'),
    duration: dur,
    language: kind === 'video' ? 'YouTube Video' : 'Full Audio',
    artwork: {
      small: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`,
      medium: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
      large: `https://i.ytimg.com/vi/${vid}/hq720.jpg`,
    },
    streams: [
      {
        quality: kind === 'video' ? 'YouTube HD' : 'YouTube Audio',
        url: `yt://${vid}`,
      },
    ],
  };
}

async function pipedSearchTracks(
  query: string,
  filter: 'music_songs' | 'videos',
  kind: 'audio' | 'video',
  limit = 16,
  timeoutMs = 3200
): Promise<Track[]> {
  const json = await pipedFetchJson<{ items?: RawPipedItem[] }>(
    `/search?q=${encodeURIComponent(query)}&filter=${filter}`,
    timeoutMs
  );
  if (!json?.items?.length) return [];
  const out: Track[] = [];
  const seen = new Set<string>();
  for (const item of json.items) {
    if (item.type && item.type !== 'stream') continue;
    const track = mapPipedItemToTrack(
      item,
      kind,
      kind === 'video' ? 'YouTube Video' : 'YouTube Music'
    );
    if (!track || seen.has(track.id)) continue;
    seen.add(track.id);
    out.push(track);
    if (out.length >= limit) break;
  }
  return out;
}

async function pipedPlaylistTracks(
  listId: string,
  timeoutMs = 3500
): Promise<{ name: string; items: Track[] } | null> {
  const json = await pipedFetchJson<{ name?: string; relatedStreams?: RawPipedItem[] }>(
    `/playlists/${encodeURIComponent(listId)}`,
    timeoutMs
  );
  if (!json?.relatedStreams?.length) return null;
  const items = json.relatedStreams
    .map((item) => mapPipedItemToTrack(item, 'video', decodeHtmlEntities(json.name || 'YouTube Playlist')))
    .filter((t): t is Track => t !== null)
    .slice(0, 40);
  if (items.length === 0) return null;
  return {
    name: decodeHtmlEntities(json.name || 'YouTube Playlist'),
    items,
  };
}

const PHONETIC_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\baasaman\b/gi, 'aasman'],
  [/\baasmaan\b/gi, 'aasman'],
  [/\btode\b/gi, 'tod'],
  [/\bhoyi\b/gi, 'hoi'],
  [/\bjeee+\b/gi, 'ji'],
  [/\bjee\b/gi, 'ji'],
  [/\bbhojpri\b/gi, 'bhojpuri'],
  [/\bbhojpury\b/gi, 'bhojpuri'],
  [/\bkhesri\b/gi, 'khesari'],
  [/\bpwan\b/gi, 'pawan'],
  [/\bsinhg\b/gi, 'singh'],
  [/\bydav\b/gi, 'yadav'],
  [/\barijt\b/gi, 'arijit'],
  [/\bkesriya\b/gi, 'kesariya'],
  [/\bashqi\b/gi, 'aashiqui'],
  [/\bvodeo\b/gi, 'video'],
  [/\bserch\b/gi, 'search'],
];

const DEVANAGARI_CONSONANTS: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'ng',
  च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'ny',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm',
  य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh',
  ष: 'sh', स: 's', ह: 'h', क़: 'q', ख़: 'kh',
  ग़: 'gh', ज़: 'z', ड़: 'r', ढ़: 'rh', फ़: 'f',
};
const DEVANAGARI_INDEP_VOWELS: Record<string, string> = {
  अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo',
  ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', अं: 'an', अः: 'ah',
};
const DEVANAGARI_MATRAS: Record<string, string> = {
  'ा': 'a', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo',
  'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au',
  'ं': 'n', 'ँ': 'n', 'ः': 'h', '्': '',
};

function devanagariToLatin(input: string): string {
  if (!/[\u0900-\u097F]/.test(input)) return input;
  let out = '';
  const chars = Array.from(input);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (DEVANAGARI_INDEP_VOWELS[ch] !== undefined) {
      out += DEVANAGARI_INDEP_VOWELS[ch];
    } else if (DEVANAGARI_CONSONANTS[ch] !== undefined) {
      out += DEVANAGARI_CONSONANTS[ch];
      const next = chars[i + 1];
      if (next && DEVANAGARI_MATRAS[next] !== undefined) {
        out += DEVANAGARI_MATRAS[next];
        i++;
      } else if (next && (DEVANAGARI_CONSONANTS[next] !== undefined || DEVANAGARI_INDEP_VOWELS[next] !== undefined)) {
        out += 'a';
      }
    } else if (DEVANAGARI_MATRAS[ch] !== undefined) {
      out += DEVANAGARI_MATRAS[ch];
    } else if (ch === ' ') {
      out += ' ';
    } else {
      out += ch;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function normalizePhoneticQuery(raw: string): string {
  let out = devanagariToLatin(raw)
    .trim()
    .replace(/([a-zA-Z])\1{2,}/g, '$1$1')
    .replace(/\s+/g, ' ');
  for (const [pattern, replacement] of PHONETIC_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  return out.trim();
}

function fetchJsonpSuggest(query: string): Promise<string[]> {
  if (typeof document === 'undefined' || !query.trim()) {
    return Promise.resolve([]);
  }
  return new Promise((resolve) => {
    let settled = false;
    const cbName = `__swaraSuggest_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const script = document.createElement('script');
    const cleanup = () => {
      clearTimeout(timer);
      try {
        delete (window as unknown as Record<string, unknown>)[cbName];
      } catch {
        // ignore
      }
      script.remove();
    };
    const finish = (val: string[]) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };
    const timer = setTimeout(() => finish([]), 1800);

    (window as unknown as Record<string, unknown>)[cbName] = (data: unknown) => {
      if (Array.isArray(data) && Array.isArray(data[1])) {
        const list = (data[1] as Array<string | [string]>)
          .map((item) => (Array.isArray(item) ? String(item[0] || '') : String(item || '')))
          .filter(Boolean);
        finish(list.slice(0, 5));
      } else {
        finish([]);
      }
    };

    script.async = true;
    script.src = `https://suggestqueries.google.com/complete/search?client=youtube&ds=yt&q=${encodeURIComponent(
      query
    )}&callback=${cbName}`;
    script.onerror = () => finish([]);
    document.head.appendChild(script);
  });
}

async function directSongs(query: string, limit = 24, timeoutMs = 2600): Promise<Track[]> {
  const data = await directSaavn<{ results?: RawSaavnSong[] }>(
    `/search/songs?query=${encodeURIComponent(query)}&page=1&limit=${limit}`,
    timeoutMs
  );
  return (data?.results || [])
    .map(normalizeSong)
    .filter((t): t is Track => t !== null);
}

const DM_NOISE_RE = /\b(status|whatsapp|shorts?|reaction|interview|teaser|trailer|making of|behind the scenes|jukebox|mashup|non[\s-]?stop|all songs|breaking news|live news|news18|aaj tak|abp news)\b/i;

async function directDailymotionVideos(query: string, limit = 12, timeoutMs = 4500): Promise<Track[]> {
  try {
    const fetchLimit = Math.min(30, Math.max(14, limit * 2));
    const res = await fetchWithTimeout(
      `https://api.dailymotion.com/videos?search=${encodeURIComponent(
        query
      )}&fields=id,title,duration,owner.screenname,thumbnail_720_url,thumbnail_480_url,thumbnail_240_url,created_time&limit=${fetchLimit}`,
      undefined,
      timeoutMs
    );
    if (!res.ok) return [];
    const json = (await res.json()) as {
      list?: Array<{
        id?: string;
        title?: string;
        duration?: number;
        'owner.screenname'?: string;
        thumbnail_720_url?: string;
        thumbnail_480_url?: string;
        thumbnail_240_url?: string;
        created_time?: number;
      }>;
    };
    const out: Track[] = [];
    for (const raw of json.list || []) {
      const duration = Number(raw.duration) || 0;
      if (!raw.id || !raw.title || duration < 60 || duration > 900) continue;
      if (DM_NOISE_RE.test(raw.title)) continue;
      const dateObj = raw.created_time ? new Date(raw.created_time * 1000) : null;
      const yearStr =
        dateObj && !Number.isNaN(dateObj.getTime()) ? String(dateObj.getFullYear()) : '';
      out.push({
        id: `dm-embed-${raw.id}`,
        kind: 'video',
        title: decodeHtmlEntities(raw.title),
        artist: decodeHtmlEntities(raw['owner.screenname'] || 'Music Video'),
        album: 'Full Video Song',
        year: yearStr,
        releaseDate: yearStr || 'Full Video',
        duration,
        language: 'Full Video',
        artwork: {
          small: raw.thumbnail_240_url || raw.thumbnail_480_url || '',
          medium: raw.thumbnail_480_url || raw.thumbnail_720_url || '',
          large: raw.thumbnail_720_url || raw.thumbnail_480_url || '',
        },
        streams: [{ quality: 'Full HD Video', url: `dm-embed://${raw.id}` }],
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function directAudiusSongs(query: string, limit = 6, timeoutMs = 3500): Promise<Track[]> {
  try {
    const res = await fetchWithTimeout(
      `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(
        query
      )}&app_name=Swara`,
      undefined,
      timeoutMs
    );
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: Array<{
        id?: string;
        title?: string;
        duration?: number;
        genre?: string;
        release_date?: string;
        user?: { name?: string };
        artwork?: { '150x150'?: string; '480x480'?: string };
      }>;
    };
    const out: Track[] = [];
    for (const item of json.data || []) {
      if (!item.id || !item.title || !item.duration || item.duration < 45) continue;
      out.push({
        id: `audius-${item.id}`,
        kind: 'audio',
        title: decodeHtmlEntities(item.title),
        artist: decodeHtmlEntities(item.user?.name || 'Independent Artist'),
        album: item.genre || 'Audius Single',
        year: item.release_date ? item.release_date.slice(0, 4) : '',
        releaseDate: item.release_date ? item.release_date.slice(0, 4) : 'Unknown',
        duration: Math.round(item.duration),
        language: item.genre || 'Music',
        artwork: {
          small: item.artwork?.['150x150'] || '',
          medium: item.artwork?.['480x480'] || item.artwork?.['150x150'] || '',
          large: item.artwork?.['480x480'] || '',
        },
        streams: [
          {
            quality: '320kbps',
            url: `https://api.audius.co/v1/tracks/${encodeURIComponent(
              item.id
            )}/stream?app_name=Swara`,
          },
        ],
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function directItunesSongs(query: string, limit = 12, timeoutMs = 3800): Promise<Track[]> {
  try {
    const res = await fetchWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(
        query
      )}&media=music&entity=song&limit=${limit}&country=IN`,
      undefined,
      timeoutMs
    );
    if (!res.ok) return [];
    const json = (await res.json()) as { results?: RawItunesVideo[] };
    const out: Track[] = [];
    for (const raw of json.results || []) {
      if (!raw.trackId || !raw.previewUrl) continue;
      const art100 = raw.artworkUrl100 || '';
      const art300 = art100 ? art100.replace('100x100bb', '300x300bb') : '';
      const art600 = art100 ? art100.replace('100x100bb', '600x600bb') : '';
      const yearStr = raw.releaseDate ? raw.releaseDate.slice(0, 4) : '';
      out.push({
        id: `itunes-au-${raw.trackId}`,
        kind: 'audio',
        title: raw.trackName || 'Untitled Track',
        artist: raw.artistName || 'Unknown Artist',
        album: raw.collectionName || 'Single',
        year: yearStr,
        releaseDate: formatLaunchDate(raw.releaseDate, yearStr),
        duration: raw.trackTimeMillis ? Math.round(raw.trackTimeMillis / 1000) : 30,
        language: raw.primaryGenreName || 'Music',
        artwork: { small: art100, medium: art300, large: art600 },
        streams: [{ quality: '160kbps', url: raw.previewUrl }],
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;
  const worker = async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => worker())
  );
  return results;
}

const STATIC_DISCOVER_SEEDS = [
  {
    id: 'golden-classics',
    title: 'Golden Classics (1950s–1980s)',
    subtitle: 'Timeless old-era gems with original film albums',
    eraLabel: '1950s – 1980s',
    query: 'kishore kumar lata mangeshkar hits',
    kind: 'audio' as const,
  },
  {
    id: 'retro-90s-2000s',
    title: 'Retro 90s & 2000s Melodies',
    subtitle: 'Kumar Sanu, Udit Narayan, Alka Yagnik & KK',
    eraLabel: '1990s – 2000s',
    query: '90s bollywood hits',
    kind: 'audio' as const,
  },
  {
    id: 'modern-2010s',
    title: '2010s Modern Essentials',
    subtitle: 'Arijit Singh, Pritam & soulful acoustic anthems',
    eraLabel: '2010s',
    query: 'arijit singh hits',
    kind: 'audio' as const,
  },
  {
    id: 'new-releases',
    title: 'Latest Releases (2024–2026)',
    subtitle: 'Fresh chart-toppers and recent film soundtracks',
    eraLabel: '2024 – 2026',
    query: 'new hindi songs 2025',
    kind: 'audio' as const,
  },
  {
    id: 'bhojpuri-hits',
    title: 'Bhojpuri Superhits',
    subtitle: 'Pawan Singh, Khesari Lal Yadav, Shilpi Raj & Nirahua',
    eraLabel: 'Bhojpuri · All Eras',
    query: 'pawan singh khesari lal bhojpuri hits',
    kind: 'audio' as const,
  },
];

export async function fetchDiscoverData(): Promise<DiscoverPayload> {
  const cached = getClientCache(discoverClientCache, 'discover');
  if (cached) return cached;

  if (await isBackendAvailable()) {
    try {
      const res = await fetchWithTimeout('/api/music/discover', undefined, 6000);
      if (res.ok) {
        const data = (await res.json()) as DiscoverPayload;
        if (data.shelves && data.shelves.length > 0) {
          setClientCache(discoverClientCache, 'discover', data, 8 * 60 * 1000, 4);
        }
        return data;
      }
    } catch {
      // fall through
    }
  }

  const [shelves, playlistRes, albumRes, artistRes, bhojpuriArtistRes] = await Promise.all([
    mapWithConcurrency(STATIC_DISCOVER_SEEDS, 3, async (seed) => {
      const saavnTracks = await directSongs(seed.query, 8, 2500);
      if (saavnTracks.length > 0) return { ...seed, tracks: saavnTracks };
      const pipedTracks = await pipedSearchTracks(seed.query, 'music_songs', 'audio', 8, 3200);
      if (pipedTracks.length > 0) return { ...seed, tracks: pipedTracks };
      const itunesTracks = await directItunesSongs(seed.query, 8, 2600);
      return { ...seed, tracks: itunesTracks };
    }),
    directSaavn<{ results?: RawSaavnPlaylist[] }>(
      '/search/playlists?query=top%20hindi&limit=8',
      2500
    ),
    directSaavn<{ results?: RawSaavnAlbum[] }>(
      '/search/albums?query=bollywood%20hits&limit=8',
      2500
    ),
    mapWithConcurrency(
      [
        'Arijit Singh',
        'Kishore Kumar',
        'Lata Mangeshkar',
        'Shreya Ghoshal',
        'KK',
        'AR Rahman',
        'Kumar Sanu',
        'Diljit Dosanjh',
      ],
      4,
      (singer) =>
        directSaavn<{ results?: RawSaavnArtist[] }>(
          `/search/artists?query=${encodeURIComponent(singer)}&limit=1`,
          2400
        )
    ),
    mapWithConcurrency(
      [
        'Pawan Singh',
        'Khesari Lal Yadav',
        'Shilpi Raj',
        'Dinesh Lal Yadav',
        'Manoj Tiwari',
        'Neelkamal Singh',
        'Ritesh Pandey',
        'Akshara Singh',
      ],
      4,
      (singer) =>
        directSaavn<{ results?: RawSaavnArtist[] }>(
          `/search/artists?query=${encodeURIComponent(singer)}&limit=1`,
          2400
        )
    ),
  ]);

  const payload: DiscoverPayload = {
    shelves: shelves.filter((s) => s.tracks.length > 0),
    playlists: (playlistRes?.results || [])
      .map(normalizePlaylist)
      .filter((p): p is PlaylistSummary => p !== null),
    albums: (albumRes?.results || [])
      .map(normalizeAlbum)
      .filter((a): a is AlbumSummary => a !== null),
    artists: artistRes
      .map((r) => (r?.results?.[0] ? normalizeArtist(r.results[0]) : null))
      .filter((a): a is ArtistSummary => a !== null),
    bhojpuriArtists: bhojpuriArtistRes
      .map((r) => (r?.results?.[0] ? normalizeArtist(r.results[0]) : null))
      .filter((a): a is ArtistSummary => a !== null),
  };
  if (payload.shelves.length > 0) {
    setClientCache(discoverClientCache, 'discover', payload, 6 * 60 * 1000, 4);
  }
  return payload;
}

export async function fetchSearchData(
  query: string,
  limit = 24
): Promise<SearchResponse> {
  const cacheKey = `${query.trim().toLowerCase()}|${limit}`;
  const cached = getClientCache(searchClientCache, cacheKey);
  if (cached) return cached;

  if (await isBackendAvailable()) {
    try {
      const res = await fetchWithTimeout(
        `/api/music/search?query=${encodeURIComponent(query)}&limit=${limit}`,
        undefined,
        6500
      );
      if (res.ok) {
        const data = (await res.json()) as SearchResponse;
        setClientCache(searchClientCache, cacheKey, data, 4 * 60 * 1000);
        return data;
      }
    } catch {
      // fall through
    }
  }

  const phoneticQuery = normalizePhoneticQuery(query) || query.trim();
  const saavnQuery = phoneticQuery;

  const [
    rawTracks,
    suggestions,
    pipedSongs,
    pipedVideos,
    dmVideos,
    albumData,
    playlistData,
    artistData,
  ] = await Promise.all([
    directSongs(saavnQuery, limit, 2600).catch(() => []),
    fetchJsonpSuggest(saavnQuery).catch(() => []),
    pipedSearchTracks(phoneticQuery, 'music_songs', 'audio', 16, 3200).catch(() => []),
    pipedSearchTracks(`${phoneticQuery} video song`, 'videos', 'video', 12, 3200).catch(() => []),
    directDailymotionVideos(`${phoneticQuery} video song`, 10, 2800).catch(() => []),
    directSaavn<{ results?: RawSaavnAlbum[] }>(
      `/search/albums?query=${encodeURIComponent(phoneticQuery)}&limit=12`,
      2500
    ).catch(() => null),
    directSaavn<{ results?: RawSaavnPlaylist[] }>(
      `/search/playlists?query=${encodeURIComponent(phoneticQuery)}&limit=10`,
      2500
    ).catch(() => null),
    directSaavn<{ results?: RawSaavnArtist[] }>(
      `/search/artists?query=${encodeURIComponent(phoneticQuery)}&limit=8`,
      2500
    ).catch(() => null),
  ]);

  const corrected =
    suggestions[0] && suggestions[0].toLowerCase() !== saavnQuery.toLowerCase()
      ? suggestions[0]
      : phoneticQuery.toLowerCase() !== query.trim().toLowerCase()
        ? phoneticQuery
        : '';

  const needExtraQuery =
    corrected &&
    corrected.toLowerCase() !== saavnQuery.toLowerCase() &&
    rawTracks.length < 4 &&
    Date.now() >= saavnCooldownUntil;

  const extraTracks = needExtraQuery
    ? await directSongs(corrected, limit, 2400).catch(() => [])
    : [];

  const saavnMerged = dedupeTracks([...rawTracks, ...extraTracks]);
  // Prioritize studio Saavn tracks when available; otherwise verified Piped YouTube Music full songs;
  // fall back to instant CORS iTunes AAC previews and finally Audius only if both primary sources failed.
  let tracks =
    saavnMerged.length >= 4
      ? saavnMerged
      : dedupeTracks([...saavnMerged, ...pipedSongs]);

  if (tracks.length === 0) {
    const itunesFallback = await directItunesSongs(phoneticQuery, 12, 2600).catch(() => []);
    tracks = itunesFallback;
  }
  if (tracks.length === 0) {
    tracks = await directAudiusSongs(phoneticQuery, 6, 2600).catch(() => []);
  }

  const videos = dedupeTracks([...pipedVideos, ...dmVideos]).slice(0, 18);

  const seenIds = new Set(tracks.map((t) => t.id));
  const seedTrack = saavnMerged[0];
  const seedTerms: string[] = [];
  if (seedTrack && Date.now() >= saavnCooldownUntil) {
    const firstArtist = seedTrack.artist.split(',')[0].trim();
    if (firstArtist && firstArtist.toLowerCase() !== query.toLowerCase()) {
      seedTerms.push(firstArtist);
    }
    if (seedTrack.album && seedTrack.album !== 'Single' && seedTrack.album !== seedTrack.title) {
      seedTerms.push(seedTrack.album);
    }
  }
  const similarBatches =
    seedTerms.length > 0
      ? await Promise.all(
          seedTerms.slice(0, 2).map((term) => directSongs(term, 10, 2200).catch(() => []))
        )
      : pipedSongs.length > tracks.length
        ? [pipedSongs]
        : [];

  const result: SearchResponse = {
    query,
    correctedQuery: corrected || undefined,
    tracks,
    videos,
    similar: dedupeTracks(similarBatches.flat(), seenIds).slice(0, 16),
    albums: (albumData?.results || [])
      .map(normalizeAlbum)
      .filter((a): a is AlbumSummary => a !== null),
    playlists: (playlistData?.results || [])
      .map(normalizePlaylist)
      .filter((p): p is PlaylistSummary => p !== null),
    artists: (artistData?.results || [])
      .map(normalizeArtist)
      .filter((a): a is ArtistSummary => a !== null),
  };
  if (result.tracks.length > 0 || result.videos.length > 0) {
    setClientCache(searchClientCache, cacheKey, result, 4 * 60 * 1000);
  }
  return result;
}

export async function fetchCollectionData(
  type: 'album' | 'playlist' | 'artist',
  id: string,
  nameFallback = ''
): Promise<CollectionDetail> {
  const cacheKey = `${type}|${id}|${nameFallback}`;
  const cached = getClientCache(collectionClientCache, cacheKey);
  if (cached) return cached;

  if (await isBackendAvailable()) {
    const url =
      type === 'album'
        ? `/api/music/album?id=${encodeURIComponent(id)}`
        : type === 'playlist'
          ? `/api/music/playlist?id=${encodeURIComponent(id)}`
          : `/api/music/artist?id=${encodeURIComponent(id)}&name=${encodeURIComponent(
              nameFallback
            )}`;
    const res = await fetchWithTimeout(url, undefined, 5500);
    if (res.ok) {
      const detail = (await res.json()) as CollectionDetail;
      setClientCache(collectionClientCache, cacheKey, detail, 10 * 60 * 1000);
      return detail;
    }
  }

  if (type === 'album') {
    const data = await directSaavn<RawSaavnAlbum>(`/albums?id=${encodeURIComponent(id)}`);
    if (!data) throw new Error('Album not found');
    const meta = normalizeAlbum(data);
    const tracks = (data.songs || [])
      .map(normalizeSong)
      .filter((t): t is Track => t !== null);
    return {
      type: 'album',
      id,
      title: meta?.title || 'Album',
      subtitle: meta?.artist || 'Various Artists',
      meta: [
        meta?.year ? `Launched ${meta.year}` : '',
        meta?.language || '',
        `${tracks.length} tracks`,
      ]
        .filter(Boolean)
        .join(' · '),
      artwork: meta?.artwork.large || meta?.artwork.medium || '',
      tracks,
    };
  }

  if (type === 'playlist') {
    const data = await directSaavn<RawSaavnPlaylist>(
      `/playlists?id=${encodeURIComponent(id)}`
    );
    if (!data) throw new Error('Playlist not found');
    const meta = normalizePlaylist(data);
    const tracks = (data.songs || [])
      .map(normalizeSong)
      .filter((t): t is Track => t !== null);
    return {
      type: 'playlist',
      id,
      title: meta?.title || 'Playlist',
      subtitle: meta?.subtitle || 'Curated Non-Stop Playlist',
      meta: [meta?.language || '', `${tracks.length} tracks`]
        .filter(Boolean)
        .join(' · '),
      artwork: meta?.artwork.large || meta?.artwork.medium || '',
      tracks,
    };
  }

  interface RawArtistDetail {
    id?: string;
    name?: string;
    followerCount?: number;
    dominantLanguage?: string;
    image?: RawSaavnImage[];
    topSongs?: RawSaavnSong[];
    topAlbums?: RawSaavnAlbum[];
  }
  const artistDetail = id
    ? await directSaavn<RawArtistDetail>(`/artists/${encodeURIComponent(id)}`)
    : null;
  const artistName = decodeHtmlEntities(artistDetail?.name || nameFallback || 'Artist');
  let tracks = (artistDetail?.topSongs || [])
    .map(normalizeSong)
    .filter((t): t is Track => t !== null);
  if (tracks.length < 8) {
    const more = await directSongs(artistName, 24);
    tracks = dedupeTracks([...tracks, ...more]);
  }
  if (tracks.length < 4) {
    const pipedArtistSongs = await pipedSearchTracks(
      `${artistName} hits songs`,
      'music_songs',
      'audio',
      16,
      3200
    );
    tracks = dedupeTracks([...tracks, ...pipedArtistSongs]);
  }
  const art = pickImages(artistDetail?.image);
  return {
    type: 'artist',
    id: artistDetail?.id || id || artistName,
    title: artistName,
    subtitle: 'Singer Discography · Top Tracks & Albums',
    meta: `${tracks.length} songs`,
    artwork: art.large || art.medium || tracks[0]?.artwork.large || '',
    tracks,
    albums: (artistDetail?.topAlbums || [])
      .map(normalizeAlbum)
      .filter((a): a is AlbumSummary => a !== null),
  };
}

export async function fetchVideosCatalogData(
  query: string,
  limit = 24
): Promise<Track[]> {
  if (await isBackendAvailable()) {
    try {
      const res = await fetchWithTimeout(
        `/api/music/videos?query=${encodeURIComponent(query)}&limit=${limit}`,
        undefined,
        7000
      );
      if (res.ok) {
        const data = (await res.json()) as { videos?: Track[] };
        return data.videos || [];
      }
    } catch {
      // fall through
    }
  }
  const clean = normalizePhoneticQuery(query) || query;
  const [piped, dm] = await Promise.all([
    pipedSearchTracks(`${clean} video song`, 'videos', 'video', limit, 3200).catch(() => []),
    directDailymotionVideos(`${clean} video song`, limit, 3000).catch(() => []),
  ]);
  return dedupeTracks([...piped, ...dm]).slice(0, limit);
}

export async function fetchMatchVideoData(
  title: string,
  artist: string,
  album: string
): Promise<{ matched: boolean; video: Track | null; candidates: Track[] }> {
  if (await isBackendAvailable()) {
    try {
      const res = await fetchWithTimeout(
        `/api/music/match-video?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(
          artist
        )}&album=${encodeURIComponent(album)}`,
        undefined,
        7000
      );
      if (res.ok) {
        return (await res.json()) as {
          matched: boolean;
          video: Track | null;
          candidates: Track[];
        };
      }
    } catch {
      // fall through
    }
  }

  const norm = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\(.*?\)|\[.*?\]/g, ' ')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();

  const reqNorm = norm(title);
  const artistFirst = norm(artist.split(',')[0] || '');
  const list = await directDailymotionVideos(`${reqNorm} ${artistFirst}`.trim(), 10, 4500);
  const matched = list.filter((v) => {
    const vNorm = norm(v.title);
    const artistOk = !artistFirst || norm(v.artist).includes(artistFirst) || vNorm.includes(artistFirst);
    return vNorm.includes(reqNorm) && artistOk;
  });
  return {
    matched: matched.length > 0,
    video: matched[0] || null,
    candidates: matched,
  };
}

export async function fetchMatchAudioData(
  title: string,
  artist: string,
  duration = 0,
  ytId = ''
): Promise<Track | null> {
  const cacheKey = `${ytId}|${title.trim().toLowerCase()}|${artist.trim().toLowerCase()}`;
  const cached = getClientCache(matchAudioClientCache, cacheKey);
  if (cached !== undefined) return cached;

  if (await isBackendAvailable()) {
    try {
      const res = await fetchWithTimeout(
        `/api/music/match-audio?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(
          artist
        )}&duration=${encodeURIComponent(String(Math.round(duration || 0)))}&ytId=${encodeURIComponent(
          ytId
        )}`,
        undefined,
        4500
      );
      if (res.ok) {
        const data = (await res.json()) as { track?: Track | null };
        const matched = data.track || null;
        setClientCache(matchAudioClientCache, cacheKey, matched, 15 * 60 * 1000);
        return matched;
      }
    } catch {
      // fall through
    }
  }

  // Fast single-shot client audio matcher (skip immediately if YouTube track & Saavn is rate-limited)
  if (ytId && Date.now() < saavnCooldownUntil) {
    return null;
  }

  const STOP = new Set([
    'song', 'songs', 'video', 'videos', 'official', 'music', 'audio', 'full',
    'hd', '4k', 'lyric', 'lyrics', 'ft', 'feat', 'new', 'superhit', 'hit',
    'bhojpuri', 'hindi', 'punjabi', 'ke', 'ka', 'ki', 'ko', 'me', 'se', 'hai',
  ]);
  const norm = (s: string) =>
    normalizePhoneticQuery(
      decodeHtmlEntities(s)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/#\S+/g, ' ')
        .replace(/@\S+/g, ' ')
        .replace(/\(.*?\)|\[.*?\]/g, ' ')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    )
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();

  const artistWords = new Set(
    norm(artist)
      .split(' ')
      .filter((w) => w.length >= 2 && !STOP.has(w))
  );
  const isArtistOnly = (seg: string) => {
    const sig = seg.split(' ').filter((w) => w.length >= 2 && !STOP.has(w));
    return sig.length > 0 && artistWords.size > 0 && sig.every((t) => artistWords.has(t));
  };

  const segments = decodeHtmlEntities(title)
    .split(/\s*[|]\s*|\s+[-–—]\s+/)
    .map((p) => norm(p.replace(/#/g, '')))
    .filter((p) => p.length >= 3 && !/^(full|official|4k|hd|video|song)/.test(p));
  const nonArtistSegs = segments.filter((s) => !isArtistOnly(s));
  const querySeg = nonArtistSegs[0] || segments[0] || norm(title);
  if (!querySeg) return null;

  const querySig = querySeg.split(' ').filter((w) => w.length >= 2 && !STOP.has(w));
  if (querySig.length === 0) return null;

  const videoWords = new Set(
    norm(`${title} ${artist}`)
      .split(' ')
      .filter((w) => w.length >= 3 && !STOP.has(w))
  );

  const saavnPool = await directSongs(`${querySeg} ${artist}`.trim(), 8, 2200);
  for (const s of saavnPool) {
    const candSig = norm(s.title)
      .split(' ')
      .filter((w) => w.length >= 2 && !STOP.has(w));
    if (candSig.length === 0) continue;
    const candArtistWords = norm(s.artist)
      .split(' ')
      .filter((w) => w.length >= 3);
    const artistHit = candArtistWords.some((w) => videoWords.has(w));
    const matched = querySig.filter((q) => candSig.includes(q)).length;
    const exactTitle = norm(s.title) === querySeg && querySig.length >= 3;
    if (!artistHit && !exactTitle) continue;
    if (matched === querySig.length && matched / candSig.length >= 0.65) {
      setClientCache(matchAudioClientCache, cacheKey, s, 10 * 60 * 1000);
      return s;
    }
  }
  return null;
}

export async function fetchSuggestionsData(
  artist: string,
  excludeId: string
): Promise<Track[]> {
  if (await isBackendAvailable()) {
    try {
      const res = await fetchWithTimeout(
        `/api/music/suggestions?artist=${encodeURIComponent(
          artist
        )}&excludeId=${encodeURIComponent(excludeId)}`,
        undefined,
        5500
      );
      if (res.ok) {
        const data = (await res.json()) as { tracks?: Track[] };
        return data.tracks || [];
      }
    } catch {
      // fall through
    }
  }
  const firstArtist = artist.split(',')[0].trim();
  if (!firstArtist) return [];
  const saavnTracks = await directSongs(firstArtist, 10, 2500);
  if (saavnTracks.length > 0) {
    return saavnTracks.filter((t) => t.id !== excludeId).slice(0, 8);
  }
  const piped = await pipedSearchTracks(`${firstArtist} songs`, 'music_songs', 'audio', 10, 3200);
  return piped.filter((t) => t.id !== excludeId).slice(0, 8);
}

function parseLrcClient(lrc: string): LyricLine[] {
  const lines: Array<{ time: number; text: string }> = [];
  const timeTagRe = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  for (const rawLine of lrc.split(/\r?\n/)) {
    const times: number[] = [];
    let match: RegExpExecArray | null;
    timeTagRe.lastIndex = 0;
    while ((match = timeTagRe.exec(rawLine)) !== null) {
      const mins = Number(match[1]) || 0;
      const secs = Number(match[2]) || 0;
      const fracRaw = match[3] || '';
      const frac = fracRaw
        ? Number(fracRaw) / (fracRaw.length === 3 ? 1000 : fracRaw.length === 2 ? 100 : 10)
        : 0;
      times.push(mins * 60 + secs + frac);
    }
    const text = rawLine.replace(timeTagRe, '').trim();
    if (times.length === 0 || !text) continue;
    for (const t of times) {
      lines.push({ time: Number(t.toFixed(2)), text });
    }
  }
  lines.sort((a, b) => a.time - b.time);
  return lines;
}

export async function fetchLyricsData(track: Track): Promise<LyricsResponse> {
  if (await isBackendAvailable()) {
    try {
      const params = new URLSearchParams({
        title: track.title,
        artist: track.artist,
        album: track.album,
        duration: String(track.duration || 0),
        trackId: track.id,
      });
      const res = await fetchWithTimeout(`/api/music/lyrics?${params.toString()}`, undefined, 5500);
      if (res.ok) {
        return (await res.json()) as LyricsResponse;
      }
    } catch {
      // fall through to direct LRCLIB
    }
  }

  // Direct LRCLIB client fallback for GitHub Pages static deployment
  const cleanTitle = decodeHtmlEntities(track.title)
    .replace(/#\S+/g, ' ')
    .replace(/\b(full\s*video|official\s*video|lyric(al)?\s*video|audio\s*song|4k\s*video|hd\s*video)\b/gi, ' ')
    .replace(/\(from\s*["'][^"']*["']\)/gi, ' ')
    .replace(/\(feat\.?[^)]*\)|\[feat\.?[^\]]*\]/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\|.*$/, ' ')
    .replace(/\s+/g, ' ')
    .trim() || track.title;
  const primaryArtist =
    track.artist.split(/,|&|\//)[0]?.replace(/-\s*topic$/i, '').trim() || '';

  interface LrclibItem {
    trackName?: string;
    artistName?: string;
    duration?: number;
    instrumental?: boolean;
    plainLyrics?: string | null;
    syncedLyrics?: string | null;
  }

  const normalizeItem = (item?: LrclibItem | null): LyricsResponse | null => {
    if (!item) return null;
    if (item.instrumental) {
      return { synced: false, lines: [], source: 'LRCLIB', instrumental: true };
    }
    if (item.syncedLyrics) {
      const parsed = parseLrcClient(item.syncedLyrics);
      if (parsed.length > 0) return { synced: true, lines: parsed, source: 'LRCLIB' };
    }
    if (item.plainLyrics) {
      const plain = item.plainLyrics
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((text) => ({ time: null, text }));
      if (plain.length > 0) return { synced: false, lines: plain, source: 'LRCLIB' };
    }
    return null;
  };

  try {
    if (primaryArtist) {
      const p = new URLSearchParams({
        track_name: cleanTitle,
        artist_name: primaryArtist,
      });
      if (track.duration > 0) p.set('duration', String(Math.round(track.duration)));
      const exactRes = await fetchWithTimeout(`https://lrclib.net/api/get?${p.toString()}`, undefined, 4000);
      if (exactRes.ok) {
        const hit = normalizeItem((await exactRes.json()) as LrclibItem);
        if (hit) return hit;
      }
    }

    const q = `${cleanTitle} ${primaryArtist}`.trim();
    const searchRes = await fetchWithTimeout(
      `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
      undefined,
      4000
    );
    if (searchRes.ok) {
      const list = (await searchRes.json()) as LrclibItem[];
      if (Array.isArray(list) && list.length > 0) {
        const syncedFirst = list.find((i) => i.syncedLyrics) || list[0];
        const hit = normalizeItem(syncedFirst);
        if (hit) return hit;
      }
    }
  } catch {
    // ignore network failure
  }

  return { synced: false, lines: [] };
}

export async function resolveExternalLinkData(
  rawUrl: string
): Promise<ResolvedLinkResponse> {
  const cleanUrl = rawUrl.trim();
  if (!cleanUrl) {
    throw new Error('Please paste a valid song, video, or playlist link.');
  }

  if (await isBackendAvailable()) {
    const res = await fetchWithTimeout(
      `/api/music/resolve-link?url=${encodeURIComponent(cleanUrl)}`,
      undefined,
      9000
    );
    if (res.ok) {
      return (await res.json()) as ResolvedLinkResponse;
    }
    const errJson = (await res.json().catch(() => null)) as { error?: string } | null;
    if (errJson?.error) {
      throw new Error(errJson.error);
    }
  }

  // Client-side fallback for GitHub Pages / static hosting
  let parsed: URL;
  try {
    parsed = new URL(cleanUrl.startsWith('http') ? cleanUrl : `https://${cleanUrl}`);
  } catch {
    throw new Error('Invalid link format.');
  }
  const host = parsed.hostname.toLowerCase();

  // Dailymotion playlist or single video (CORS *)
  if (host.includes('dailymotion.com') || host.includes('dai.ly')) {
    const plMatch = parsed.pathname.match(/\/playlist\/([a-zA-Z0-9_-]+)/);
    if (plMatch?.[1]) {
      const plRes = await fetchWithTimeout(
        `https://api.dailymotion.com/playlist/${encodeURIComponent(
          plMatch[1]
        )}/videos?fields=id,title,duration,owner.screenname,thumbnail_720_url,thumbnail_480_url,thumbnail_240_url,created_time,language&limit=30`,
        undefined,
        6000
      );
      if (plRes.ok) {
        const json = (await plRes.json()) as {
          list?: Array<{
            id?: string;
            title?: string;
            duration?: number;
            'owner.screenname'?: string;
            thumbnail_720_url?: string;
            thumbnail_480_url?: string;
            thumbnail_240_url?: string;
            language?: string;
          }>;
        };
        const items: Track[] = (json.list || [])
          .filter((v) => v.id && v.title)
          .map((v) => ({
            id: `dm-${v.id}`,
            kind: 'video' as const,
            title: decodeHtmlEntities(v.title || 'Music Video'),
            artist: decodeHtmlEntities(v['owner.screenname'] || 'Music Video'),
            album: 'Dailymotion Import',
            year: '',
            releaseDate: 'Full Video',
            duration: Math.round(v.duration || 0),
            language: v.language?.toUpperCase() || 'Video',
            artwork: {
              small: v.thumbnail_240_url || v.thumbnail_480_url || '',
              medium: v.thumbnail_480_url || v.thumbnail_720_url || '',
              large: v.thumbnail_720_url || v.thumbnail_480_url || '',
            },
            streams: [{ quality: 'Full Video', url: `dm-embed://${v.id}` }],
          }));
        if (items.length > 0) {
          return {
            kind: 'collection',
            title: `Imported Dailymotion Collection (${items.length})`,
            subtitle: 'Select any item below to watch ad-free or play in background',
            items,
          };
        }
      }
    }

    const vidId = host.includes('dai.ly')
      ? parsed.pathname.replace(/^\/+/, '').split('/')[0]
      : parsed.pathname.match(/\/video\/([a-zA-Z0-9_-]+)/)?.[1] || '';
    if (vidId) {
      const dmRes = await fetchWithTimeout(
        `https://api.dailymotion.com/video/${encodeURIComponent(
          vidId
        )}?fields=id,title,duration,owner.screenname,thumbnail_720_url,thumbnail_480_url,thumbnail_240_url,language`,
        undefined,
        6000
      );
      if (dmRes.ok) {
        const v = (await dmRes.json()) as {
          id?: string;
          title?: string;
          duration?: number;
          'owner.screenname'?: string;
          thumbnail_720_url?: string;
          thumbnail_480_url?: string;
          thumbnail_240_url?: string;
        };
        if (v.id) {
          const t: Track = {
            id: `dm-${v.id}`,
            kind: 'video',
            title: decodeHtmlEntities(v.title || `Video (${v.id})`),
            artist: decodeHtmlEntities(v['owner.screenname'] || 'Dailymotion'),
            album: 'Imported Video Link',
            year: '',
            releaseDate: 'Linked Video',
            duration: Math.round(v.duration || 0),
            language: 'External Link',
            artwork: {
              small: v.thumbnail_240_url || v.thumbnail_480_url || '',
              medium: v.thumbnail_480_url || v.thumbnail_720_url || '',
              large: v.thumbnail_720_url || v.thumbnail_480_url || '',
            },
            streams: [{ quality: 'Full Video', url: `dm-embed://${v.id}` }],
          };
          return {
            kind: 'single',
            title: t.title,
            subtitle: `${t.artist} · Ad-Free Link Playback`,
            items: [t],
          };
        }
      }
    }
  }

  // YouTube video or playlist link
  if (
    host.includes('youtube.com') ||
    host.includes('youtu.be') ||
    host.includes('music.youtube.com')
  ) {
    const vid = host.includes('youtu.be')
      ? parsed.pathname.replace(/^\/+/, '').split('/')[0] || ''
      : parsed.searchParams.get('v') ||
        parsed.pathname.split('/').filter(Boolean).find((_, idx, arr) =>
          ['shorts', 'embed', 'live'].includes(arr[idx - 1] || '')
        ) ||
        '';
    const listId = parsed.searchParams.get('list') || '';
    if (listId && !vid) {
      const pipedPl = await pipedPlaylistTracks(listId, 3800);
      if (pipedPl && pipedPl.items.length > 0) {
        return {
          kind: 'collection',
          title: pipedPl.name,
          subtitle: `${pipedPl.items.length} ad-free videos · Screen Lock & Auto-Next ready`,
          items: pipedPl.items,
        };
      }
      throw new Error('Could not load videos from this YouTube playlist right now.');
    }
    if (vid) {
      let title = `YouTube Video (${vid})`;
      let artist = 'YouTube';
      try {
        const noembed = await fetchWithTimeout(
          `https://noembed.com/embed?url=${encodeURIComponent(
            `https://www.youtube.com/watch?v=${vid}`
          )}`,
          undefined,
          3500
        );
        if (noembed.ok) {
          const ne = (await noembed.json()) as { title?: string; author_name?: string };
          if (ne.title) title = decodeHtmlEntities(ne.title);
          if (ne.author_name) artist = decodeHtmlEntities(ne.author_name);
        }
      } catch {
        // ignore metadata lookup failure
      }
      const ytTrack: Track = {
        id: `yt-${vid}`,
        kind: 'video',
        title,
        artist,
        album: 'Imported Link',
        year: '',
        releaseDate: 'Ad-Free Link',
        duration: 0,
        language: 'External Link',
        artwork: {
          small: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`,
          medium: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          large: `https://i.ytimg.com/vi/${vid}/hq720.jpg`,
        },
        streams: [{ quality: 'YouTube HD', url: `yt://${vid}` }],
      };
      if (listId) {
        const pipedPl = await pipedPlaylistTracks(listId, 3200);
        if (pipedPl && pipedPl.items.length > 0) {
          const rest = pipedPl.items.filter((t) => t.id !== ytTrack.id);
          return {
            kind: 'collection',
            title: pipedPl.name,
            subtitle: `${rest.length + 1} ad-free videos queued`,
            items: [ytTrack, ...rest],
          };
        }
      }
      return {
        kind: 'single',
        title: ytTrack.title,
        subtitle: `${ytTrack.artist} · Ad-Free + Background Handoff Ready`,
        items: [ytTrack],
      };
    }
  }

  // Direct stream URL
  const lowerPath = parsed.pathname.toLowerCase();
  const isAudio = /\.(mp3|m4a|aac|wav|flac|ogg|opus)$/.test(lowerPath);
  const rawName = decodeURIComponent(parsed.pathname.split('/').pop() || '') || 'Custom Stream';
  const cleanName = rawName.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_-]+/g, ' ').trim();
  const directTrack: Track = {
    id: `link-${Date.now()}`,
    kind: isAudio ? 'audio' : 'video',
    title: cleanName || 'Linked Media Stream',
    artist: isAudio ? 'Direct Audio Stream' : 'Direct Video Stream',
    album: parsed.hostname,
    year: new Date().getFullYear().toString(),
    releaseDate: 'External Stream',
    duration: 0,
    language: isAudio ? 'Audio' : 'Video',
    artwork: { small: '', medium: '', large: '' },
    streams: [{ quality: isAudio ? '320kbps' : 'HD Video', url: parsed.toString() }],
  };
  return {
    kind: 'single',
    title: directTrack.title,
    subtitle: `${parsed.hostname} · Direct Ad-Free Playback`,
    items: [directTrack],
  };
}

export async function fetchYouTubeFeedData(
  query: string,
  limit = 24
): Promise<Track[]> {
  const clean = query.trim() || 'trending hindi video songs 2025';
  const cacheKey = `${clean.toLowerCase()}|${limit}`;
  const cached = getClientCache(ytFeedClientCache, cacheKey);
  if (cached) return cached;

  if (await isBackendAvailable()) {
    try {
      const res = await fetchWithTimeout(
        `/api/music/yt-search?query=${encodeURIComponent(clean)}&limit=${limit}`,
        undefined,
        5500
      );
      if (res.ok) {
        const data = (await res.json()) as { videos?: Track[] };
        if (Array.isArray(data.videos) && data.videos.length > 0) {
          setClientCache(ytFeedClientCache, cacheKey, data.videos, 5 * 60 * 1000);
          return data.videos;
        }
      }
    } catch {
      // fall through
    }
  }
  const normalized = normalizePhoneticQuery(clean) || clean;
  const [pipedVideos, dmFallback] = await Promise.all([
    pipedSearchTracks(normalized, 'videos', 'video', limit, 3400).catch(() => []),
    directDailymotionVideos(`${normalized} video song`, Math.min(limit, 10), 2800).catch(() => []),
  ]);
  const combined = dedupeTracks([...pipedVideos, ...dmFallback]).slice(0, limit);
  if (combined.length > 0) {
    setClientCache(ytFeedClientCache, cacheKey, combined, 4 * 60 * 1000);
  }
  return combined;
}


