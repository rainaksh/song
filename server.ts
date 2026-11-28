import { spawn } from 'child_process';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const portFlagIndex = process.argv.indexOf('--port');
const cliPort =
  portFlagIndex !== -1 ? Number(process.argv[portFlagIndex + 1]) : NaN;
const PORT =
  Number.isFinite(cliPort) && cliPort > 0
    ? cliPort
    : Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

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

interface RawDailymotionVideo {
  id?: string;
  title?: string;
  duration?: number;
  'owner.screenname'?: string;
  thumbnail_720_url?: string;
  thumbnail_480_url?: string;
  thumbnail_240_url?: string;
  created_time?: number;
  language?: string;
}

interface NormalizedTrack {
  id: string;
  kind: 'audio' | 'video';
  title: string;
  artist: string;
  primaryArtistId?: string;
  primaryArtistName?: string;
  album: string;
  albumId?: string;
  year: string;
  releaseDate: string;
  duration: number;
  language: string;
  label?: string;
  artwork: {
    small: string;
    medium: string;
    large: string;
  };
  streams: Array<{ quality: string; url: string }>;
}

const SAAVN_BASES = ['https://saavn.sumit.co/api'];
let saavnProxyCooldownUntil = 0;

// Bounded TTL in-memory cache helper for fast sub-millisecond repeat responses
function getCachedEntry<T>(
  map: Map<string, { expiresAt: number; value: T }>,
  key: string
): T | undefined {
  const hit = map.get(key);
  if (!hit) return undefined;
  if (hit.expiresAt <= Date.now()) {
    map.delete(key);
    return undefined;
  }
  return hit.value;
}

function setCachedEntry<T>(
  map: Map<string, { expiresAt: number; value: T }>,
  key: string,
  value: T,
  ttlMs: number,
  maxEntries = 250
) {
  if (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, { expiresAt: Date.now() + ttlMs, value });
}

const saavnEndpointCache = new Map<string, { expiresAt: number; value: unknown }>();
const searchRouteCache = new Map<string, { expiresAt: number; value: unknown }>();
const ytSearchRouteCache = new Map<string, { expiresAt: number; value: unknown }>();
const matchAudioRouteCache = new Map<string, { expiresAt: number; value: NormalizedTrack | null }>();
const resolveLinkRouteCache = new Map<string, { expiresAt: number; value: unknown }>();

// Pure-TypeScript DES-ECB decryptor for JioSaavn v4 encrypted_media_url (key: "38346591")
const DES_IP = [
  58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4,
  62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8,
  57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3,
  61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];
const DES_FP = [
  40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31,
  38, 6, 46, 14, 54, 22, 62, 30, 37, 5, 45, 13, 53, 21, 61, 29,
  36, 4, 44, 12, 52, 20, 60, 28, 35, 3, 43, 11, 51, 19, 59, 27,
  34, 2, 42, 10, 50, 18, 58, 26, 33, 1, 41, 9, 49, 17, 57, 25,
];
const DES_E = [
  32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9, 8, 9, 10, 11,
  12, 13, 12, 13, 14, 15, 16, 17, 16, 17, 18, 19, 20, 21, 20, 21,
  22, 23, 24, 25, 24, 25, 26, 27, 28, 29, 28, 29, 30, 31, 32, 1,
];
const DES_P = [
  16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10,
  2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25,
];
const DES_PC1 = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18,
  10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
  63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22,
  14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];
const DES_PC2 = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4,
  26, 8, 16, 7, 27, 20, 13, 2, 41, 52, 31, 37, 47, 55, 30, 40,
  51, 45, 33, 48, 44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];
const DES_SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];
const DES_S = [
  [14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7, 0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8, 4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0, 15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13],
  [15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10, 3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5, 0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15, 13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9],
  [10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8, 13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1, 13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7, 1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12],
  [7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15, 13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9, 10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4, 3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14],
  [2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9, 14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6, 4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14, 11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3],
  [12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11, 10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8, 9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6, 4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13],
  [4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1, 13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6, 1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2, 6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12],
  [13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7, 1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2, 7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8, 2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11],
];
const desPerm = (bits: number[], table: number[]) => table.map((p) => bits[p - 1]);
const desBytesToBits = (buf: Uint8Array) => {
  const out: number[] = [];
  for (const b of buf) {
    for (let i = 7; i >= 0; i--) out.push((b >> i) & 1);
  }
  return out;
};
const desBitsToBuf = (bits: number[]) => {
  const out = Buffer.alloc(bits.length / 8);
  for (let i = 0; i < out.length; i++) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i * 8 + j];
    out[i] = v;
  }
  return out;
};
const DES_SUBKEYS = (() => {
  const kb = desPerm(desBytesToBits(Buffer.from('38346591', 'utf8')), DES_PC1);
  let L = kb.slice(0, 28);
  let R = kb.slice(28);
  const sub: number[][] = [];
  for (const s of DES_SHIFTS) {
    L = L.slice(s).concat(L.slice(0, s));
    R = R.slice(s).concat(R.slice(0, s));
    sub.push(desPerm(L.concat(R), DES_PC2));
  }
  return sub;
})();

function decryptSaavnMediaUrl(encryptedBase64: string): string {
  try {
    const buf = Buffer.from(encryptedBase64, 'base64');
    if (buf.length < 8 || buf.length % 8 !== 0) return '';
    const out = Buffer.alloc(buf.length);
    for (let off = 0; off < buf.length; off += 8) {
      const p = desPerm(desBytesToBits(buf.subarray(off, off + 8)), DES_IP);
      let L = p.slice(0, 32);
      let R = p.slice(32);
      for (let round = 15; round >= 0; round--) {
        const k = DES_SUBKEYS[round];
        const er = desPerm(R, DES_E);
        const x = er.map((bit, i) => bit ^ k[i]);
        const sb: number[] = [];
        for (let s = 0; s < 8; s++) {
          const i6 = s * 6;
          const row = (x[i6] << 1) | x[i6 + 5];
          const col = (x[i6 + 1] << 3) | (x[i6 + 2] << 2) | (x[i6 + 3] << 1) | x[i6 + 4];
          const val = DES_S[s][row * 16 + col];
          sb.push((val >> 3) & 1, (val >> 2) & 1, (val >> 1) & 1, val & 1);
        }
        const f = desPerm(sb, DES_P);
        const nextR = L.map((bit, i) => bit ^ f[i]);
        L = R;
        R = nextR;
      }
      desBitsToBuf(desPerm(R.concat(L), DES_FP)).copy(out, off);
    }
    const pad = out[out.length - 1];
    const clean = pad >= 1 && pad <= 8 ? out.subarray(0, out.length - pad) : out;
    const url = clean.toString('utf8').trim();
    return url.startsWith('http') ? url : '';
  } catch {
    return '';
  }
}

function decodeEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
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

