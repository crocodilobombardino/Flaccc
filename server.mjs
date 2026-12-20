import { createServer } from 'node:http';

const MUZO_KEY = process.env.MUZO_KEY;
const PORT = Number(process.env.PORT || 8787);
const secret = (process.env.ADDON_PATH_SECRET || '').replace(/^\/+|\/+$/g, '');
const prefix = secret ? `/${secret}` : '';
const base = 'https://data.kouzu.in/api/v1';

if (!MUZO_KEY) {
  console.error('Set MUZO_KEY before starting the add-on.');
  process.exit(1);
}

const manifest = {
  id: 'local.muzo.streaming',
  name: 'Muzo Data (streaming)',
  version: '0.1.0',
  resources: ['search', 'stream'],
  allowDownloads: 0,
  settings: [
    {
      key: 'quality',
      type: 'select',
      default: 'lossless',
      options: [{ label: 'Lossless FLAC', value: 'lossless' }],
    },
  ],
};

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function text(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (value && typeof value === 'object') {
    if (typeof value.text === 'string') return value.text.trim();
    if (Array.isArray(value.runs)) return value.runs.map(text).filter(Boolean).join(' ').trim();
  }
  return '';
}

function firstText(...values) {
  return values.map(text).find(Boolean) || '';
}

function getVideoId(item) {
  return firstText(
    item.videoId,
    item.video_id,
    item.youtubeId,
    item.youtube_id,
    item.id,
    item.id?.videoId,
    item.id?.video_id,
    item.video?.videoId,
    item.navigationEndpoint?.watchEndpoint?.videoId,
    item.navigationEndpoint?.watchEndpoint?.video_id,
    item.watchEndpoint?.videoId,
    item.endpoint?.watchEndpoint?.videoId,
  );
}

function getTitle(item) {
  return firstText(item.title, item.name, item.song, item.track?.title);
}

function getArtist(item) {
  if (typeof item.artist === 'string') return item.artist;
  if (Array.isArray(item.artists)) {
    return item.artists.map((artist) => text(artist.name || artist)).filter(Boolean).join(', ');
  }
  return firstText(item.artist?.name, item.author, item.track?.artist?.name);
}

function getAlbum(item) {
  if (typeof item.album === 'string') return item.album;
  return firstText(item.album?.name, item.albumName, item.track?.album?.name);
}

function getDuration(item) {
  const seconds = Number(item.durationSeconds ?? item.duration_seconds ?? item.duration ?? item.lengthSeconds);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

function getArtwork(item) {
  const candidates = [
    item.artworkURL,
    item.thumbnail,
    item.thumbnailUrl,
    item.thumbnails?.at?.(-1)?.url,
    item.thumbnails?.at?.(-1)?.url?.url,
    item.thumbnail?.thumbnails?.at?.(-1)?.url,
    item.video?.thumbnail,
  ];
  return candidates.map(text).find((url) => /^https:\/\//i.test(url)) || undefined;
}

function collectSearchItems(value, output = [], seen = new Set(), budget = { left: 3000 }) {
  if (budget.left-- <= 0 || value == null || typeof value !== 'object') return output;
  if (Array.isArray(value)) {
    for (const child of value) collectSearchItems(child, output, seen, budget);
    return output;
  }
  const id = getVideoId(value);
  const title = getTitle(value);
  if (id && title && /^[A-Za-z0-9_-]{11}$/.test(id) && !seen.has(id)) {
    seen.add(id);
    output.push(value);
  }
  for (const child of Object.values(value)) collectSearchItems(child, output, seen, budget);
  return output;
}

async function muzo(path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      'X-API-Key': MUZO_KEY,
      accept: 'application/json',
      ...options.headers,
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`Muzo returned ${response.status}: ${detail}`);
  }
  return response;
}

async function search(q) {
  const response = await muzo(`/ytm/search?q=${encodeURIComponent(q)}`);
  const data = await response.json();
  const rows = collectSearchItems(data);
  if (rows.length === 0) {
    const topLevelKeys = data && typeof data === 'object' ? Object.keys(data).slice(0, 30) : [];
    console.warn(`Muzo search returned no recognizable tracks; top-level keys: ${topLevelKeys.join(', ') || '(none)'}`);
  }
  return rows
    .map((item) => {
      const id = getVideoId(item);
      const title = getTitle(item);
      if (!id || !title || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
      return {
        id,
        title,
        artist: getArtist(item) || 'Unknown artist',
        album: getAlbum(item),
        duration: getDuration(item),
        artworkURL: getArtwork(item),
        format: 'flac',
        audioQuality: 'LOSSLESS',
      };
    })
    .filter(Boolean)
    .slice(0, 20);
}

async function streamInfo(id) {
  const response = await muzo(`/stream/lossless?id=${encodeURIComponent(id)}`);
  const data = await response.json();
  const url = firstText(data.url, data.stream_url, data.streamUrl, data.urls?.[0]);
  if (!url || !/^https:\/\//i.test(url)) throw new Error('Muzo response did not contain an HTTPS stream URL.');
  return url;
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname === `${prefix}/manifest.json`) return sendJson(res, 200, manifest);
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true });

    if (prefix && !url.pathname.startsWith(`${prefix}/`)) return sendJson(res, 404, { error: 'not_found' });
    const route = prefix ? url.pathname.slice(prefix.length) : url.pathname;

    if (route === '/search' && req.method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return sendJson(res, 200, { tracks: [] });
      return sendJson(res, 200, { tracks: await search(q) });
    }

    const streamMatch = route.match(/^\/stream\/([A-Za-z0-9_-]{11})$/);
    if (streamMatch && req.method === 'GET') {
      const videoId = streamMatch[1];
      const upstreamUrl = await streamInfo(videoId);
      const headers = { authorization: `Bearer ${MUZO_KEY}` };
      if (req.headers.range) headers.range = req.headers.range;
      const upstream = await fetch(upstreamUrl, { headers, signal: AbortSignal.timeout(30_000) });
      if (!upstream.ok && upstream.status !== 206) {
        return sendJson(res, 502, { error: `upstream_stream_${upstream.status}` });
      }
      const responseHeaders = {
        'content-type': upstream.headers.get('content-type') || 'audio/flac',
        'accept-ranges': upstream.headers.get('accept-ranges') || 'bytes',
        'cache-control': 'no-store',
      };
      for (const name of ['content-length', 'content-range']) {
        const value = upstream.headers.get(name);
        if (value) responseHeaders[name] = value;
      }
      res.writeHead(upstream.status, responseHeaders);
      if (upstream.body) {
        for await (const chunk of upstream.body) {
          if (!res.write(chunk)) await new Promise((resolve) => res.once('drain', resolve));
        }
      }
      return res.end();
    }

    return sendJson(res, 404, { error: 'not_found' });
  } catch (error) {
    console.error(error.message);
    if (!res.headersSent) sendJson(res, 502, { error: 'upstream_error' });
    else res.destroy();
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`BitChord Muzo add-on listening on http://localhost:${PORT}${prefix}`);
  if (!secret) console.warn('No ADDON_PATH_SECRET is set. Use this only on a trusted local network until access is restricted.');
});