function formatLaunchDate(isoOrDate: string | null | undefined, yearFallback: string): string {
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

function normalizeSong(raw: RawSaavnSong): NormalizedTrack | null {
  if (!raw.id || !raw.downloadUrl || raw.downloadUrl.length === 0) return null;

  const primaryArtists = raw.artists?.primary?.length
    ? raw.artists.primary
    : raw.artists?.all || [];
  const artistNames = primaryArtists
    .map((a) => decodeEntities(a.name || ''))
    .filter(Boolean);

  const streams = (raw.downloadUrl || [])
    .filter((d) => Boolean(d.url && d.quality))
    .map((d) => ({ quality: d.quality as string, url: d.url as string }));

  if (streams.length === 0) return null;

  const yearStr = raw.year ? String(raw.year) : '';
  const releaseDateStr = formatLaunchDate(raw.releaseDate, yearStr);

  return {
    id: raw.id,
    kind: 'audio',
    title: decodeEntities(raw.name || 'Untitled Track'),
    artist:
      artistNames.length > 0 ? artistNames.slice(0, 3).join(', ') : 'Unknown Artist',
    primaryArtistId: primaryArtists[0]?.id,
    primaryArtistName: artistNames[0] || undefined,
    album: decodeEntities(raw.album?.name || 'Single'),
    albumId: raw.album?.id,
    year: yearStr,
    releaseDate: releaseDateStr,
    duration: Number(raw.duration) || 0,
    language: raw.language
      ? raw.language.charAt(0).toUpperCase() + raw.language.slice(1)
      : '',
    label: raw.label ? decodeEntities(raw.label) : undefined,
    artwork: pickImages(raw.image),
    streams,
  };
}

function normalizeAlbum(raw: RawSaavnAlbum) {
  if (!raw.id) return null;
  const primary = raw.artists?.primary?.length
    ? raw.artists.primary
    : raw.artists?.all || [];
  const artist =
    primary
      .map((a) => decodeEntities(a.name || ''))
      .filter(Boolean)
      .slice(0, 2)
      .join(', ') || 'Various Artists';

  return {
    id: raw.id,
    title: decodeEntities(raw.name || raw.title || 'Untitled Album'),
    artist,
    year: raw.year ? String(raw.year) : '',
    language: raw.language
      ? raw.language.charAt(0).toUpperCase() + raw.language.slice(1)
      : '',
    songCount: raw.songCount ?? undefined,
    artwork: pickImages(raw.image),
  };
}

function normalizePlaylist(raw: RawSaavnPlaylist) {
  if (!raw.id) return null;
  return {
    id: raw.id,
    title: decodeEntities(raw.name || raw.title || 'Curated Playlist'),
    subtitle: decodeEntities(raw.description || raw.subtitle || 'Non-stop mix'),
    songCount: raw.songCount ?? undefined,
    language: raw.language
      ? raw.language.charAt(0).toUpperCase() + raw.language.slice(1)
      : '',
    artwork: pickImages(raw.image),
  };
}

function normalizeArtist(raw: RawSaavnArtist) {
  if (!raw.id || !raw.name) return null;
  return {
    id: raw.id,
    name: decodeEntities(raw.name),
    role: raw.role || 'Singer',
    artwork: pickImages(raw.image),
  };
}

function normalizeItunesVideo(raw: RawItunesVideo): NormalizedTrack | null {
  if (!raw.trackId || !raw.previewUrl) return null;

  const art100 = raw.artworkUrl100 || '';
  const art300 = art100 ? art100.replace('100x100bb', '300x300bb') : '';
  const art600 = art100 ? art100.replace('100x100bb', '600x600bb') : '';

  const yearStr = raw.releaseDate ? raw.releaseDate.slice(0, 4) : '';
  const releaseDateStr = formatLaunchDate(raw.releaseDate, yearStr);

  return {
    id: `mv-${raw.trackId}`,
    kind: 'video',
    title: raw.trackName || 'Untitled Music Video',
    artist: raw.artistName || 'Unknown Artist',
    album: raw.collectionName || 'Music Video Single',
    year: yearStr,
    releaseDate: releaseDateStr,
    duration: raw.trackTimeMillis ? Math.round(raw.trackTimeMillis / 1000) : 30,
    language: raw.primaryGenreName || 'Music Video',
    artwork: {
      small: art100,
      medium: art300,
      large: art600,
    },
    streams: [{ quality: 'HD Video', url: raw.previewUrl }],
  };
}

function saavnImgArray(url?: string): RawSaavnImage[] {
  if (!url) return [];
  const base = url.replace('http://', 'https://');
  return [
    { quality: '50x50', url: base.replace(/(50x50|150x150|500x500)/, '50x50') },
    { quality: '150x150', url: base.replace(/(50x50|150x150|500x500)/, '150x150') },
    { quality: '500x500', url: base.replace(/(50x50|150x150|500x500)/, '500x500') },
  ];
}

interface RawV4ArtistNode {
  id?: string;
  name?: string;
  role?: string;
  image?: string;
}

interface RawV4Song {
  id?: string;
  title?: string;
  subtitle?: string;
  year?: string | number;
  language?: string;
  image?: string;
  more_info?: {
    album?: string;
    album_id?: string;
    label?: string;
    duration?: string | number;
    release_date?: string | null;
    encrypted_media_url?: string;
    '320kbps'?: string | boolean;
    music?: string;
    artistMap?: {
      primary_artists?: RawV4ArtistNode[];
      artists?: RawV4ArtistNode[];
    };
  };
}

function mapV4SongToRawSaavn(raw: RawV4Song): RawSaavnSong | null {
  if (!raw?.id) return null;
  const enc = raw.more_info?.encrypted_media_url;
  const baseStream = enc ? decryptSaavnMediaUrl(enc) : '';
  if (!baseStream) return null;

  const is320 = raw.more_info?.['320kbps'] === 'true' || raw.more_info?.['320kbps'] === true;
  const makeVariant = (kbps: string) =>
    /_\d+\.mp4/i.test(baseStream)
      ? baseStream.replace(/_\d+\.mp4/i, `_${kbps}.mp4`)
      : baseStream;

  const downloadUrl: RawSaavnDownload[] = [];
  if (is320) downloadUrl.push({ quality: '320kbps', url: makeVariant('320') });
  downloadUrl.push({ quality: '160kbps', url: makeVariant('160') });
  downloadUrl.push({ quality: '96kbps', url: makeVariant('96') });

  const v4Primary = raw.more_info?.artistMap?.primary_artists || [];
  const v4All = raw.more_info?.artistMap?.artists || [];
  const mapArt = (a: RawV4ArtistNode): RawSaavnArtist => ({
    id: a.id,
    name: a.name,
    role: a.role,
    image: saavnImgArray(a.image),
  });

  const primary = v4Primary.map(mapArt);
  const all = v4All.map(mapArt);
  if (primary.length === 0 && raw.more_info?.music) {
    primary.push({ name: raw.more_info.music });
  }

  return {
    id: raw.id,
    name: raw.title,
    year: raw.year,
    releaseDate: raw.more_info?.release_date || null,
    duration: raw.more_info?.duration,
    language: raw.language,
    label: raw.more_info?.label,
    album: {
      id: raw.more_info?.album_id,
      name: raw.more_info?.album,
    },
    artists: { primary, all },
    image: saavnImgArray(raw.image),
    downloadUrl,
  };
}

function mapV4AlbumToRawSaavn(raw: {
  id?: string;
  title?: string;
  subtitle?: string;
  year?: string | number;
  language?: string;
  list_count?: string | number;
  image?: string;
  more_info?: {
    song_count?: string | number;
    music?: string;
    artistMap?: {
      primary_artists?: RawV4ArtistNode[];
      artists?: RawV4ArtistNode[];
    };
  };
}): RawSaavnAlbum {
  const primary = (raw.more_info?.artistMap?.primary_artists || []).map((a) => ({
    id: a.id,
    name: a.name,
    role: a.role,
  }));
  if (primary.length === 0 && (raw.more_info?.music || raw.subtitle)) {
    primary.push({
      id: undefined,
      name: raw.more_info?.music || raw.subtitle,
      role: undefined,
    });
  }
  return {
    id: raw.id,
    name: raw.title,
    title: raw.title,
    year: raw.year,
    language: raw.language,
    songCount: Number(raw.more_info?.song_count || raw.list_count) || undefined,
    image: saavnImgArray(raw.image),
    artists: { primary, all: [] },
  };
}

async function fetchDirectJioSaavnOfficial<T>(endpointPath: string): Promise<T | null> {
  const [pathOnly, queryStr = ''] = endpointPath.split('?');
  const params = new URLSearchParams(queryStr);
  let callUrl = '';

  if (pathOnly === '/search/songs') {
    const q = params.get('query') || '';
    const p = params.get('page') || '1';
    const n = params.get('limit') || '20';
    callUrl = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&api_version=4&ctx=web6dot0&q=${encodeURIComponent(
      q
    )}&p=${encodeURIComponent(p)}&n=${encodeURIComponent(n)}`;
  } else if (pathOnly === '/search/albums') {
    const q = params.get('query') || '';
    const n = params.get('limit') || '10';
    callUrl = `https://www.jiosaavn.com/api.php?__call=search.getAlbumResults&_format=json&_marker=0&api_version=4&ctx=web6dot0&q=${encodeURIComponent(
      q
    )}&n=${encodeURIComponent(n)}`;
  } else if (pathOnly === '/search/playlists') {
    const q = params.get('query') || '';
    const n = params.get('limit') || '10';
    callUrl = `https://www.jiosaavn.com/api.php?__call=search.getPlaylistResults&_format=json&_marker=0&api_version=4&ctx=web6dot0&q=${encodeURIComponent(
      q
    )}&n=${encodeURIComponent(n)}`;
  } else if (pathOnly === '/search/artists') {
    const q = params.get('query') || '';
    const n = params.get('limit') || '8';
    callUrl = `https://www.jiosaavn.com/api.php?__call=search.getArtistResults&_format=json&_marker=0&api_version=4&ctx=web6dot0&q=${encodeURIComponent(
      q
    )}&n=${encodeURIComponent(n)}`;
  } else if (pathOnly === '/albums') {
    const id = params.get('id') || '';
    callUrl = `https://www.jiosaavn.com/api.php?__call=content.getAlbumDetails&_format=json&_marker=0&api_version=4&ctx=web6dot0&albumid=${encodeURIComponent(
      id
    )}`;
  } else if (pathOnly === '/playlists') {
    const id = params.get('id') || '';
    const n = params.get('limit') || '40';
    callUrl = `https://www.jiosaavn.com/api.php?__call=playlist.getDetails&_format=json&_marker=0&api_version=4&ctx=web6dot0&listid=${encodeURIComponent(
      id
    )}&n=${encodeURIComponent(n)}`;
  } else if (pathOnly.startsWith('/artists/')) {
    const id = decodeURIComponent(pathOnly.slice('/artists/'.length));
    callUrl = `https://www.jiosaavn.com/api.php?__call=artist.getArtistPageDetails&_format=json&_marker=0&api_version=4&ctx=web6dot0&artistId=${encodeURIComponent(
      id
    )}`;
  } else if (/^\/songs\/[^/]+\/lyrics$/.test(pathOnly)) {
    const id = decodeURIComponent(pathOnly.split('/')[2] || '');
    callUrl = `https://www.jiosaavn.com/api.php?__call=lyrics.getLyrics&_format=json&_marker=0&api_version=4&ctx=web6dot0&lyrics_id=${encodeURIComponent(
      id
    )}`;
  } else {
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3200);
  try {
    const res = await fetch(callUrl, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const raw = (await res.json()) as Record<string, unknown>;

    if (pathOnly === '/search/songs') {
      const list = Array.isArray(raw.results) ? (raw.results as RawV4Song[]) : [];
      const mapped = list.map(mapV4SongToRawSaavn).filter((s): s is RawSaavnSong => s !== null);
      return { results: mapped } as unknown as T;
    }
    if (pathOnly === '/search/albums') {
      const list = Array.isArray(raw.results) ? raw.results : [];
      return { results: list.map(mapV4AlbumToRawSaavn) } as unknown as T;
    }
    if (pathOnly === '/search/playlists') {
      const list = Array.isArray(raw.results) ? raw.results : [];
      const mapped = list.map((p: Record<string, unknown>) => {
        const mi = (p.more_info as Record<string, unknown> | undefined) || {};
        return {
          id: String(p.id || ''),
          name: String(p.title || ''),
          title: String(p.title || ''),
          subtitle: String(p.subtitle || ''),
          songCount: Number(mi.song_count || p.list_count) || undefined,
          language: String(mi.language || p.language || ''),
          image: saavnImgArray(typeof p.image === 'string' ? p.image : ''),
        };
      });
      return { results: mapped } as unknown as T;
    }
    if (pathOnly === '/search/artists') {
      const list = Array.isArray(raw.results) ? raw.results : [];
      const mapped = list.map((ar: Record<string, unknown>) => ({
        id: String(ar.id || ''),
        name: String(ar.name || ''),
        role: String(ar.role || 'Singer'),
        image: saavnImgArray(typeof ar.image === 'string' ? ar.image : ''),
      }));
      return { results: mapped } as unknown as T;
    }
    if (pathOnly === '/albums') {
      if (!raw?.id) return null;
      const list = Array.isArray(raw.list) ? (raw.list as RawV4Song[]) : [];
      const albumObj = mapV4AlbumToRawSaavn(raw as Parameters<typeof mapV4AlbumToRawSaavn>[0]);
      albumObj.songs = list.map(mapV4SongToRawSaavn).filter((s): s is RawSaavnSong => s !== null);
      return albumObj as unknown as T;
    }
    if (pathOnly === '/playlists') {
      if (!raw?.id) return null;
      const list = Array.isArray(raw.list) ? (raw.list as RawV4Song[]) : [];
      const pl: RawSaavnPlaylist = {
        id: String(raw.id),
        name: String(raw.title || ''),
        title: String(raw.title || ''),
        subtitle: String(raw.subtitle || ''),
        language: String(raw.language || ''),
        songCount: Number(raw.list_count) || list.length,
        image: saavnImgArray(typeof raw.image === 'string' ? raw.image : ''),
        songs: list.map(mapV4SongToRawSaavn).filter((s): s is RawSaavnSong => s !== null),
      };
      return pl as unknown as T;
    }
    if (pathOnly.startsWith('/artists/')) {
      const topSongs = Array.isArray(raw.topSongs) ? (raw.topSongs as RawV4Song[]) : [];
      const topAlbums = Array.isArray(raw.topAlbums) ? raw.topAlbums : [];
      return {
        id: String(raw.artistId || ''),
        name: String(raw.name || ''),
        followerCount: Number(raw.follower_count) || 0,
        dominantLanguage: typeof raw.dominantLanguage === 'string' ? raw.dominantLanguage : '',
        image: saavnImgArray(typeof raw.image === 'string' ? raw.image : ''),
        topSongs: topSongs.map(mapV4SongToRawSaavn).filter((s): s is RawSaavnSong => s !== null),
        topAlbums: topAlbums.map(mapV4AlbumToRawSaavn),
      } as unknown as T;
    }
    if (/^\/songs\/[^/]+\/lyrics$/.test(pathOnly)) {
      return { lyrics: typeof raw.lyrics === 'string' ? raw.lyrics : '' } as unknown as T;
    }
    return null;
  } catch {
    clearTimeout(timeout);
    return null;
  }
}

async function fetchSaavnJson<T>(endpointPath: string): Promise<T | null> {
  const cached = getCachedEntry(saavnEndpointCache, endpointPath);
  if (cached !== undefined) {
    return cached as T;
  }

  // Primary: direct official JioSaavn v4 endpoint (~90-150ms, no 3P rate limits)
  const directData = await fetchDirectJioSaavnOfficial<T>(endpointPath);
  if (directData !== null) {
    setCachedEntry(saavnEndpointCache, endpointPath, directData, 6 * 60 * 1000, 350);
    return directData;
  }

  // Fallback: third-party proxy only if not currently rate-limited
  if (Date.now() >= saavnProxyCooldownUntil) {
    for (const base of SAAVN_BASES) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      try {
        const res = await fetch(`${base}${endpointPath}`, {
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'SwaraMusicPlayer/1.0',
          },
        });
        clearTimeout(timeout);
        if (res.status === 429) {
          saavnProxyCooldownUntil = Date.now() + 2 * 60 * 1000;
          continue;
        }
        if (!res.ok) continue;
        const json = (await res.json()) as { success?: boolean; data?: T };
        if (json?.data) {
          setCachedEntry(saavnEndpointCache, endpointPath, json.data, 6 * 60 * 1000, 350);
          return json.data;
        }
      } catch {
        clearTimeout(timeout);
      }
    }
  }
  return null;
}

async function fetchSongsFromUpstream(
  query: string,
  page = 1,
  limit = 24
): Promise<NormalizedTrack[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];
  const data = await fetchSaavnJson<{ results?: RawSaavnSong[] }>(
    `/search/songs?query=${encodeURIComponent(cleanQuery)}&page=${page}&limit=${limit}`
  );
  if (!data?.results) return [];
  return data.results
    .map(normalizeSong)
    .filter((item): item is NormalizedTrack => item !== null);
}

async function fetchVideosFromItunes(
  query: string,
  limit = 12
): Promise<NormalizedTrack[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];

  const endpoints = [
    `https://itunes.apple.com/search?term=${encodeURIComponent(cleanQuery)}&country=IN&media=musicVideo&limit=${limit}`,
    `https://itunes.apple.com/search?term=${encodeURIComponent(cleanQuery)}&media=musicVideo&limit=${limit}`,
  ];

  const seen = new Set<string>();
  const collected: NormalizedTrack[] = [];

  for (const url of endpoints) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) continue;
      const json = (await res.json()) as { results?: RawItunesVideo[] };
      for (const item of json.results || []) {
        const normalized = normalizeItunesVideo(item);
        if (normalized && !seen.has(normalized.id)) {
          seen.add(normalized.id);
          collected.push(normalized);
        }
      }
      if (collected.length >= limit) break;
    } catch {
      clearTimeout(timeout);
    }
  }

  return collected.slice(0, limit);
}

const DM_NOISE_RE = /\b(status|whatsapp|shorts?|reaction|interview|teaser|trailer|making of|behind the scenes|jukebox|mashup|non[\s-]?stop|all songs|news|debate|speech|podcast|viral video|press conference|mike)\b/i;

function normalizeDailymotionVideo(raw: RawDailymotionVideo): NormalizedTrack | null {
  if (!raw.id || !raw.title) return null;
  const duration = Number(raw.duration) || 0;
  // Keep real full-length single music videos (60s to 10m)
  if (duration < 60 || duration > 600) return null;
  if (DM_NOISE_RE.test(raw.title)) return null;

  const createdMs = raw.created_time ? raw.created_time * 1000 : 0;
  const dateObj = createdMs ? new Date(createdMs) : null;
  const yearStr =
    dateObj && !Number.isNaN(dateObj.getTime())
      ? String(dateObj.getFullYear())
      : '';
  const releaseDateStr =
    dateObj && !Number.isNaN(dateObj.getTime())
      ? dateObj.toLocaleDateString('en-IN', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        })
      : yearStr || 'Full Video';

  const thumbSmall = raw.thumbnail_240_url || raw.thumbnail_480_url || '';
  const thumbMed = raw.thumbnail_480_url || raw.thumbnail_720_url || thumbSmall;
  const thumbLarge = raw.thumbnail_720_url || thumbMed;

  return {
    id: `dm-${raw.id}`,
    kind: 'video',
    title: decodeEntities(raw.title),
    artist: decodeEntities(raw['owner.screenname'] || 'Music Video'),
    album: 'Full Video Song',
    year: yearStr,
    releaseDate: releaseDateStr,
    duration,
    language: 'Full Video',
    artwork: {
      small: thumbSmall,
      medium: thumbMed,
      large: thumbLarge,
    },
    streams: [
      {
        quality: 'Full HD Video',
        url: `/api/music/hls-manifest?id=${encodeURIComponent(raw.id)}`,
      },
    ],
  };
}

function parseDurationLabel(label: string): number {
  const parts = label
    .trim()
    .split(':')
    .map((p) => Number(p))
    .filter((n) => Number.isFinite(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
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

function normalizePhoneticQuery(raw: string): string {
  let out = raw
    .trim()
    .replace(/([a-zA-Z])\1{2,}/g, '$1$1')
    .replace(/\s+/g, ' ');
  for (const [pattern, replacement] of PHONETIC_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  return out.trim();
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] =
        a[i - 1] === b[j - 1]
          ? prev
          : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[b.length];
}

const DEVANAGARI_CONSONANTS: Record<string, string> = {
  '\u0915': 'k', '\u0916': 'kh', '\u0917': 'g', '\u0918': 'gh', '\u0919': 'ng',
  '\u091a': 'ch', '\u091b': 'chh', '\u091c': 'j', '\u091d': 'jh', '\u091e': 'ny',
  '\u091f': 't', '\u0920': 'th', '\u0921': 'd', '\u0922': 'dh', '\u0923': 'n',
  '\u0924': 't', '\u0925': 'th', '\u0926': 'd', '\u0927': 'dh', '\u0928': 'n',
  '\u092a': 'p', '\u092b': 'ph', '\u092c': 'b', '\u092d': 'bh', '\u092e': 'm',
  '\u092f': 'y', '\u0930': 'r', '\u0932': 'l', '\u0935': 'w',
  '\u0936': 'sh', '\u0937': 'sh', '\u0938': 's', '\u0939': 'h',
  '\u0958': 'k', '\u0959': 'kh', '\u095a': 'g', '\u095b': 'z', '\u095c': 'd',
  '\u095d': 'dh', '\u095e': 'f', '\u095f': 'y',
};

const DEVANAGARI_VOWELS: Record<string, string> = {
  '\u0905': 'a', '\u0906': 'aa', '\u0907': 'i', '\u0908': 'ee', '\u0909': 'u', '\u090a': 'oo',
  '\u090f': 'e', '\u0910': 'ai', '\u0913': 'o', '\u0914': 'au',
};

const DEVANAGARI_MATRAS: Record<string, string> = {
  '\u093e': 'a', '\u093f': 'i', '\u0940': 'i', '\u0941': 'u', '\u0942': 'u',
  '\u0947': 'e', '\u0948': 'ai', '\u094b': 'o', '\u094c': 'au',
};

function devanagariToLatin(input: string): string {
  if (!/[\u0900-\u097F]/.test(input)) return input;
  let out = '';
  const chars = Array.from(input);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1] || '';
    if (DEVANAGARI_CONSONANTS[ch]) {
      out += DEVANAGARI_CONSONANTS[ch];
      if (next === '\u094d') {
        i += 1; // halant suppresses inherent vowel
      } else if (DEVANAGARI_MATRAS[next]) {
        out += DEVANAGARI_MATRAS[next];
        i += 1;
      } else if (DEVANAGARI_CONSONANTS[next] || next === '\u0902' || next === '\u0901') {
        out += 'a';
      }
      continue;
    }
    if (DEVANAGARI_VOWELS[ch]) {
      out += DEVANAGARI_VOWELS[ch];
      continue;
    }
    if (ch === '\u0902' || ch === '\u0901') {
      out += 'n';
      continue;
    }
    if (ch === '\u093c') continue; // nukta handled via precomposed or skipped
    out += ch;
  }
  return out;
}

function scoreTrackQueryMatch(track: NormalizedTrack, query: string): number {
  const norm = (s: string) =>
    normalizePhoneticQuery(
      devanagariToLatin(decodeEntities(s))
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    )
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();

  const qNorm = norm(query);
  if (!qNorm) return 0;
  const rawTokens = qNorm.split(' ').filter((w) => w.length >= 2);
  const FILLER_TOKENS = new Set(['ke', 'ka', 'ki', 'ko', 'me', 'se', 'pe', 'hai', 'ho']);
  const nonFiller = rawTokens.filter((w) => !FILLER_TOKENS.has(w));
  const qTokens = nonFiller.length > 0 ? nonFiller : rawTokens;
  if (qTokens.length === 0) return 0;

  const titleNorm = norm(track.title);
  const artistNorm = norm(track.artist);
  const albumNorm = norm(track.album);
  const titleTokens = titleNorm.split(' ').filter((w) => w.length >= 2);
  const artistTokens = artistNorm.split(' ').filter((w) => w.length >= 2);
  const hay = `${titleNorm} ${artistNorm} ${albumNorm}`;
  const hayTokens = hay.split(' ').filter((w) => w.length >= 2);

  let score = 0;
  if (titleNorm.includes(qNorm)) score += 120;
  else if (artistNorm.includes(qNorm)) score += 105;
  else if (hay.includes(qNorm)) score += 75;

  let matched = 0;
  for (const qt of qTokens) {
    const inTitle = titleTokens.includes(qt) || (qt.length >= 5 && titleNorm.includes(qt));
    if (inTitle) {
      matched += 1;
      score += 20;
      continue;
    }
    const inArtist = artistTokens.includes(qt) || (qt.length >= 5 && artistNorm.includes(qt));
    if (inArtist) {
      matched += 1;
      score += 18;
      continue;
    }
    const inHay = hayTokens.includes(qt) || (qt.length >= 5 && hay.includes(qt));
    if (inHay) {
      matched += 1;
      score += 14;
      continue;
    }
    const maxDist = qt.length >= 6 ? 2 : 1;
    if (
      hayTokens.some(
        (ht) =>
          Math.abs(ht.length - qt.length) <= maxDist &&
          editDistance(qt, ht) <= maxDist
      )
    ) {
      matched += 0.85;
      score += 11;
    }
  }

  const coverage = matched / qTokens.length;
  score += Math.round(coverage * 60);
  if (qTokens.length >= 2 && coverage < 0.4) {
    score -= 35;
  }

  const isSaavnAudio = track.kind === 'audio' && !track.id.startsWith('audius-');
  if (
    isSaavnAudio &&
    qTokens[0].length >= 5 &&
    (titleNorm === qTokens[0] || titleNorm.startsWith(`${qTokens[0]} `))
  ) {
    score += 42;
  }

  if (coverage >= 0.5) {
    if (isSaavnAudio) {
      score += 48;
    } else if (track.id.startsWith('audius-')) {
      score += 2;
    }
  }
  return score;
}

async function fetchYouTubeSuggest(query: string): Promise<string[]> {
  const clean = query.trim();
  if (!clean) return [];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2200);
  try {
    const res = await fetch(
      `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(
        clean
      )}`,
      {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      }
    );
    clearTimeout(timeout);
    if (!res.ok) return [];
    const data = (await res.json()) as [string, string[]];
    return Array.isArray(data?.[1]) ? data[1].slice(0, 5) : [];
  } catch {
    clearTimeout(timeout);
    return [];
  }
}

async function fetchVideosFromYouTube(
  query: string,
  limit = 16
): Promise<{ videos: NormalizedTrack[]; correctedQuery?: string }> {
  const clean = query.trim();
  if (!clean) return { videos: [] };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(clean)}`,
      {
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Accept-Language': 'en-IN,en;q=0.9,hi;q=0.8',
        },
      }
    );
    clearTimeout(timeout);
    if (!res.ok) return { videos: [] };
    const html = await res.text();
    const match = html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
    if (!match) return { videos: [] };
    const data = JSON.parse(match[1]) as {
      contents?: {
        twoColumnSearchResultsRenderer?: {
          primaryContents?: {
            sectionListRenderer?: {
              contents?: Array<{
                itemSectionRenderer?: {
                  contents?: Array<{
                    showingResultsForRenderer?: {
                      correctedQuery?: { runs?: Array<{ text?: string }> };
                    };
                    didYouMeanRenderer?: {
                      correctedQuery?: { runs?: Array<{ text?: string }> };
                    };
                    videoRenderer?: {
                      videoId?: string;
                      title?: { runs?: Array<{ text?: string }> };
                      ownerText?: { runs?: Array<{ text?: string }> };
                      lengthText?: { simpleText?: string };
                      publishedTimeText?: { simpleText?: string };
                      thumbnail?: { thumbnails?: Array<{ url?: string }> };
                    };
                  }>;
                };
              }>;
            };
          };
        };
      };
    };

    const sections =
      data?.contents?.twoColumnSearchResultsRenderer?.primaryContents
        ?.sectionListRenderer?.contents || [];
    let correctedQuery: string | undefined;
    const videos: NormalizedTrack[] = [];
    const seen = new Set<string>();

    for (const sec of sections) {
      for (const item of sec?.itemSectionRenderer?.contents || []) {
        if (!correctedQuery && item.showingResultsForRenderer?.correctedQuery?.runs) {
          correctedQuery = item.showingResultsForRenderer.correctedQuery.runs
            .map((r) => r.text || '')
            .join('')
            .trim();
        }
        if (!correctedQuery && item.didYouMeanRenderer?.correctedQuery?.runs) {
          correctedQuery = item.didYouMeanRenderer.correctedQuery.runs
            .map((r) => r.text || '')
            .join('')
            .trim();
        }

        const v = item.videoRenderer;
        if (!v?.videoId || seen.has(v.videoId)) continue;
        const rawTitle = (v.title?.runs || []).map((r) => r.text || '').join('').trim();
        const durLabel = v.lengthText?.simpleText || '';
        const duration = durLabel ? parseDurationLabel(durLabel) : 0;
        // Strictly full-length videos (60s to 15m), never 30s clips or hour-long streams
        if (!rawTitle || duration < 60 || duration > 900) continue;
        if (DM_NOISE_RE.test(rawTitle)) continue;

        seen.add(v.videoId);
        const channel =
          (v.ownerText?.runs || []).map((r) => r.text || '').join('').trim() ||
          'Music Channel';
        const thumbs = v.thumbnail?.thumbnails || [];
        const thumbSmall = thumbs[0]?.url || `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`;
        const thumbLarge =
          thumbs[thumbs.length - 1]?.url ||
          `https://i.ytimg.com/vi/${v.videoId}/hq720.jpg`;

        videos.push({
          id: `yt-${v.videoId}`,
          kind: 'video',
          title: decodeEntities(rawTitle),
          artist: decodeEntities(channel),
          album: 'YouTube Music & Video',
          year: '',
          releaseDate: v.publishedTimeText?.simpleText || 'Full Video',
          duration,
          language: 'Full Video',
          artwork: {
            small: thumbSmall,
            medium: thumbLarge,
            large: thumbLarge,
          },
          streams: [{ quality: 'YouTube HD', url: `yt://${v.videoId}` }],
        });
        if (videos.length >= limit) break;
      }
      if (videos.length >= limit) break;
    }

    return { videos, correctedQuery };
  } catch {
    clearTimeout(timeout);
    return { videos: [] };
  }
}

async function fetchSongsFromAudius(
  query: string,
  limit = 8
): Promise<NormalizedTrack[]> {
  const clean = query.trim();
  if (!clean) return [];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(
      `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(
        clean
      )}&app_name=Swara`,
      { signal: controller.signal }
    );
    clearTimeout(timeout);
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: Array<{
        id?: string;
        title?: string;
        duration?: number;
        genre?: string;
        release_date?: string;
        user?: { name?: string };
        artwork?: { '150x150'?: string; '480x480'?: string; '1000x1000'?: string };
      }>;
    };
    const out: NormalizedTrack[] = [];
    for (const item of json.data || []) {
      if (!item.id || !item.title || !item.duration || item.duration < 45) continue;
      const yearStr = item.release_date ? item.release_date.slice(0, 4) : '';
      out.push({
        id: `audius-${item.id}`,
        kind: 'audio',
        title: decodeEntities(item.title),
        artist: decodeEntities(item.user?.name || 'Independent Artist'),
        album: item.genre || 'Audius Single',
        year: yearStr,
        releaseDate: formatLaunchDate(item.release_date, yearStr),
        duration: Math.round(item.duration),
        language: item.genre || 'Music',
        artwork: {
          small: item.artwork?.['150x150'] || '',
          medium: item.artwork?.['480x480'] || item.artwork?.['150x150'] || '',
          large: item.artwork?.['1000x1000'] || item.artwork?.['480x480'] || '',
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
    clearTimeout(timeout);
    return [];
  }
}

async function fetchFullVideosFromDailymotion(
  query: string,
  limit = 16
): Promise<NormalizedTrack[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2800);
  try {
    const fetchLimit = Math.min(30, Math.max(12, limit * 2));
    const url = `https://api.dailymotion.com/videos?search=${encodeURIComponent(
      cleanQuery
    )}&fields=id,title,duration,owner.screenname,thumbnail_720_url,thumbnail_480_url,thumbnail_240_url,created_time,language&limit=${fetchLimit}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'SwaraMusicPlayer/1.0' },
    });
    clearTimeout(timeout);
    if (!res.ok) return [];
    const json = (await res.json()) as { list?: RawDailymotionVideo[] };
    const normalized = (json.list || [])
      .map(normalizeDailymotionVideo)
      .filter((t): t is NormalizedTrack => t !== null);
    return normalized.slice(0, limit);
  } catch {
    clearTimeout(timeout);
    return [];
  }
}

const dmHlsCache = new Map<string, { mediaUrl: string; expiresAt: number }>();

async function resolveDailymotionVariantUrl(
  dmId: string,
  preference: 'highest' | 'lowest' = 'highest'
): Promise<string | null> {
  const cacheKey = `${dmId}:${preference}`;
  const cached = dmHlsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.mediaUrl;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const metaRes = await fetch(
      `https://www.dailymotion.com/player/metadata/video/${encodeURIComponent(dmId)}`,
      {
        signal: controller.signal,
        headers: { 'User-Agent': 'SwaraMusicPlayer/1.0' },
      }
    );
    clearTimeout(timeout);
    if (!metaRes.ok) return null;
    const meta = (await metaRes.json()) as {
      qualities?: Record<string, Array<{ type?: string; url?: string }>>;
    };
    const masterUrl =
      meta.qualities?.auto?.find((q) => q.url)?.url ||
      Object.values(meta.qualities || {})
        .flat()
        .find((q) => q.url)?.url;
    if (!masterUrl) return null;

    const masterRes = await fetch(masterUrl, {
      headers: { 'User-Agent': 'SwaraMusicPlayer/1.0' },
    });
    if (!masterRes.ok) return null;
    const masterText = await masterRes.text();

    const lines = masterText.split(/\r?\n/).map((l) => l.trim());
    let chosenUrl: string | null = null;
    let bestBw = preference === 'highest' ? -1 : Number.MAX_SAFE_INTEGER;
    let pendingBw = 0;

    for (const line of lines) {
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
        pendingBw = bwMatch ? Number(bwMatch[1]) : 0;
      } else if (line && !line.startsWith('#')) {
        const absUrl = new URL(line, masterUrl).toString();
        if (preference === 'highest') {
          if (pendingBw >= bestBw) {
            bestBw = pendingBw;
            chosenUrl = absUrl;
          }
        } else {
          if (pendingBw > 0 ? pendingBw < bestBw : chosenUrl === null) {
            bestBw = pendingBw || bestBw;
            chosenUrl = absUrl;
          }
        }
        pendingBw = 0;
      }
    }

    const finalMediaUrl = chosenUrl || masterUrl;
    dmHlsCache.set(cacheKey, {
      mediaUrl: finalMediaUrl,
      expiresAt: Date.now() + 8 * 60 * 1000,
    });
    return finalMediaUrl;
  } catch {
    clearTimeout(timeout);
    return null;
  }
}

function dedupeTracks(
  tracks: NormalizedTrack[],
  excludeIds = new Set<string>()
): NormalizedTrack[] {
  const seen = new Set<string>(excludeIds);
  const out: NormalizedTrack[] = [];
  for (const t of tracks) {
    if (!seen.has(t.id)) {
      seen.add(t.id);
      out.push(t);
    }
  }
  return out;
}

interface DiscoverCache {
  expiresAt: number;
  payload: {
    shelves: Array<{
      id: string;
      title: string;
      subtitle: string;
      eraLabel: string;
      query: string;
      kind: 'audio' | 'video';
      tracks: NormalizedTrack[];
    }>;
    playlists: Array<NonNullable<ReturnType<typeof normalizePlaylist>>>;
    albums: Array<NonNullable<ReturnType<typeof normalizeAlbum>>>;
    artists: Array<NonNullable<ReturnType<typeof normalizeArtist>>>;
    bhojpuriArtists: Array<NonNullable<ReturnType<typeof normalizeArtist>>>;
  };
}

let discoverCache: DiscoverCache | null = null;

const DISCOVER_SEEDS = [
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

async function createServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/music/search', async (req, res) => {
    const query = String(req.query.query || '').trim();
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(40, Math.max(1, Number(req.query.limit) || 24));

    if (!query) {
      return res.status(400).json({ error: 'Search query is required.' });
    }

    const searchCacheKey = `${query.toLowerCase()}|p${page}|l${limit}`;
    const cachedSearch = getCachedEntry(searchRouteCache, searchCacheKey);
    if (cachedSearch) {
      return res.json(cachedSearch);
    }

    try {
      const phoneticQuery = normalizePhoneticQuery(query);
      const [
        rawAudioTracks,
        ytResult,
        ytSuggests,
        dmVideoTracks,
        audiusTracks,
        albumData,
        playlistData,
        artistData,
      ] = await Promise.all([
        fetchSongsFromUpstream(query, page, limit).catch(() => [] as NormalizedTrack[]),
        fetchVideosFromYouTube(query, 14).catch(() => ({
          videos: [] as NormalizedTrack[],
          correctedQuery: undefined,
        })),
        fetchYouTubeSuggest(query).catch(() => [] as string[]),
        fetchFullVideosFromDailymotion(`${phoneticQuery} video song`, 10).catch(
          () => [] as NormalizedTrack[]
        ),
        fetchSongsFromAudius(phoneticQuery, 6).catch(() => [] as NormalizedTrack[]),
        fetchSaavnJson<{ results?: RawSaavnAlbum[] }>(
          `/search/albums?query=${encodeURIComponent(phoneticQuery)}&limit=12`
        ).catch(() => null),
        fetchSaavnJson<{ results?: RawSaavnPlaylist[] }>(
          `/search/playlists?query=${encodeURIComponent(phoneticQuery)}&limit=10`
        ).catch(() => null),
        fetchSaavnJson<{ results?: RawSaavnArtist[] }>(
          `/search/artists?query=${encodeURIComponent(phoneticQuery)}&limit=8`
        ).catch(() => null),
      ]);

      // Typo-tolerant fallback: only do extra upstream fetch when primary Saavn tracks are scarce (< 5)
      const correctedCandidate =
        ytResult.correctedQuery ||
        (ytSuggests[0] &&
        ytSuggests[0].toLowerCase() !== query.toLowerCase()
          ? ytSuggests[0]
          : phoneticQuery !== query
            ? phoneticQuery
            : '');

      let extraAudio: NormalizedTrack[] = [];
      let extraAlbums: RawSaavnAlbum[] = [];
      let extraArtists: RawSaavnArtist[] = [];
      if (
        rawAudioTracks.length < 5 &&
        correctedCandidate &&
        correctedCandidate.toLowerCase() !== query.toLowerCase()
      ) {
        const [corrSongs, corrAlb, corrArt] = await Promise.all([
          fetchSongsFromUpstream(correctedCandidate, 1, limit).catch(
            () => [] as NormalizedTrack[]
          ),
          fetchSaavnJson<{ results?: RawSaavnAlbum[] }>(
            `/search/albums?query=${encodeURIComponent(correctedCandidate)}&limit=8`
          ).catch(() => null),
          fetchSaavnJson<{ results?: RawSaavnArtist[] }>(
            `/search/artists?query=${encodeURIComponent(correctedCandidate)}&limit=6`
          ).catch(() => null),
        ]);
        extraAudio = corrSongs;
        extraAlbums = corrAlb?.results || [];
        extraArtists = corrArt?.results || [];
      }

      const combinedSaavn = dedupeTracks([...rawAudioTracks, ...extraAudio, ...audiusTracks]);
      const effectiveQuery = correctedCandidate || phoneticQuery || query;
      const scoredAudioEntries = combinedSaavn
        .map((t) => ({ track: t, score: scoreTrackQueryMatch(t, effectiveQuery) }))
        .sort((a, b) => b.score - a.score);
      const scoredAudio = scoredAudioEntries.map((x) => x.track);

      // Include YouTube tracks in Songs list — prioritize them when Saavn lacks an exact match
      // (e.g., YT-only songs like "Dilwa Tode Ke - Chand Jee")
      const topScore = scoredAudioEntries[0]?.score ?? 0;
      const ytScoredEntries = ytResult.videos.map((v, idx) => {
        const base = scoreTrackQueryMatch(v, effectiveQuery);
        const rankBoost = base >= 50 && idx < 3 ? (3 - idx) * 14 : 0;
        return { track: v, score: base + rankBoost };
      });

      const matchingYtEntries = ytScoredEntries
        .filter((x) => x.score >= 75)
        .sort((a, b) => b.score - a.score)
        .slice(0, 6);

      // Always allow strongly matching YT songs to compete by relevance score if Saavn doesn't have an exact title match
      let finalTracks: NormalizedTrack[];
      if (scoredAudio.length < 4 || topScore < 200) {
        const merged = [...scoredAudioEntries, ...matchingYtEntries].sort(
          (a, b) => b.score - a.score
        );
        finalTracks = dedupeTracks(merged.map((x) => x.track));
      } else {
        const highYt = matchingYtEntries
          .filter((x) => x.score >= 140)
          .slice(0, 4)
          .map((x) => x.track);
        finalTracks = dedupeTracks([...scoredAudio, ...highYt]);
      }

      // Strictly full-length music videos only (YouTube + Dailymotion, zero 30-second clips) ranked by relevance
      const musicCue = /\b(song|video|official|music|4k|hd|lyric|bhojpuri|gaana|geet|t-series|saregama|zee music)\b/i;
      const videoTracks = dedupeTracks([...ytResult.videos, ...dmVideoTracks])
        .map((v, idx) => {
          const base = scoreTrackQueryMatch(v, effectiveQuery);
          const cueBonus = musicCue.test(v.title) || musicCue.test(v.artist) ? 16 : 0;
          const ytOrderBonus = v.id.startsWith('yt-') && idx < 4 ? (4 - idx) * 6 : 0;
          return { v, s: base + cueBonus + ytOrderBonus };
        })
        .sort((a, b) => b.s - a.s)
        .map((x) => x.v);

      const albums = [...(albumData?.results || []), ...extraAlbums]
        .map(normalizeAlbum)
        .filter(
          (a, idx, arr): a is NonNullable<typeof a> =>
            a !== null && arr.findIndex((x) => x?.id === a.id) === idx
        );

      const playlists = (playlistData?.results || [])
        .map(normalizePlaylist)
        .filter((p): p is NonNullable<typeof p> => p !== null);

      const artists = [...(artistData?.results || []), ...extraArtists]
        .map(normalizeArtist)
        .filter(
          (a, idx, arr): a is NonNullable<typeof a> =>
            a !== null && arr.findIndex((x) => x?.id === a.id) === idx
        );

      // Build "Milte Julte" (similar/related) songs
      const seenIds = new Set(finalTracks.map((t) => t.id));
      let similar: NormalizedTrack[] = [];

      const seedTrack = scoredAudio[0] || finalTracks[0];
      const seedTerms: string[] = [];

      if (seedTrack) {
        const firstArtist = seedTrack.artist.split(',')[0].trim();
        if (firstArtist && firstArtist.toLowerCase() !== query.toLowerCase()) {
          seedTerms.push(firstArtist);
        }
        if (
          seedTrack.album &&
          seedTrack.album !== 'Single' &&
          seedTrack.album !== 'YouTube Music & Video' &&
          seedTrack.album !== seedTrack.title
        ) {
          seedTerms.push(seedTrack.album);
        }
      }

      const words = effectiveQuery.split(/\s+/).filter((w) => w.length >= 3);
      if (words.length > 1) {
        seedTerms.push(words[0]);
      } else if (finalTracks.length < 6 && words.length === 1) {
        seedTerms.push(`${words[0]} song`);
      }

      if (seedTerms.length > 0 && finalTracks.length < 18) {
        const similarBatches = await Promise.all(
          seedTerms
            .slice(0, 1)
            .map((term) =>
              fetchSongsFromUpstream(term, 1, 12).catch(() => [] as NormalizedTrack[])
            )
        );
        similar = dedupeTracks(similarBatches.flat(), seenIds).slice(0, 16);
      } else if (finalTracks.length > 8) {
        similar = finalTracks.slice(8, 20);
      }

      const payload = {
        query,
        correctedQuery:
          correctedCandidate &&
          correctedCandidate.toLowerCase() !== query.toLowerCase()
            ? correctedCandidate
            : undefined,
        page,
        tracks: finalTracks,
        videos: videoTracks,
        similar,
        albums,
        playlists,
        artists,
      };
      if (finalTracks.length > 0 || videoTracks.length > 0) {
        setCachedEntry(searchRouteCache, searchCacheKey, payload, 4 * 60 * 1000, 150);
      }
      res.json(payload);
    } catch (error) {
      console.error('Search error:', error);
      res.status(502).json({
        error: 'Could not reach the music catalog right now. Please try again.',
      });
    }
  });

  app.get('/api/music/album', async (req, res) => {
    const id = String(req.query.id || '').trim();
    if (!id) return res.status(400).json({ error: 'Album id is required.' });

    const data = await fetchSaavnJson<RawSaavnAlbum>(`/albums?id=${encodeURIComponent(id)}`);
    if (!data) {
      return res.status(404).json({ error: 'Album not found.' });
    }

    const albumMeta = normalizeAlbum(data);
    const tracks = (data.songs || [])
      .map(normalizeSong)
      .filter((t): t is NormalizedTrack => t !== null);

    res.json({
      type: 'album',
      id,
      title: albumMeta?.title || 'Album',
      subtitle: albumMeta?.artist || '',
      meta: [
        albumMeta?.year ? `Launched ${albumMeta.year}` : '',
        albumMeta?.language || '',
        `${tracks.length} tracks`,
      ]
        .filter(Boolean)
        .join(' · '),
      artwork: albumMeta?.artwork.large || albumMeta?.artwork.medium || '',
      tracks,
    });
  });

  app.get('/api/music/playlist', async (req, res) => {
    const id = String(req.query.id || '').trim();
    if (!id) return res.status(400).json({ error: 'Playlist id is required.' });

    const data = await fetchSaavnJson<RawSaavnPlaylist>(
      `/playlists?id=${encodeURIComponent(id)}&limit=40`
    );
    if (!data) {
      return res.status(404).json({ error: 'Playlist not found.' });
    }

    const plMeta = normalizePlaylist(data);
    const tracks = (data.songs || [])
      .map(normalizeSong)
      .filter((t): t is NormalizedTrack => t !== null);

    res.json({
      type: 'playlist',
      id,
      title: plMeta?.title || 'Playlist',
      subtitle: plMeta?.subtitle || 'Curated Non-Stop Playlist',
      meta: [plMeta?.language || '', `${tracks.length} tracks`]
        .filter(Boolean)
        .join(' · '),
      artwork: plMeta?.artwork.large || plMeta?.artwork.medium || '',
      tracks,
    });
  });

  app.get('/api/music/artist', async (req, res) => {
    const id = String(req.query.id || '').trim();
    const name = String(req.query.name || '').trim();

    if (!id && !name) {
      return res.status(400).json({ error: 'Artist id or name is required.' });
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

    let artistDetail: RawArtistDetail | null = null;
    if (id) {
      artistDetail = await fetchSaavnJson<RawArtistDetail>(
        `/artists/${encodeURIComponent(id)}`
      );
    }

    const artistName = decodeEntities(artistDetail?.name || name || 'Artist');
    let tracks = (artistDetail?.topSongs || [])
      .map(normalizeSong)
      .filter((t): t is NormalizedTrack => t !== null);

    if (tracks.length < 8) {
      const more = await fetchSongsFromUpstream(artistName, 1, 24).catch(
        () => [] as NormalizedTrack[]
      );
      tracks = dedupeTracks([...tracks, ...more]);
    }

    const albums = (artistDetail?.topAlbums || [])
      .map(normalizeAlbum)
      .filter((a): a is NonNullable<typeof a> => a !== null);

    const art = pickImages(artistDetail?.image);
    const fans = artistDetail?.followerCount
      ? `${(artistDetail.followerCount / 1_000_000).toFixed(1)}M listeners`
      : '';

    res.json({
      type: 'artist',
      id: artistDetail?.id || id || artistName,
      title: artistName,
      subtitle: 'Singer Discography · Top Tracks & Albums',
      meta: [
        artistDetail?.dominantLanguage
          ? artistDetail.dominantLanguage.charAt(0).toUpperCase() +
            artistDetail.dominantLanguage.slice(1)
          : '',
        fans,
        `${tracks.length} songs`,
      ]
        .filter(Boolean)
        .join(' · '),
      artwork: art.large || art.medium || tracks[0]?.artwork.large || '',
      tracks,
      albums,
    });
  });

  app.get('/api/music/videos', async (req, res) => {
    const rawQuery = String(req.query.query || 'bollywood full video song').trim();
    const query = normalizePhoneticQuery(rawQuery) || rawQuery;
    const limit = Math.min(30, Math.max(1, Number(req.query.limit) || 20));
    try {
      const [ytRes, dmVideos] = await Promise.all([
        fetchVideosFromYouTube(`${query} official video song`, limit).catch(() => ({
          videos: [] as NormalizedTrack[],
        })),
        fetchFullVideosFromDailymotion(`${query} video song`, Math.ceil(limit / 2)).catch(
          () => [] as NormalizedTrack[]
        ),
      ]);
      // Interleave YouTube & Dailymotion full-length videos (never 30s previews)
      const videos = dedupeTracks([...ytRes.videos, ...dmVideos]).slice(0, limit);
      res.json({ query: rawQuery, videos });
    } catch {
      res.status(502).json({ error: 'Could not load music videos.' });
    }
  });

  app.get('/api/music/yt-search', async (req, res) => {
    const rawQuery = String(req.query.query || req.query.q || 'hindi video songs hits').trim();
    const query = normalizePhoneticQuery(rawQuery) || rawQuery;
    const limit = Math.min(30, Math.max(1, Number(req.query.limit) || 24));
    const ytCacheKey = `${rawQuery.toLowerCase()}|${limit}`;
    const cachedYt = getCachedEntry(ytSearchRouteCache, ytCacheKey);
    if (cachedYt) {
      return res.json(cachedYt);
    }

    try {
      const ytRes = await fetchVideosFromYouTube(query, limit).catch(() => ({
        videos: [] as NormalizedTrack[],
        correctedQuery: undefined,
      }));
      let videos = ytRes.videos;
      if (videos.length < 4) {
        const dmBackup = await fetchFullVideosFromDailymotion(
          `${query} video song`,
          limit - videos.length
        ).catch(() => [] as NormalizedTrack[]);
        videos = dedupeTracks([...videos, ...dmBackup]);
      }
      const payload = {
        query: rawQuery,
        correctedQuery: ytRes.correctedQuery,
        videos: videos.slice(0, limit),
      };
      if (payload.videos.length > 0) {
        setCachedEntry(ytSearchRouteCache, ytCacheKey, payload, 5 * 60 * 1000, 150);
      }
      res.json(payload);
    } catch {
      res.status(502).json({ error: 'Could not load YouTube feed.' });
    }
  });

  app.get('/api/music/hls-manifest', async (req, res) => {
    const dmId = String(req.query.id || '').trim();
    if (!dmId || !/^[a-zA-Z0-9_-]+$/.test(dmId)) {
      return res.status(400).send('Invalid video id.');
    }

    try {
      const mediaUrl = await resolveDailymotionVariantUrl(dmId);
      if (!mediaUrl) {
        return res.status(404).send('Video stream not available.');
      }

      const m3u8Res = await fetch(mediaUrl, {
        headers: { 'User-Agent': 'SwaraMusicPlayer/1.0' },
      });
      if (!m3u8Res.ok) {
        return res.status(502).send('Could not fetch HLS manifest.');
      }
      const m3u8Text = await m3u8Res.text();

      const rewritten = m3u8Text
        .split(/\r?\n/)
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/g, (_m, uri) => {
              const abs = new URL(uri, mediaUrl).toString();
              return `URI="/api/music/hls-seg?url=${encodeURIComponent(abs)}"`;
            });
          }
          const abs = new URL(trimmed, mediaUrl).toString();
          return `/api/music/hls-seg?url=${encodeURIComponent(abs)}`;
        })
        .join('\n');

      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(rewritten);
    } catch {
      res.status(502).send('HLS manifest error.');
    }
  });

  app.get('/api/music/hls-seg', async (req, res) => {
    const rawUrl = String(req.query.url || '').trim();
    if (!rawUrl) return res.status(400).end();

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).end();
    }

    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== 'https:' ||
      (!host.endsWith('.dmcdn.net') && !host.endsWith('.dailymotion.com'))
    ) {
      return res.status(403).end();
    }

    try {
      const upstream = await fetch(parsed.toString(), {
        headers: { 'User-Agent': 'SwaraMusicPlayer/1.0' },
      });
      if (!upstream.ok || !upstream.body) {
        return res.status(502).end();
      }
      res.setHeader(
        'Content-Type',
        upstream.headers.get('content-type') || 'video/mp2t'
      );
      res.setHeader('Cache-Control', 'public, max-age=3600');
      const len = upstream.headers.get('content-length');
      if (len) res.setHeader('Content-Length', len);
      const nodeStream = Readable.fromWeb(
        upstream.body as unknown as import('stream/web').ReadableStream
      );
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
      });
      nodeStream.pipe(res);
    } catch {
      if (!res.headersSent) res.status(502).end();
    }
  });

  const dmAudioCache = new Map<string, Promise<string | null>>();

  async function ensureDailymotionM4aFile(dmId: string): Promise<string | null> {
    const outPath = path.join(os.tmpdir(), `swara-dm-${dmId}.m4a`);
    try {
      const st = await fs.promises.stat(outPath);
      if (st.size > 4096) return outPath;
    } catch {
      // not cached yet
    }

    const existing = dmAudioCache.get(dmId);
    if (existing) return existing;

    const job = (async (): Promise<string | null> => {
      try {
        const mediaUrl = await resolveDailymotionVariantUrl(dmId, 'lowest');
        if (!mediaUrl) return null;
        const tmpPath = `${outPath}.part-${Date.now()}`;
        const ok = await new Promise<boolean>((resolve) => {
          const ff = spawn('ffmpeg', [
            '-y',
            '-loglevel',
            'error',
            '-i',
            mediaUrl,
            '-vn',
            '-c:a',
            'copy',
            '-bsf:a',
            'aac_adtstoasc',
            '-movflags',
            '+faststart',
            '-f',
            'mp4',
            tmpPath,
          ]);
          const killTimer = setTimeout(() => {
            if (!ff.killed) ff.kill('SIGKILL');
            resolve(false);
          }, 25000);
          ff.on('exit', (code) => {
            clearTimeout(killTimer);
            resolve(code === 0);
          });
          ff.on('error', () => {
            clearTimeout(killTimer);
            resolve(false);
          });
        });

        if (ok) {
          await fs.promises.rename(tmpPath, outPath).catch(() => {});
          const st = await fs.promises.stat(outPath).catch(() => null);
          if (st && st.size > 4096) {
            setTimeout(() => {
              fs.promises.unlink(outPath).catch(() => {});
              dmAudioCache.delete(dmId);
            }, 15 * 60 * 1000);
            return outPath;
          }
        }
        await fs.promises.unlink(tmpPath).catch(() => {});
        return null;
      } catch {
        return null;
      }
    })();

    dmAudioCache.set(dmId, job);
    const resPath = await job;
    if (!resPath) dmAudioCache.delete(dmId);
    return resPath;
  }

  const ytAudioStreamCache = new Map<
    string,
    { url: string; mimeType: string; expiresAt: number }
  >();
  let ytInnertubeBlockedUntil = 0;

  async function resolveYouTubeAudioStream(
    ytId: string
  ): Promise<{ url: string; mimeType: string } | null> {
    const cached = ytAudioStreamCache.get(ytId);
    if (cached && cached.expiresAt > Date.now()) {
      return { url: cached.url, mimeType: cached.mimeType };
    }
    if (Date.now() < ytInnertubeBlockedUntil) {
      return null;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    try {
      const r = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent':
            'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'ANDROID_VR',
              clientVersion: '1.60.19',
              deviceMake: 'Oculus',
              deviceModel: 'Quest 3',
              osName: 'Android',
              osVersion: '12L',
              hl: 'en',
              gl: 'IN',
            },
          },
          videoId: ytId,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      });
      clearTimeout(timeout);
      if (!r.ok) {
        if (r.status === 400 || r.status === 403 || r.status === 429) {
          ytInnertubeBlockedUntil = Date.now() + 5 * 60 * 1000;
        }
        return null;
      }

      const data = (await r.json()) as {
        playabilityStatus?: { status?: string };
        streamingData?: {
          adaptiveFormats?: Array<{
            url?: string;
            mimeType?: string;
            bitrate?: number;
          }>;
        };
      };
      if (data?.playabilityStatus?.status !== 'OK') {
        if (data?.playabilityStatus?.status === 'LOGIN_REQUIRED') {
          ytInnertubeBlockedUntil = Date.now() + 5 * 60 * 1000;
        }
        return null;
      }

      const audioFmts = (data.streamingData?.adaptiveFormats || []).filter(
        (f) => f.url && (f.mimeType || '').startsWith('audio/')
      );
      if (audioFmts.length === 0) return null;

      // Prefer audio/mp4 (AAC) for broad mobile Chrome & iOS Safari compatibility
      const mp4Fmts = audioFmts
        .filter((f) => (f.mimeType || '').includes('audio/mp4'))
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const chosen = mp4Fmts[0] || audioFmts.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
      if (!chosen?.url) return null;

      const cleanMime = (chosen.mimeType || 'audio/mp4').split(';')[0].trim() || 'audio/mp4';
      ytAudioStreamCache.set(ytId, {
        url: chosen.url,
        mimeType: cleanMime,
        expiresAt: Date.now() + 25 * 60 * 1000,
      });
      return { url: chosen.url, mimeType: cleanMime };
    } catch {
      clearTimeout(timeout);
      return null;
    }
  }

  app.get('/api/music/yt-audio', async (req, res) => {
    const ytId = String(req.query.id || '').trim();
    if (!ytId || !/^[a-zA-Z0-9_-]{8,16}$/.test(ytId)) {
      return res.status(400).send('Invalid video id.');
    }

    try {
      const resolved = await resolveYouTubeAudioStream(ytId);
      if (!resolved) {
        return res.status(404).send('Direct audio stream unavailable.');
      }

      const headers: Record<string, string> = {
        'User-Agent':
          'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
      };
      if (typeof req.headers.range === 'string') {
        headers.Range = req.headers.range;
      }

      const upstream = await fetch(resolved.url, { headers });
      if (!upstream.ok || !upstream.body) {
        return res.status(502).send('Upstream audio stream failed.');
      }

      res.status(upstream.status);
      res.setHeader(
        'Content-Type',
        upstream.headers.get('content-type') || resolved.mimeType || 'audio/mp4'
      );
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'public, max-age=1800');
      const len = upstream.headers.get('content-length');
      if (len) res.setHeader('Content-Length', len);
      const cr = upstream.headers.get('content-range');
      if (cr) res.setHeader('Content-Range', cr);

      const nodeStream = Readable.fromWeb(
        upstream.body as unknown as import('stream/web').ReadableStream
      );
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
      });
      res.on('close', () => {
        nodeStream.destroy();
      });
      nodeStream.pipe(res);
    } catch {
      if (!res.headersSent) res.status(502).send('YouTube audio proxy failed.');
    }
  });

  app.get('/api/music/hls-audio', async (req, res) => {
    const dmId = String(req.query.id || '').trim();
    if (!dmId || !/^[a-zA-Z0-9_-]+$/.test(dmId)) {
      return res.status(400).send('Invalid video id.');
    }

    const rawStart = Number(req.query.start || 0);
    const startSec =
      Number.isFinite(rawStart) && rawStart > 0 ? Math.min(7200, Math.floor(rawStart)) : 0;

    try {
      // Serve cached faststart M4A with full Range 206 immediately if already warmed
      if (startSec === 0) {
        const outPath = path.join(os.tmpdir(), `swara-dm-${dmId}.m4a`);
        const stat = await fs.promises.stat(outPath).catch(() => null);
        if (stat && stat.size > 4096) {
          const total = stat.size;
          const rangeHeader = req.headers.range;
          res.setHeader('Content-Type', 'audio/mp4');
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Cache-Control', 'public, max-age=900');

          if (typeof rangeHeader === 'string') {
            const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
            if (match) {
              const start = match[1] ? Number(match[1]) : 0;
              const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
              if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start < total) {
                res.status(206);
                res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
                res.setHeader('Content-Length', String(end - start + 1));
                const stream = fs.createReadStream(outPath, { start, end });
                res.on('close', () => stream.destroy());
                stream.pipe(res);
                return;
              }
            }
          }

          res.setHeader('Content-Length', String(total));
          const stream = fs.createReadStream(outPath);
          res.on('close', () => stream.destroy());
          stream.pipe(res);
          return;
        }
        // Warm rangeable cache in background without delaying instant first-byte playback
        void ensureDailymotionM4aFile(dmId);
      }

      const mediaUrl = await resolveDailymotionVariantUrl(dmId, 'lowest');
      if (!mediaUrl) {
        return res.status(404).send('Audio stream not available.');
      }

      res.setHeader('Content-Type', 'audio/mp4');
      res.setHeader('Cache-Control', 'no-store');

      const ffArgs = [
        '-y',
        '-loglevel',
        'error',
        '-analyzeduration',
        '600000',
        '-probesize',
        '300000',
        ...(startSec > 0 ? ['-ss', String(startSec)] : []),
        '-i',
        mediaUrl,
        '-vn',
        '-c:a',
        'copy',
        '-bsf:a',
        'aac_adtstoasc',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof',
        '-f',
        'mp4',
        'pipe:1',
      ];

      const ff = spawn('ffmpeg', ffArgs);
      ff.stdout.pipe(res);

      const cleanup = () => {
        if (!ff.killed) ff.kill('SIGKILL');
      };

      ff.on('error', () => {
        if (!res.headersSent) res.status(500).end();
      });
      res.on('close', cleanup);
      req.on('close', cleanup);
    } catch {
      if (!res.headersSent) res.status(502).send('Audio stream extraction failed.');
    }
  });

  app.get('/api/music/resolve-link', async (req, res) => {
    const rawUrl = String(req.query.url || '').trim();
    if (!rawUrl) {
      return res.status(400).json({ error: 'Link is required.' });
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
    } catch {
      return res.status(400).json({ error: 'Invalid link format.' });
    }

    const host = parsed.hostname.toLowerCase();

    const extractYtVideoId = (u: URL): string => {
      if (u.hostname.toLowerCase().includes('youtu.be')) {
        return u.pathname.replace(/^\/+/, '').split('/')[0] || '';
      }
      if (u.searchParams.get('v')) return u.searchParams.get('v') || '';
      const segs = u.pathname.split('/').filter(Boolean);
      const markerIdx = segs.findIndex((s) => s === 'shorts' || s === 'embed' || s === 'live');
      if (markerIdx !== -1 && segs[markerIdx + 1]) return segs[markerIdx + 1];
      return '';
    };

    try {
      // 1. YouTube Playlist or Video Link
      if (
        host.includes('youtube.com') ||
        host.includes('youtu.be') ||
        host.includes('music.youtube.com')
      ) {
        const listId = parsed.searchParams.get('list') || '';
        const videoId = extractYtVideoId(parsed);

        const items: NormalizedTrack[] = [];
        let plTitle = 'Imported YouTube Playlist';

        if (listId && (/^[a-zA-Z0-9_-]{8,}$/.test(listId))) {
          try {
            const feedRes = await fetch(
              `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(listId)}`,
              { headers: { 'User-Agent': 'SwaraMusicPlayer/1.0' } }
            );
            if (feedRes.ok) {
              const xml = await feedRes.text();
              const feedTitleMatch = xml.match(/<feed[\s\S]*?<title>([\s\S]*?)<\/title>/);
              if (feedTitleMatch?.[1]) plTitle = decodeEntities(feedTitleMatch[1].trim());
              const entryMatches = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
              for (const entry of entryMatches.slice(0, 25)) {
                const vidM = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/);
                const tM = entry.match(/<title>([\s\S]*?)<\/title>/);
                const aM = entry.match(/<author>\s*<name>([\s\S]*?)<\/name>/);
                const thumbM = entry.match(/<media:thumbnail[^>]*url="([^"]+)"/);
                if (vidM?.[1] && tM?.[1]) {
                  const id = vidM[1].trim();
                  items.push({
                    id: `yt-${id}`,
                    kind: 'video',
                    title: decodeEntities(tM[1].trim()),
                    artist: decodeEntities(aM?.[1]?.trim() || 'YouTube'),
                    album: plTitle,
                    year: '',
                    releaseDate: 'Linked Stream',
                    duration: 0,
                    language: 'External Link',
                    artwork: {
                      small: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
                      medium: thumbM?.[1] || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
                      large: `https://i.ytimg.com/vi/${id}/hq720.jpg`,
                    },
                    streams: [{ quality: 'YouTube HD', url: `yt://${id}` }],
                  });
                }
              }
            }
          } catch {
            // fall through to HTML scrape or single video
          }

          if (items.length === 0) {
            try {
              const plHtmlRes = await fetch(
                `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`,
                {
                  headers: {
                    'User-Agent':
                      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                    'Accept-Language': 'en-US,en;q=0.9',
                  },
                }
              );
              if (plHtmlRes.ok) {
                const html = await plHtmlRes.text();
                const plHeaderMatch = html.match(
                  /"playlistHeaderRenderer":\{[\s\S]*?"title":\{"simpleText":"([^"]+)"\}/
                );
                if (plHeaderMatch?.[1]) {
                  plTitle = decodeEntities(plHeaderMatch[1]);
                }
                const rendererRe =
                  /"playlistVideoRenderer":\{"videoId":"([a-zA-Z0-9_-]{11})"[\s\S]*?"title":\{"runs":\[\{"text":"([^"]+)"\}\][\s\S]*?"shortBylineText":\{"runs":\[\{"text":"([^"]+)"/g;
                let m: RegExpExecArray | null;
                while ((m = rendererRe.exec(html)) !== null && items.length < 30) {
                  const id = m[1];
                  if (items.some((x) => x.id === `yt-${id}`)) continue;
                  items.push({
                    id: `yt-${id}`,
                    kind: 'video',
                    title: decodeEntities(m[2]),
                    artist: decodeEntities(m[3] || 'YouTube'),
                    album: plTitle,
                    year: '',
                    releaseDate: 'Linked Stream',
                    duration: 0,
                    language: 'External Link',
                    artwork: {
                      small: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
                      medium: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
                      large: `https://i.ytimg.com/vi/${id}/hq720.jpg`,
                    },
                    streams: [{ quality: 'YouTube HD', url: `yt://${id}` }],
                  });
                }
              }
            } catch {
              // ignore HTML scrape errors
            }
          }
        }

        if (videoId && !items.some((x) => x.id === `yt-${videoId}`)) {
          let title = `Video (${videoId})`;
          let artist = 'YouTube';
          let thumb = `https://i.ytimg.com/vi/${videoId}/hq720.jpg`;
          try {
            const oeRes = await fetch(
              `https://www.youtube.com/oembed?url=${encodeURIComponent(
                `https://www.youtube.com/watch?v=${videoId}`
              )}&format=json`
            );
            if (oeRes.ok) {
              const oe = (await oeRes.json()) as {
                title?: string;
                author_name?: string;
                thumbnail_url?: string;
              };
              if (oe.title) title = decodeEntities(oe.title);
              if (oe.author_name) artist = decodeEntities(oe.author_name);
              if (oe.thumbnail_url) thumb = oe.thumbnail_url;
            }
          } catch {
            // keep defaults
          }

          items.unshift({
            id: `yt-${videoId}`,
            kind: 'video',
            title,
            artist,
            album: 'Imported Video Link',
            year: '',
            releaseDate: 'Linked Stream',
            duration: 0,
            language: 'External Link',
            artwork: {
              small: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
              medium: thumb,
              large: thumb,
            },
            streams: [{ quality: 'YouTube HD', url: `yt://${videoId}` }],
          });
        }

        if (items.length === 0) {
          return res.status(404).json({ error: 'Could not extract items from this YouTube link.' });
        }

        const ytLinkPayload = {
          kind: items.length > 1 || (listId && !videoId) ? 'collection' : 'single',
          title: items.length > 1 ? plTitle : items[0].title,
          subtitle:
            items.length > 1
              ? `${items.length} ad-free tracks imported · Select any to watch or play in background`
              : `${items[0].artist} · Ad-free + Screen-Off Background Ready`,
          items,
        };
        setCachedEntry(resolveLinkRouteCache, rawUrl, ytLinkPayload, 10 * 60 * 1000, 100);
        return res.json(ytLinkPayload);
      }

      // 2. Dailymotion Playlist or Video Link
      if (host.includes('dailymotion.com') || host.includes('dai.ly')) {
        const plMatch = parsed.pathname.match(/\/playlist\/([a-zA-Z0-9_-]+)/);
        if (plMatch?.[1]) {
          const plId = plMatch[1];
          const plRes = await fetch(
            `https://api.dailymotion.com/playlist/${encodeURIComponent(
              plId
            )}/videos?fields=id,title,duration,owner.screenname,thumbnail_720_url,thumbnail_480_url,thumbnail_240_url,created_time,language&limit=30`,
            { headers: { 'User-Agent': 'SwaraMusicPlayer/1.0' } }
          );
          if (plRes.ok) {
            const json = (await plRes.json()) as { list?: RawDailymotionVideo[] };
            const items = (json.list || [])
              .map(normalizeDailymotionVideo)
              .filter((t): t is NormalizedTrack => t !== null);
            if (items.length > 0) {
              return res.json({
                kind: 'collection',
                title: `Dailymotion Collection (${items.length})`,
                subtitle: 'Every item supports full video + screen-off background audio',
                items,
              });
            }
          }
        }

        const vidMatch =
          host.includes('dai.ly')
            ? parsed.pathname.replace(/^\/+/, '').split('/')[0]
            : parsed.pathname.match(/\/video\/([a-zA-Z0-9_-]+)/)?.[1] || '';
        if (vidMatch) {
          const dmRes = await fetch(
            `https://api.dailymotion.com/video/${encodeURIComponent(
              vidMatch
            )}?fields=id,title,duration,owner.screenname,thumbnail_720_url,thumbnail_480_url,thumbnail_240_url,created_time,language`,
            { headers: { 'User-Agent': 'SwaraMusicPlayer/1.0' } }
          );
          if (dmRes.ok) {
            const raw = (await dmRes.json()) as RawDailymotionVideo;
            const norm = normalizeDailymotionVideo(raw);
            if (norm) {
              return res.json({
                kind: 'single',
                title: norm.title,
                subtitle: `${norm.artist} · Full Video & Background Audio Ready`,
                items: [norm],
              });
            }
          }
        }

        return res.status(404).json({ error: 'Dailymotion video/playlist unavailable.' });
      }

      // 3. Direct Audio / Video / HLS URL
      const lowerPath = parsed.pathname.toLowerCase();
      const isDirectAudio = /\.(mp3|m4a|aac|wav|flac|ogg|opus)$/.test(lowerPath);
      const rawName = decodeURIComponent(parsed.pathname.split('/').pop() || '') || 'Custom Stream';
      const cleanName = rawName.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_-]+/g, ' ').trim();

      const directTrack: NormalizedTrack = {
        id: `link-${Date.now()}`,
        kind: isDirectAudio ? 'audio' : 'video',
        title: cleanName || 'Linked Media Stream',
        artist: isDirectAudio ? 'Direct Audio Stream' : 'Direct Video Stream',
        album: parsed.hostname,
        year: new Date().getFullYear().toString(),
        releaseDate: 'External Stream',
        duration: 0,
        language: isDirectAudio ? 'Audio' : 'Video',
        artwork: { small: '', medium: '', large: '' },
        streams: [{ quality: isDirectAudio ? '320kbps' : 'HD Video', url: parsed.toString() }],
      };

      return res.json({
        kind: 'single',
        title: directTrack.title,
        subtitle: `${parsed.hostname} · Direct Ad-Free Playback`,
        items: [directTrack],
      });
    } catch {
      return res.status(502).json({ error: 'Could not resolve link.' });
    }
  });

  app.get('/api/music/download-dm', async (req, res) => {
    const dmId = String(req.query.id || '').trim();
    const rawName = String(req.query.filename || 'swara-video').trim();

    if (!dmId || !/^[a-zA-Z0-9_-]+$/.test(dmId)) {
      return res.status(400).json({ error: 'Invalid video id.' });
    }

    try {
      const mediaUrl = await resolveDailymotionVariantUrl(dmId);
      if (!mediaUrl) {
        return res.status(404).json({ error: 'Video stream unavailable.' });
      }

      const cleanedUnicode = rawName
        .replace(/[\\/:*?"<>|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);

      const asciiBase =
        cleanedUnicode
          .replace(/[^a-zA-Z0-9\s._-]/g, '')
          .replace(/\s+/g, '_')
          .replace(/^_+|_+$/g, '') || 'swara-video';

      const finalAscii = asciiBase.toLowerCase().endsWith('.mp4')
        ? asciiBase
        : `${asciiBase}.mp4`;
      const finalUtf8 = (cleanedUnicode || asciiBase).toLowerCase().endsWith('.mp4')
        ? cleanedUnicode || asciiBase
        : `${cleanedUnicode || asciiBase}.mp4`;

      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${finalAscii}"; filename*=UTF-8''${encodeURIComponent(
          finalUtf8
        )}`
      );

      const ff = spawn('ffmpeg', [
        '-y',
        '-loglevel',
        'error',
        '-i',
        mediaUrl,
        '-c',
        'copy',
        '-bsf:a',
        'aac_adtstoasc',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof',
        '-f',
        'mp4',
        'pipe:1',
      ]);

      ff.stdout.pipe(res);
      ff.on('error', () => {
        if (!res.headersSent) res.status(500).end();
      });
      res.on('close', () => {
        if (!ff.killed) ff.kill('SIGKILL');
      });
    } catch {
      if (!res.headersSent) res.status(502).json({ error: 'Download failed.' });
    }
  });

  app.get('/api/music/match-video', async (req, res) => {
    const rawTitle = String(req.query.title || '').trim();
    const rawArtist = String(req.query.artist || '').trim();
    const rawAlbum = String(req.query.album || '').trim();

    if (!rawTitle) {
      return res.status(400).json({ error: 'Track title is required.' });
    }

    const STOP_WORDS = new Set([
      'song',
      'songs',
      'video',
      'videos',
      'official',
      'music',
      'audio',
      'full',
      'hd',
      '4k',
      '1080p',
      '720p',
      'lyric',
      'lyrics',
      'lyrical',
      'from',
      'the',
      'a',
      'an',
      'ft',
      'feat',
      'featuring',
      'remix',
      'version',
      'lofi',
      'unplugged',
      'reprise',
      'acoustic',
      'title',
      'track',
      'hindi',
      'bollywood',
      'movie',
      'film',
      'ranbir',
      'kapoor',
      'alia',
      'bhatt',
    ]);

    const normalizeText = (input: string): string =>
      decodeEntities(input)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\(.*?\)|\[.*?\]/g, ' ')
        .replace(/\s+-\s+from\s+.*$/i, ' ')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

    const extractLeadSegment = (input: string): string => {
      const decoded = decodeEntities(input).replace(/\(.*?\)|\[.*?\]/g, ' ');
      const firstPart = decoded.split(/\s*[-|–—/]\s*/)[0] || decoded;
      return normalizeText(firstPart);
    };

    const extractTokens = (input: string): string[] => {
      const norm = normalizeText(input);
      if (!norm) return [];
      const filtered = norm
        .split(' ')
        .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
      return filtered.length > 0 ? filtered : norm.split(' ').filter(Boolean);
    };

    const reqTitleNorm = normalizeText(rawTitle);
    const reqTitleTokens = extractTokens(rawTitle);
    const primaryArtist = rawArtist.split(/,|&|\//)[0]?.trim() || '';
    const reqArtistTokens = extractTokens(primaryArtist || rawArtist);
    const reqAlbumNorm = normalizeText(rawAlbum);
    const reqAlbumTokens = extractTokens(rawAlbum);

    if (!reqTitleNorm || reqTitleTokens.length === 0) {
      return res.json({ matched: false, video: null, candidates: [] });
    }

    const scoreCandidates = (candidates: NormalizedTrack[]) => {
      return candidates
        .map((cand) => {
          const candRawNorm = normalizeText(cand.title);
          const candLeadNorm = extractLeadSegment(cand.title);
          const candLeadTokens = extractTokens(candLeadNorm);
          const candTitleTokens = extractTokens(cand.title);
          const candArtistNorm = normalizeText(cand.artist);
          const candAlbumNorm = normalizeText(cand.album);
          const combinedCandNorm = `${candRawNorm} ${candArtistNorm} ${candAlbumNorm}`;

          if (!candRawNorm || candTitleTokens.length === 0) {
            return { cand, score: -1 };
          }

          // Use the primary title segment (before "-" / "|") when available for Dailymotion/YouTube-style titles
          const extraAllowed = new Set([...reqArtistTokens, ...reqAlbumTokens]);
          const leadFiltered = candLeadTokens.filter(
            (t) => !extraAllowed.has(t) || reqTitleTokens.includes(t)
          );
          const fullFiltered = candTitleTokens.filter(
            (t) => !extraAllowed.has(t) || reqTitleTokens.includes(t)
          );
          const effectiveCandTokens =
            leadFiltered.length > 0
              ? leadFiltered
              : fullFiltered.length > 0
                ? fullFiltered
                : candTitleTokens;

          const exactTitle =
            candRawNorm === reqTitleNorm || candLeadNorm === reqTitleNorm;
          const phraseMatch =
            !exactTitle &&
            reqTitleNorm.length >= 5 &&
            (candLeadNorm.includes(reqTitleNorm) ||
              candRawNorm.includes(reqTitleNorm) ||
              reqTitleNorm.includes(candLeadNorm));

          let matchedReqTokens = 0;
          for (const rt of reqTitleTokens) {
            const hit = effectiveCandTokens.some(
              (ct) =>
                ct === rt ||
                (rt.length >= 5 && ct.length >= 5 && (ct.startsWith(rt) || rt.startsWith(ct)))
            );
            if (hit) matchedReqTokens += 1;
          }

          const reqRatio = matchedReqTokens / reqTitleTokens.length;
          const candRatio = matchedReqTokens / effectiveCandTokens.length;

          // Check artist alignment in either artist field or full video title
          let artistMatch = false;
          if (reqArtistTokens.length > 0) {
            artistMatch = reqArtistTokens.some(
              (at) => at.length >= 2 && combinedCandNorm.includes(at)
            );
          }

          const albumMatch =
            reqAlbumNorm.length >= 4 && combinedCandNorm.includes(reqAlbumNorm);

          // Strict gate so unrelated songs like "Tum Hi Ho Bandhu" or "Haan Tum Ho" are rejected
          let passesGate = false;
          if (exactTitle) {
            passesGate =
              reqTitleTokens.length >= 2 ||
              reqArtistTokens.length === 0 ||
              artistMatch ||
              albumMatch;
          } else {
            const allReqMatched =
              reqTitleTokens.length <= 3
                ? matchedReqTokens === reqTitleTokens.length
                : reqRatio >= 0.85;
            // Ensure no unrequested extra song-title words (like "bandhu") slip through
            const extraNonReqTokens = effectiveCandTokens.filter(
              (ct) => !reqTitleTokens.includes(ct)
            );
            const noConflictingWord =
              extraNonReqTokens.length === 0 ||
              (phraseMatch &&
                candRatio >= 0.65 &&
                (artistMatch || albumMatch) &&
                (cand.id.startsWith('dm-') || cand.id.startsWith('yt-')));
            const artistConfirmed =
              reqArtistTokens.length === 0 || artistMatch || albumMatch;
            passesGate = allReqMatched && noConflictingWord && artistConfirmed;
          }

          if (!passesGate) {
            return { cand, score: -1 };
          }

          let score = 0;
          if (cand.id.startsWith('dm-')) score += 60; // Prefer HLS MP4 for background sync
          else if (cand.id.startsWith('yt-')) score += 45; // Full-length YouTube HD video
          if (exactTitle) score += 120;
          else if (phraseMatch) score += 80;
          score += Math.round(reqRatio * 45 + candRatio * 25);
          if (artistMatch) score += 50;
          if (albumMatch) score += 20;
          if (cand.duration >= 120 && cand.duration <= 420) score += 25;
          if (
            /\b(slowed|reverb|8d|cover|karaoke|instrumental|piano)\b/i.test(cand.title) &&
            !/\b(slowed|reverb|8d|cover|karaoke|instrumental|piano)\b/i.test(rawTitle)
          ) {
            score -= 45;
          }

          return { cand, score };
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((s) => s.cand);
    };

    try {
      const queries = [
        `${reqTitleNorm} ${primaryArtist}`.trim(),
        `${reqTitleNorm} ${reqAlbumNorm}`.trim(),
        reqTitleNorm,
      ].filter((q, idx, arr) => Boolean(q) && arr.indexOf(q) === idx);

      const [dmBatches, ytBatches] = await Promise.all([
        Promise.all(
          queries.slice(0, 2).map((q) => fetchFullVideosFromDailymotion(q, 10).catch(() => []))
        ),
        Promise.all(
          queries
            .slice(0, 2)
            .map((q) =>
              fetchVideosFromYouTube(`${q} official video`, 8)
                .then((r) => r.videos)
                .catch(() => [] as NormalizedTrack[])
            )
        ),
      ]);

      const dmMatched = scoreCandidates(dedupeTracks(dmBatches.flat()));
      if (dmMatched.length > 0) {
        return res.json({
          matched: true,
          video: dmMatched[0],
          candidates: dmMatched,
        });
      }

      const ytMatched = scoreCandidates(dedupeTracks(ytBatches.flat()));
      if (ytMatched.length > 0) {
        return res.json({
          matched: true,
          video: ytMatched[0],
          candidates: ytMatched,
        });
      }

      // If strict gate didn't hit a full YouTube video, check top YouTube full-video query with title + artist
      const fallbackYt = ytBatches[0]?.[0] || null;
      if (fallbackYt && scoreTrackQueryMatch(fallbackYt, `${reqTitleNorm} ${primaryArtist}`) >= 75) {
        return res.json({
          matched: true,
          video: fallbackYt,
          candidates: ytBatches[0].slice(0, 6),
        });
      }

      res.json({
        matched: false,
        video: null,
        candidates: [],
      });
    } catch {
      res.status(502).json({ error: 'Could not match music video.' });
    }
  });

  app.get('/api/music/match-audio', async (req, res) => {
    const rawTitle = String(req.query.title || '').trim();
    const rawArtist = String(req.query.artist || '').trim();
    const rawYtId = String(req.query.ytId || '').trim();
    const duration = Number(req.query.duration) || 0;
    if (!rawTitle && !rawYtId) {
      return res.json({ track: null });
    }

    const AUDIO_MATCH_STOP = new Set([
      'song', 'songs', 'video', 'videos', 'official', 'music', 'audio', 'full',
      'hd', '4k', '1080p', '720p', 'lyric', 'lyrics', 'lyrical', 'ft', 'feat',
      'featuring', 'new', 'superhit', 'hit', 'hits', 'latest', 'trending',
      'bhojpuri', 'hindi', 'punjabi', 'trimurti', 'tips', 'world',
      'wave', 'tseries', 'series', 'saregama', 'zee', 'worldwide', 'records',
      '2022', '2023', '2024', '2025', '2026', 'ke', 'ka', 'ki', 'ko', 'me',
      'se', 'pe', 'hai', 'ho', 'the', 'and', 'with',
    ]);

    const normAudioText = (s: string): string =>
      normalizePhoneticQuery(
        devanagariToLatin(decodeEntities(s))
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

    const extractSignificantTokens = (s: string): string[] => {
      const n = normAudioText(s);
      if (!n) return [];
      return n.split(' ').filter((w) => w.length >= 2 && !AUDIO_MATCH_STOP.has(w));
    };

    const artistClean = normAudioText(rawArtist.split(/,|&|\//)[0] || '');
    const allArtistWords = new Set(
      normAudioText(rawArtist)
        .split(' ')
        .filter((w) => w.length >= 2 && !AUDIO_MATCH_STOP.has(w))
    );

    const isArtistOnlySegment = (seg: string): boolean => {
      const sig = extractSignificantTokens(seg);
      if (sig.length === 0 || allArtistWords.size === 0) return false;
      if (sig.every((t) => allArtistWords.has(t))) return true;
      // Also detect collaborator-credit prefixes like "Martin Garrix & Arijit Singh" when artistClean is contained
      const artistLead = artistClean.split(' ')[0] || '';
      if (artistLead.length >= 3 && seg.includes(artistClean) && sig.length <= 5) {
        return true;
      }
      return false;
    };

    // Extract candidate song-title segments cleanly without discarding text after "|"
    const rawParts = decodeEntities(rawTitle)
      .replace(/@\S+/g, ' ')
      .replace(/[\u{1F300}-\u{1FAFF}]/gu, ' ')
      .split(/\s*[|]\s*|\s+[-–—]\s+/)
      .map((part) =>
        part
          .replace(/#/g, '')
          .replace(/\b(full\s*video|official\s*video|official\s*music\s*video|video\s*oficial|4k\s*video|hd\s*video|superhit\s*song|new\s*bhojpuri\s*song(\s*\d{4})?|bhojpuri\s*song(\s*\d{4})?|song\s*\d{4}|ft\.?\s*.*)\b/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      )
      .filter((part) => part.length >= 3);

    const romanSegments = rawParts.filter((p) => !/[\u0900-\u097F]/.test(p));
    const allSegments = Array.from(
      new Set([
        ...romanSegments,
        ...rawParts.map((p) => devanagariToLatin(p)),
      ])
    )
      .map((s) => normAudioText(s))
      .filter((s) => s.length >= 3 && extractSignificantTokens(s).length >= 1);

    const nonArtistSegments = allSegments.filter((s) => !isArtistOnlySegment(s));
    const candidateSegments =
      nonArtistSegments.length > 0 ? nonArtistSegments : allSegments;

    const searchQueries: string[] = [];
    for (const seg of candidateSegments) {
      const sig = extractSignificantTokens(seg);
      if (sig.length === 0) continue;
      const qWithArtist = `${seg} ${artistClean}`.trim();
      if (artistClean && !searchQueries.includes(qWithArtist)) {
        searchQueries.push(qWithArtist);
      }
      if (!searchQueries.includes(seg)) searchQueries.push(seg);
      if (searchQueries.length >= 4) break;
    }
    if (searchQueries.length === 0) {
      const fallbackQ = normAudioText(rawTitle);
      if (fallbackQ) searchQueries.push(fallbackQ);
    }

    const matchCacheKey = `${rawYtId}|${rawTitle.toLowerCase()}|${rawArtist.toLowerCase()}`;
    const cachedMatchTrack = getCachedEntry(matchAudioRouteCache, matchCacheKey);
    if (cachedMatchTrack !== undefined) {
      return res.json({ track: cachedMatchTrack });
    }

    try {
      const batches = await Promise.all(
        searchQueries.slice(0, 2).map((q) =>
          Promise.all([
            fetchSongsFromUpstream(q, 1, 8).catch(() => [] as NormalizedTrack[]),
            fetchSongsFromAudius(q, 4).catch(() => [] as NormalizedTrack[]),
          ]).then(([s, a]) => [...s, ...a])
        )
      );
      const candidates = dedupeTracks(batches.flat());

      let bestTrack: NormalizedTrack | null = null;
      let bestScore = -1;
      const remixRe = /\b(lofi|lo-fi|remix|dance\s*mix|club\s*mix|party\s*mix|dj\s*mix|mix|slowed|reverb|cover|unplugged|8d|karaoke|instrumental|mashup)\b/i;
      const videoIsRemix = remixRe.test(rawTitle);

      // Build word set from video title + channel/artist (excluding generic label words)
      const videoWords = new Set(
        normAudioText(`${rawTitle} ${rawArtist}`)
          .split(' ')
          .filter((w) => w.length >= 2 && !AUDIO_MATCH_STOP.has(w))
      );

      for (const cand of candidates) {
        const candTitleNorm = normAudioText(cand.title);
        const candTitleSig = extractSignificantTokens(cand.title);
        const candArtistNorm = normAudioText(cand.artist);
        if (!candTitleNorm || candTitleSig.length === 0) continue;

        const candArtistWords = candArtistNorm
          .split(' ')
          .filter((w) => w.length >= 3 && !new Set(['feat', 'various', 'artists', 'unknown', 'official', 'music', 'records']).has(w));
        const candArtistMatchedInVideo =
          candArtistWords.length > 0 && candArtistWords.some((w) => videoWords.has(w));

        let segBestScore = -1;
        for (const segNorm of candidateSegments) {
          const segSig = extractSignificantTokens(segNorm);
          if (segSig.length === 0) continue;

          const exactMatch = candTitleNorm === segNorm;
          const phraseMatch =
            !exactMatch &&
            segNorm.length >= 5 &&
            (candTitleNorm.includes(segNorm) || segNorm.includes(candTitleNorm));

          const matchedSeg = segSig.filter((st) =>
            candTitleSig.some(
              (ct) =>
                ct === st ||
                (st.length >= 4 && ct.length >= 4 && (ct.startsWith(st) || st.startsWith(ct)))
            )
          ).length;

          const segRatio = matchedSeg / segSig.length;
          const candRatio = matchedSeg / candTitleSig.length;
          const reqAllMatched =
            segSig.length <= 3 ? matchedSeg === segSig.length : segRatio >= 0.8;

          // Allow exact multi-word title matches even if uploaded by a label channel instead of singer name
          const strongExactMultiWord = exactMatch && segSig.length >= 3 && candRatio >= 0.85;
          if (!candArtistMatchedInVideo && !strongExactMultiWord) continue;

          const passes =
            (exactMatch && segSig.length >= 1) ||
            (reqAllMatched && candRatio >= 0.65) ||
            (phraseMatch && segRatio >= 0.8 && candRatio >= 0.6);

          if (!passes) continue;

          let s = 0;
          if (exactMatch) s += 140;
          else if (phraseMatch) s += 75;
          s += Math.round(segRatio * 55 + candRatio * 45);
          const artistOverlapCount = candArtistWords.filter((w) => videoWords.has(w)).length;
          s += Math.min(60, artistOverlapCount * 22);
          if (!cand.id.startsWith('audius-')) s += 20;
          if (!videoIsRemix && remixRe.test(cand.title)) {
            s -= 65;
          }
          if (duration > 0 && cand.duration > 0) {
            const diff = Math.abs(cand.duration - duration);
            if (diff <= 20) s += 25;
            else if (diff > 90) s -= 25;
          }
          if (s > segBestScore) segBestScore = s;
        }

        if (segBestScore > bestScore) {
          bestScore = segBestScore;
          bestTrack = cand;
        }
      }

      if (bestScore >= 165 && bestTrack) {
        setCachedEntry(matchAudioRouteCache, matchCacheKey, bestTrack, 15 * 60 * 1000, 300);
        return res.json({ track: bestTrack });
      }

      // Layer 2: Direct YouTube HTML5 <audio> extraction if ytId was passed & streamable
      if (rawYtId && /^[a-zA-Z0-9_-]{8,16}$/.test(rawYtId)) {
        const ytDirect = await resolveYouTubeAudioStream(rawYtId).catch(() => null);
        if (ytDirect) {
          const ytAudioTrack: NormalizedTrack = {
            id: `yt-audio-${rawYtId}`,
            kind: 'audio',
            title: rawTitle || `Audio (${rawYtId})`,
            artist: rawArtist || 'YouTube Audio',
            album: 'Background Audio Stream',
            year: '',
            releaseDate: 'Background Audio',
            duration,
            language: 'Audio',
            artwork: {
              small: `https://i.ytimg.com/vi/${rawYtId}/mqdefault.jpg`,
              medium: `https://i.ytimg.com/vi/${rawYtId}/hqdefault.jpg`,
              large: `https://i.ytimg.com/vi/${rawYtId}/hq720.jpg`,
            },
            streams: [
              {
                quality: '160kbps AAC',
                url: `/api/music/yt-audio?id=${encodeURIComponent(rawYtId)}`,
              },
            ],
          };
          setCachedEntry(matchAudioRouteCache, matchCacheKey, ytAudioTrack, 15 * 60 * 1000, 300);
          return res.json({ track: ytAudioTrack });
        }
      }

      // Layer 3: Dailymotion seekable M4A fallback via /api/music/hls-audio (strict song-title verification)
      const dmCandidates = await fetchFullVideosFromDailymotion(
        searchQueries[0] || normAudioText(rawTitle),
        6
      ).catch(() => [] as NormalizedTrack[]);

      for (const dm of dmCandidates) {
        const dmSig = extractSignificantTokens(dm.title);
        if (dmSig.length === 0) continue;
        if (!videoIsRemix && remixRe.test(dm.title)) continue;
        for (const segNorm of candidateSegments) {
          if (isArtistOnlySegment(segNorm)) continue;
          const segSig = extractSignificantTokens(segNorm);
          if (segSig.length === 0) continue;
          const overlap = segSig.filter((st) =>
            dmSig.some(
              (dt) =>
                dt === st ||
                (st.length >= 4 && dt.length >= 4 && (dt.startsWith(st) || st.startsWith(dt)))
            )
          ).length;
          const segRatio = overlap / segSig.length;
          const dmRatio = overlap / dmSig.length;
          const artistHit =
            !artistClean ||
            normAudioText(`${dm.title} ${dm.artist}`).includes(artistClean.split(' ')[0] || '');
          const durOk =
            duration <= 0 || dm.duration <= 0 || Math.abs(dm.duration - duration) <= 40;
          const exactSeg = normAudioText(dm.title) === segNorm;
          if ((exactSeg || (segRatio >= 0.85 && dmRatio >= 0.55)) && artistHit && durOk) {
            const dmId = dm.id.replace(/^dm-/, '');
            const dmAudioTrack: NormalizedTrack = {
              ...dm,
              id: `dm-audio-${dmId}`,
              kind: 'audio',
              streams: [
                {
                  quality: '160kbps M4A',
                  url: `/api/music/hls-audio?id=${encodeURIComponent(dmId)}&start=0`,
                },
              ],
            };
            setCachedEntry(matchAudioRouteCache, matchCacheKey, dmAudioTrack, 15 * 60 * 1000, 300);
            return res.json({ track: dmAudioTrack });
          }
        }
      }

      setCachedEntry(matchAudioRouteCache, matchCacheKey, null, 3 * 60 * 1000, 300);
      res.json({ track: null });
    } catch {
      res.json({ track: null });
    }
  });

  async function buildDiscoverPayload() {
    if (discoverCache && discoverCache.expiresAt > Date.now()) {
      return discoverCache.payload;
    }

    const [shelves, playlistRes, albumRes, artistRes, bhojpuriArtistRes] =
      await Promise.all([
        Promise.all(
          DISCOVER_SEEDS.map(async (seed) => {
            try {
              const tracks = await fetchSongsFromUpstream(seed.query, 1, 8);
              return { ...seed, tracks };
            } catch {
              return { ...seed, tracks: [] };
            }
          })
        ),
        fetchSaavnJson<{ results?: RawSaavnPlaylist[] }>(
          '/search/playlists?query=top%20hindi&limit=8'
        ).catch(() => null),
        fetchSaavnJson<{ results?: RawSaavnAlbum[] }>(
          '/search/albums?query=bollywood%20hits&limit=8'
        ).catch(() => null),
        Promise.all(
          [
            'Arijit Singh',
            'Kishore Kumar',
            'Lata Mangeshkar',
            'Shreya Ghoshal',
            'KK',
            'AR Rahman',
            'Kumar Sanu',
            'Diljit Dosanjh',
          ].map((singer) =>
            fetchSaavnJson<{ results?: RawSaavnArtist[] }>(
              `/search/artists?query=${encodeURIComponent(singer)}&limit=1`
            ).catch(() => null)
          )
        ),
        Promise.all(
          [
            'Pawan Singh',
            'Khesari Lal Yadav',
            'Shilpi Raj',
            'Dinesh Lal Yadav',
            'Manoj Tiwari',
            'Neelkamal Singh',
            'Ritesh Pandey',
            'Akshara Singh',
          ].map((singer) =>
            fetchSaavnJson<{ results?: RawSaavnArtist[] }>(
              `/search/artists?query=${encodeURIComponent(singer)}&limit=1`
            ).catch(() => null)
          )
        ),
      ]);

    const populatedShelves = shelves.filter((s) => s.tracks.length > 0);
    const playlists = (playlistRes?.results || [])
      .map(normalizePlaylist)
      .filter((p): p is NonNullable<typeof p> => p !== null);
    const albums = (albumRes?.results || [])
      .map(normalizeAlbum)
      .filter((a): a is NonNullable<typeof a> => a !== null);
    const artists = artistRes
      .map((r) => (r?.results?.[0] ? normalizeArtist(r.results[0]) : null))
      .filter((a): a is NonNullable<typeof a> => a !== null);
    const bhojpuriArtists = bhojpuriArtistRes
      .map((r) => (r?.results?.[0] ? normalizeArtist(r.results[0]) : null))
      .filter((a): a is NonNullable<typeof a> => a !== null);

    const payload = {
      shelves: populatedShelves,
      playlists,
      albums,
      artists,
      bhojpuriArtists,
    };

    if (populatedShelves.length > 0) {
      discoverCache = {
        expiresAt: Date.now() + 15 * 60 * 1000,
        payload,
      };
    }
    return payload;
  }

  app.get('/api/music/discover', async (_req, res) => {
    try {
      const payload = await buildDiscoverPayload();
      res.json(payload);
    } catch (error) {
      console.error('Discover error:', error);
      res.status(502).json({ error: 'Could not load curated music shelves.' });
    }
  });

  app.get('/api/music/suggestions', async (req, res) => {
    const artist = String(req.query.artist || '').trim();
    const excludeId = String(req.query.excludeId || '').trim();
    if (!artist) {
      return res.json({ tracks: [] });
    }

    try {
      const firstArtist = artist.split(',')[0].trim();
      const tracks = await fetchSongsFromUpstream(firstArtist, 1, 10);
      const filtered = tracks.filter((t) => t.id !== excludeId).slice(0, 8);
      res.json({ tracks: filtered });
    } catch {
      res.json({ tracks: [] });
    }
  });

  interface CachedLyrics {
    expiresAt: number;
    payload: {
      synced: boolean;
      lines: Array<{ time: number | null; text: string }>;
      source?: string;
      instrumental?: boolean;
    };
  }
  const lyricsCache = new Map<string, CachedLyrics>();

  const cleanTitleForLyrics = (raw: string): string =>
    decodeEntities(raw)
      .replace(/#\S+/g, ' ')
      .replace(/\b(full\s*video|official\s*video|lyric(al)?\s*video|audio\s*song|4k\s*video|hd\s*video|superhit\s*song|new\s*bhojpuri\s*song|bhojpuri\s*song)\b/gi, ' ')
      .replace(/\(from\s*["'][^"']*["']\)/gi, ' ')
      .replace(/\(feat\.?[^)]*\)|\[feat\.?[^\]]*\]/gi, ' ')
      .replace(/\([^)]*(?:version|lofi|slowed|reverb|video|audio|hd|4k)[^)]*\)/gi, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\|.*$/, ' ')
      .replace(/[\u{1F300}-\u{1FAFF}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const parseLrcLyrics = (
    lrc: string
  ): Array<{ time: number | null; text: string }> => {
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
  };

  app.get('/api/music/lyrics', async (req, res) => {
    const rawTitle = String(req.query.title || '').trim();
    const rawArtist = String(req.query.artist || '').trim();
    const rawAlbum = String(req.query.album || '').trim();
    const duration = Number(req.query.duration) || 0;
    const trackId = String(req.query.trackId || '').trim();

    if (!rawTitle) {
      return res.status(400).json({ error: 'Track title is required.' });
    }

    const cleanTitle = cleanTitleForLyrics(rawTitle) || rawTitle;
    const primaryArtist = rawArtist
      .split(/,|&|\//)[0]
      ?.replace(/-\s*topic$/i, '')
      .trim() || '';
    const cacheKey = `${trackId}|${cleanTitle.toLowerCase()}|${primaryArtist.toLowerCase()}`;
    const cached = lyricsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return res.json(cached.payload);
    }

    const saveCache = (payload: CachedLyrics['payload']) => {
      if (lyricsCache.size > 150) {
        const firstKey = lyricsCache.keys().next().value;
        if (firstKey) lyricsCache.delete(firstKey);
      }
      lyricsCache.set(cacheKey, {
        expiresAt: Date.now() + 30 * 60 * 1000,
        payload,
      });
      return payload;
    };

    interface LrclibRecord {
      trackName?: string;
      artistName?: string;
      duration?: number;
      instrumental?: boolean;
      plainLyrics?: string | null;
      syncedLyrics?: string | null;
    }

    try {
      // 1. Try exact LRCLIB lookup
      if (primaryArtist) {
        const params = new URLSearchParams({
          track_name: cleanTitle,
          artist_name: primaryArtist,
        });
        if (rawAlbum && rawAlbum !== 'Single' && rawAlbum !== 'YouTube Music & Video') {
          params.set('album_name', rawAlbum);
        }
        if (duration > 0) params.set('duration', String(Math.round(duration)));

        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 4500);
        try {
          const exactRes = await fetch(
            `https://lrclib.net/api/get?${params.toString()}`,
            {
              signal: controller.signal,
              headers: { 'User-Agent': 'SwaraMusicPlayer/1.0' },
            }
          );
          clearTimeout(t);
          if (exactRes.ok) {
            const item = (await exactRes.json()) as LrclibRecord;
            if (item.instrumental) {
              return res.json(
                saveCache({ synced: false, lines: [], source: 'LRCLIB', instrumental: true })
              );
            }
            if (item.syncedLyrics) {
              const parsed = parseLrcLyrics(item.syncedLyrics);
              if (parsed.length > 0) {
                return res.json(
                  saveCache({ synced: true, lines: parsed, source: 'LRCLIB' })
                );
              }
            }
            if (item.plainLyrics) {
              const plain = item.plainLyrics
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter(Boolean)
                .map((text) => ({ time: null, text }));
              if (plain.length > 0) {
                return res.json(
                  saveCache({ synced: false, lines: plain, source: 'LRCLIB' })
                );
              }
            }
          }
        } catch {
          clearTimeout(t);
        }
      }

      // 2. Fallback to LRCLIB search with fuzzy query variants
      const searchQueries = [
        `${cleanTitle} ${primaryArtist}`.trim(),
        cleanTitle,
      ].filter((q, idx, arr) => Boolean(q) && arr.indexOf(q) === idx);

      for (const sq of searchQueries) {
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 4500);
        try {
          const searchRes = await fetch(
            `https://lrclib.net/api/search?q=${encodeURIComponent(sq)}`,
            {
              signal: controller.signal,
              headers: { 'User-Agent': 'SwaraMusicPlayer/1.0' },
            }
          );
          clearTimeout(t);
          if (!searchRes.ok) continue;
          const results = (await searchRes.json()) as LrclibRecord[];
          if (!Array.isArray(results) || results.length === 0) continue;

          const normTitle = cleanTitle.toLowerCase();
          const ranked = [...results].sort((a, b) => {
            const scoreItem = (r: LrclibRecord) => {
              let s = 0;
              if (r.syncedLyrics) s += 100;
              else if (r.plainLyrics) s += 40;
              const rt = (r.trackName || '').toLowerCase();
              if (rt === normTitle) s += 60;
              else if (rt.includes(normTitle) || normTitle.includes(rt)) s += 30;
              if (
                primaryArtist &&
                (r.artistName || '').toLowerCase().includes(primaryArtist.toLowerCase())
              ) {
                s += 35;
              }
              if (duration > 0 && r.duration) {
                const diff = Math.abs(r.duration - duration);
                if (diff <= 5) s += 25;
                else if (diff <= 15) s += 10;
                else if (diff > 45) s -= 20;
              }
              return s;
            };
            return scoreItem(b) - scoreItem(a);
          });

          const best = ranked[0];
          if (best?.syncedLyrics) {
            const parsed = parseLrcLyrics(best.syncedLyrics);
            if (parsed.length > 0) {
              return res.json(
                saveCache({ synced: true, lines: parsed, source: 'LRCLIB' })
              );
            }
          }
          if (best?.plainLyrics) {
            const plain = best.plainLyrics
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean)
              .map((text) => ({ time: null, text }));
            if (plain.length > 0) {
              return res.json(
                saveCache({ synced: false, lines: plain, source: 'LRCLIB' })
              );
            }
          }
          if (best?.instrumental) {
            return res.json(
              saveCache({ synced: false, lines: [], source: 'LRCLIB', instrumental: true })
            );
          }
        } catch {
          clearTimeout(t);
        }
      }

      // 3. Fallback to Saavn song lyrics if available for Indian regional/film tracks
      if (
        trackId &&
        !trackId.startsWith('yt-') &&
        !trackId.startsWith('dm-') &&
        !trackId.startsWith('audius-') &&
        !trackId.startsWith('local-')
      ) {
        const saavnLyrics = await fetchSaavnJson<{ lyrics?: string }>(
          `/songs/${encodeURIComponent(trackId)}/lyrics`
        ).catch(() => null);
        if (saavnLyrics?.lyrics) {
          const plain = decodeEntities(saavnLyrics.lyrics.replace(/<br\s*\/?>/gi, '\n'))
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .map((text) => ({ time: null, text }));
          if (plain.length > 0) {
            return res.json(
              saveCache({ synced: false, lines: plain, source: 'JioSaavn' })
            );
          }
        }
      }

      return res.json(saveCache({ synced: false, lines: [] }));
    } catch {
      return res.json({ synced: false, lines: [] });
    }
  });

  app.get('/api/music/stream-proxy', async (req, res) => {
    const rawUrl = String(req.query.url || '').trim();
    if (!rawUrl) {
      return res.status(400).send('Stream URL is required.');
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      return res.status(400).send('Invalid stream URL.');
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      return res.status(400).send('Unsupported protocol.');
    }
    const host = parsedUrl.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.')
    ) {
      return res.status(403).send('Forbidden host.');
    }

    try {
      const headers: Record<string, string> = {
        'User-Agent': 'SwaraMusicPlayer/1.0',
      };
      if (typeof req.headers.range === 'string') {
        headers.Range = req.headers.range;
      }

      const upstream = await fetch(parsedUrl.toString(), { headers });
      if (!upstream.ok || !upstream.body) {
        return res.status(upstream.status || 502).send('Audio stream unavailable.');
      }

      res.status(upstream.status);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader(
        'Content-Type',
        upstream.headers.get('content-type') || 'audio/mpeg'
      );
      const acceptRanges = upstream.headers.get('accept-ranges');
      const contentRange = upstream.headers.get('content-range');
      const contentLength = upstream.headers.get('content-length');
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (contentLength) res.setHeader('Content-Length', contentLength);
      res.setHeader('Cache-Control', 'public, max-age=600');

      const nodeStream = Readable.fromWeb(
        upstream.body as unknown as import('stream/web').ReadableStream
      );
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
      });
      nodeStream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.status(502).send('Stream proxy failed.');
      }
    }
  });

  app.get('/api/music/download', async (req, res) => {
    const rawUrl = String(req.query.url || '').trim();
    const rawName = String(req.query.filename || 'swara-media').trim();
    const kind = String(req.query.kind || 'audio') === 'video' ? 'video' : 'audio';

    if (!rawUrl) {
      return res.status(400).json({ error: 'Download URL is required.' });
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      return res.status(400).json({ error: 'Invalid media URL.' });
    }

    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      return res.status(400).json({ error: 'Unsupported protocol.' });
    }

    const host = parsedUrl.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.')
    ) {
      return res.status(403).json({ error: 'Forbidden host.' });
    }

    try {
      const upstream = await fetch(parsedUrl.toString(), {
        headers: { 'User-Agent': 'SwaraMusicPlayer/1.0' },
      });

      if (!upstream.ok || !upstream.body) {
        return res.status(502).json({ error: 'Media file could not be fetched.' });
      }

      const cleanedUnicode = rawName
        .replace(/[\\/:*?"<>|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);

      const asciiBase =
        cleanedUnicode
          .replace(/[^a-zA-Z0-9\s._-]/g, '')
          .replace(/\s+/g, '_')
          .replace(/^_+|_+$/g, '') || 'swara-track';

      const extMatch = parsedUrl.pathname.match(/\.(mp3|m4a|mp4|m4v|webm|wav|aac|ogg)$/i);
      const rawExt = extMatch ? extMatch[1].toLowerCase() : '';
      let ext: string;
      if (kind === 'video') {
        ext = rawExt === 'webm' ? 'webm' : 'mp4';
      } else {
        ext = rawExt === 'mp3' || rawExt === 'wav' || rawExt === 'ogg' ? rawExt : 'm4a';
      }

      const finalAsciiName = asciiBase.toLowerCase().endsWith(`.${ext}`)
        ? asciiBase
        : `${asciiBase}.${ext}`;
      const finalUtf8Name = (cleanedUnicode || asciiBase).toLowerCase().endsWith(`.${ext}`)
        ? cleanedUnicode || asciiBase
        : `${cleanedUnicode || asciiBase}.${ext}`;

      const contentType =
        kind === 'audio' && (ext === 'm4a' || rawExt === 'mp4')
          ? 'audio/mp4'
          : upstream.headers.get('content-type') ||
            (kind === 'video' ? 'video/mp4' : 'audio/mp4');
      const contentLength = upstream.headers.get('content-length');

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${finalAsciiName}"; filename*=UTF-8''${encodeURIComponent(
          finalUtf8Name
        )}`
      );
      if (contentLength) {
        res.setHeader('Content-Length', contentLength);
      }

      const nodeStream = Readable.fromWeb(
        upstream.body as unknown as import('stream/web').ReadableStream
      );
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
      });
      nodeStream.pipe(res);
    } catch (error) {
      console.error('Download proxy error:', error);
      if (!res.headersSent) {
        res.status(502).json({ error: 'Failed to download media file.' });
      }
    }
  });

  if (!IS_PROD) {
    const vitePromise = (async () => {
      const { createServer: createViteServer } = await import('vite');
      return createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
          ws: process.env.DISABLE_HMR === 'true' ? false : undefined,
        },
        appType: 'spa',
      });
    })();

    vitePromise.catch((err) => {
      console.error('Vite middleware initialization failed:', err);
    });

    app.use((req, res, next) => {
      vitePromise
        .then((vite) => vite.middlewares(req, res, next))
        .catch(next);
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Swara server running at http://localhost:${PORT}`);
    // Pre-warm Discover shelves & artist metadata right after boot
    void buildDiscoverPayload().catch(() => {});
  });
}

createServer();
