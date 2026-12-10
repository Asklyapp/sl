const express = require('express');
const http = require('http');
const https = require('https');
const { URL } = require('url');

const app = express();
const PORT = parseInt(process.env.PORT || '10000', 10);

// Optional custom JSON stream resolver API via Render Env Var:
// e.g. RESOLVER_API=https://your-resolver.example.com/api/{type}/{id}/{season}/{episode}
const CUSTOM_RESOLVER = process.env.RESOLVER_API || '';

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

function fetchRemote(targetUrl, referer, rangeHeader, callback, redirectsLeft = 4) {
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (err) {
    return callback(new Error('Invalid URL'));
  }

  const client = parsed.protocol === 'https:' ? https : http;
  const headers = {
    'User-Agent': 'Mozilla/5.0 (iPad; CPU OS 12_5_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1.2 Mobile/15E148 Safari/604.1',
    'Accept': '*/*'
  };
  if (referer) headers['Referer'] = referer;
  if (rangeHeader) headers['Range'] = rangeHeader;

  const req = client.get(targetUrl, { headers }, (upstreamRes) => {
    if (
      upstreamRes.statusCode >= 300 &&
      upstreamRes.statusCode < 400 &&
      upstreamRes.headers.location &&
      redirectsLeft > 0
    ) {
      const nextUrl = new URL(upstreamRes.headers.location, targetUrl).toString();
      upstreamRes.resume();
      return fetchRemote(nextUrl, referer, rangeHeader, callback, redirectsLeft - 1);
    }
    callback(null, upstreamRes, targetUrl);
  });

  req.on('error', (err) => callback(err));
  req.setTimeout(15000, () => {
    req.destroy(new Error('Upstream request timeout'));
  });
}

function fetchText(targetUrl, referer) {
  return new Promise((resolve, reject) => {
    fetchRemote(targetUrl, referer, null, (err, upstreamRes, finalUrl) => {
      if (err) return reject(err);
      let body = '';
      upstreamRes.setEncoding('utf8');
      upstreamRes.on('data', (chunk) => { body += chunk; });
      upstreamRes.on('end', () => {
        resolve({
          statusCode: upstreamRes.statusCode || 200,
          finalUrl,
          body
        });
      });
    });
  });
}

// Extract .m3u8 or .mp4 stream URL from text/JSON/HTML response if exposed
function extractStreamUrl(text) {
  if (!text) return null;
  try {
    const data = JSON.parse(text);
    const candidates = [
      data.url,
      data.stream,
      data.file,
      data.source,
      data.hls,
      data.m3u8,
      data.data && data.data.url,
      data.data && data.data.file,
      Array.isArray(data.sources) && data.sources[0] && (data.sources[0].url || data.sources[0].file)
    ];
    for (let i = 0; i < candidates.length; i++) {
      if (typeof candidates[i] === 'string' && /^https?:\/\//i.test(candidates[i])) {
        return candidates[i];
      }
    }
  } catch (e) {
    // Not JSON; fall through to regex scan
  }

  const m3u8Match = text.match(/https?:\/\/[^\s"'<>\]+\.m3u8[^\s"'<>\]*/i);
  if (m3u8Match) return m3u8Match[0];

  const mp4Match = text.match(/https?:\/\/[^\s"'<>\]+\.mp4[^\s"'<>\]*/i);
  if (mp4Match) return mp4Match[0];

  return null;
}

// Parse TMDB / IMDb link or raw ID (supports full TMDB URLs like https://www.themoviedb.org/movie/68721-iron-man-3 or /tv/1399)
function parseMediaInput(rawInput, fallbackType, fallbackSeason, fallbackEpisode) {
  const input = (rawInput || '').trim();
  let id = input;
  let type = fallbackType === 'tv' ? 'tv' : 'movie';
  let season = fallbackSeason || '1';
  let episode = fallbackEpisode || '1';

  // Full TMDB URL check: /movie/68721... or /tv/1399/season/1/episode/2
  const tmdbUrlMatch = input.match(/themoviedb\.org\/(movie|tv)\/(\d+)(?:[^0-9]+season\/(\d+))?(?:[^0-9]+episode\/(\d+))?/i);
  if (tmdbUrlMatch) {
    type = tmdbUrlMatch[1].toLowerCase();
    id = tmdbUrlMatch[2];
    if (tmdbUrlMatch[3]) season = tmdbUrlMatch[3];
    if (tmdbUrlMatch[4]) episode = tmdbUrlMatch[4];
    return { id, type, season, episode, isImdb: false };
  }

  // Full IMDb URL check: imdb.com/title/tt1300854
  const imdbUrlMatch = input.match(/imdb\.com\/title\/(tt\d+)/i);
  if (imdbUrlMatch) {
    id = imdbUrlMatch[1];
    return { id, type, season, episode, isImdb: true };
  }

  // Raw IMDb ID (tt...)
  if (/^tt\d+$/i.test(input)) {
    return { id: input, type, season, episode, isImdb: true };
  }

  // Raw numeric TMDB ID with optional slug (e.g. 68721 or 68721-iron-man-3)
  const numMatch = input.match(/^(\d+)/);
  if (numMatch) {
    id = numMatch[1];
  }

  return { id, type, season, episode, isImdb: false };
}

// Build fallback embed URLs for TMDB/IMDb IDs
function buildEmbedProviders(media) {
  const { id, type, season, episode, isImdb } = media;
  const list = [];

  if (type === 'tv') {
    list.push({
      name: 'VidSrc.pm (Mirror 1)',
      url: 'https://vidsrc.pm/embed/tv/' + encodeURIComponent(id) + '/' + encodeURIComponent(season) + '/' + encodeURIComponent(episode)
    });
    list.push({
      name: 'VidSrc.to (Mirror 2)',
      url: 'https://vidsrc.to/embed/tv/' + encodeURIComponent(id) + '/' + encodeURIComponent(season) + '/' + encodeURIComponent(episode)
    });
    list.push({
      name: 'AutoEmbed (Server 3)',
      url: 'https://player.autoembed.cc/embed/tv/' + encodeURIComponent(id) + '/' + encodeURIComponent(season) + '/' + encodeURIComponent(episode)
    });
    if (!isImdb) {
      list.push({
        name: 'VidFast (Server 4)',
        url: 'https://vidfast.pro/tv/' + encodeURIComponent(id) + '/' + encodeURIComponent(season) + '/' + encodeURIComponent(episode)
      });
      list.push({
        name: 'VidLink (Server 5)',
        url: 'https://vidlink.pro/tv/' + encodeURIComponent(id) + '/' + encodeURIComponent(season) + '/' + encodeURIComponent(episode)
      });
    }
    list.push({
      name: 'VidSrc.sh (Original)',
      url: 'https://vidsrc.sh/embed/tv/' + encodeURIComponent(id) + '/' + encodeURIComponent(season) + '/' + encodeURIComponent(episode)
    });
  } else {
    list.push({
      name: 'VidSrc.pm (Mirror 1)',
      url: 'https://vidsrc.pm/embed/movie/' + encodeURIComponent(id)
    });
    list.push({
      name: 'VidSrc.to (Mirror 2)',
      url: 'https://vidsrc.to/embed/movie/' + encodeURIComponent(id)
    });
    list.push({
      name: 'AutoEmbed (Server 3)',
      url: 'https://player.autoembed.cc/embed/movie/' + encodeURIComponent(id)
    });
    if (!isImdb) {
      list.push({
        name: 'VidFast (Server 4)',
        url: 'https://vidfast.pro/movie/' + encodeURIComponent(id)
      });
      list.push({
        name: 'VidLink (Server 5)',
        url: 'https://vidlink.pro/movie/' + encodeURIComponent(id)
      });
    }
    list.push({
      name: 'VidSrc.sh (Original)',
      url: 'https://vidsrc.sh/embed/movie/' + encodeURIComponent(id)
    });
  }

  return list;
}

// API endpoint: accepts TMDB link or ID, checks metadata/resolver, and returns direct stream (if found) + embed servers
app.get('/api/resolve', async (req, res) => {
  const rawInput = req.query.q || req.query.tmdb || req.query.imdb || '';
  if (!rawInput) {
    return res.status(400).json({ error: 'Missing TMDB/IMDb link or ID' });
  }

  const media = parseMediaInput(
    rawInput,
    req.query.type,
    req.query.season,
    req.query.episode
  );

  if (!media.id) {
    return res.status(400).json({ error: 'Could not parse a valid TMDB or IMDb ID from input.' });
  }

  const embeds = buildEmbedProviders(media);
  let titleInfo = null;
  let directStream = null;
  let streamReferer = '';

  // 1. Look up title metadata from VidSrc's public CORS-enabled /info JSON endpoint
  try {
    const infoUrl = media.type === 'tv'
      ? `https://vidsrc.sh/info/tv/${encodeURIComponent(media.id)}/${encodeURIComponent(media.season)}/${encodeURIComponent(media.episode)}.json`
      : `https://vidsrc.sh/info/movie/${encodeURIComponent(media.id)}.json`;
    const infoRes = await fetchText(infoUrl, 'https://vidsrc.sh/');
    if (infoRes.statusCode === 200) {
      const parsed = JSON.parse(infoRes.body);
      if (parsed && parsed.status_code === 200) {
        titleInfo = {
          title: parsed.title || parsed.show_title || media.id,
          year: parsed.year || '',
          quality: parsed.quality || '',
          imdb_id: parsed.imdb_id || '',
          tmdb_id: parsed.tmdb_id || ''
        };
      }
    }
  } catch (e) {
    // Metadata lookup optional; continue
  }

  // 2. Try custom resolver endpoint if configured via RESOLVER_API env var
  if (CUSTOM_RESOLVER) {
    try {
      const resolverUrl = CUSTOM_RESOLVER
        .replace('{type}', media.type)
        .replace('{id}', encodeURIComponent(media.id))
        .replace('{season}', encodeURIComponent(media.season))
        .replace('{episode}', encodeURIComponent(media.episode));
      const resData = await fetchText(resolverUrl, '');
      const found = extractStreamUrl(resData.body);
      if (found) {
        directStream = found;
        try {
          const parsedJson = JSON.parse(resData.body);
          if (parsedJson && parsedJson.referer) streamReferer = parsedJson.referer;
        } catch (e) {}
      }
    } catch (e) {
      // Custom resolver failed; fall through
    }
  }

  // 3. Try scanning primary embed sources for an exposed .m3u8/.mp4 stream URL
  if (!directStream) {
    for (let i = 0; i < Math.min(embeds.length, 3); i++) {
      try {
        const candidate = embeds[i];
        const pageRes = await fetchText(candidate.url, candidate.url);
        const found = extractStreamUrl(pageRes.body);
        if (found) {
          directStream = found;
          streamReferer = candidate.url;
          break;
        }
      } catch (e) {
        // Try next candidate
      }
    }
  }

  res.json({
    media,
    titleInfo,
    directStream,
    streamReferer,
    embeds
  });
});

// HLS (.m3u8) & segment proxy so iOS 12 native <video> can play streams needing custom Referer/CORS
app.get('/proxy', (req, res) => {
  const targetUrl = req.query.url;
  const referer = req.query.referer || '';

  if (!targetUrl) {
    return res.status(400).send('Missing ?url= parameter');
  }

  fetchRemote(targetUrl, referer, req.headers.range, (err, upstreamRes, finalUrl) => {
    if (err) {
      return res.status(502).send('Proxy error: ' + err.message);
    }

    const contentType = upstreamRes.headers['content-type'] || '';
    const isPlaylist =
      finalUrl.toLowerCase().includes('.m3u8') ||
      contentType.toLowerCase().includes('mpegurl');

    res.setHeader('Access-Control-Allow-Origin', '*');

    if (isPlaylist) {
      let body = '';
      upstreamRes.setEncoding('utf8');
      upstreamRes.on('data', (chunk) => { body += chunk; });
      upstreamRes.on('end', () => {
        const lines = body.split(/\r?\n/);
        const rewritten = lines
          .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.startsWith('#')) {
              return line.replace(/URI="([^"]+)"/g, (match, uri) => {
                const abs = new URL(uri, finalUrl).toString();
                const proxied =
                  '/proxy?url=' +
                  encodeURIComponent(abs) +
                  (referer ? '&referer=' + encodeURIComponent(referer) : '');
                return 'URI="' + proxied + '"';
              });
            }
            const absUrl = new URL(trimmed, finalUrl).toString();
            return (
              '/proxy?url=' +
              encodeURIComponent(absUrl) +
              (referer ? '&referer=' + encodeURIComponent(referer) : '')
            );
          })
          .join('\n');

        res.status(upstreamRes.statusCode || 200);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.send(rewritten);
      });
    } else {
      res.status(upstreamRes.statusCode || 200);
      if (contentType) res.setHeader('Content-Type', contentType);
      if (upstreamRes.headers['content-length']) {
        res.setHeader('Content-Length', upstreamRes.headers['content-length']);
      }
      if (upstreamRes.headers['content-range']) {
        res.setHeader('Content-Range', upstreamRes.headers['content-range']);
      }
      if (upstreamRes.headers['accept-ranges']) {
        res.setHeader('Accept-Ranges', upstreamRes.headers['accept-ranges']);
      }
      upstreamRes.pipe(res);
    }
  });
});

// Pure ES5-compatible UI for iOS 12 Safari
app.get('/', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>iOS 12 TMDB Stream Player</title>
  <style>
    body {
      margin: 0;
      padding: 14px;
      background: #111;
      color: #f2f2f2;
      font-family: -apple-system, Helvetica, Arial, sans-serif;
    }
    .container {
      max-width: 900px;
      margin: 0 auto;
    }
    h1 {
      font-size: 20px;
      margin: 0 0 12px 0;
    }
    .box {
      background: #1a1a1a;
      border: 1px solid #333;
      border-radius: 8px;
      padding: 12px;
      margin-bottom: 12px;
    }
    label {
      display: block;
      font-size: 13px;
      color: #bbb;
      margin-bottom: 4px;
    }
    input[type="text"], input[type="number"], select {
      width: 100%;
      box-sizing: border-box;
      padding: 10px;
      margin-bottom: 10px;
      font-size: 15px;
      border: 1px solid #444;
      border-radius: 6px;
      background: #222;
      color: #fff;
    }
    .grid {
      display: table;
      width: 100%;
      table-layout: fixed;
    }
    .col {
      display: table-cell;
      padding-right: 8px;
    }
    .col:last-child {
      padding-right: 0;
    }
    button {
      padding: 10px 14px;
      font-size: 14px;
      font-weight: bold;
      border: 0;
      border-radius: 6px;
      background: #0a84ff;
      color: #fff;
      cursor: pointer;
      margin-right: 6px;
      margin-bottom: 6px;
    }
    button.server-btn {
      background: #2c2c2e;
      border: 1px solid #444;
    }
    button.server-btn.active {
      background: #0a84ff;
      border-color: #0a84ff;
    }
    #titleBanner {
      font-size: 16px;
      font-weight: bold;
      margin-bottom: 8px;
      color: #fff;
    }
    #status {
      font-size: 13px;
      color: #bbb;
      margin-bottom: 10px;
      word-break: break-word;
    }
    #serverBar {
      margin-bottom: 10px;
    }
    video, iframe {
      width: 100%;
      height: 58vh;
      max-height: 540px;
      background: #000;
      border: 0;
      border-radius: 8px;
      display: none;
    }
  </style>
</head>
<body>
  <div class="container">
    <h1>iOS 12 TMDB Player</h1>
    <div class="box">
      <label for="mediaInput">Paste TMDB Link, TMDB ID, or IMDb ID (e.g. https://www.themoviedb.org/movie/68721 or 68721 or tt1300854)</label>
      <input type="text" id="mediaInput" placeholder="https://www.themoviedb.org/movie/68721 or 68721">

      <div class="grid">
        <div class="col">
          <label for="mediaType">Type</label>
          <select id="mediaType">
            <option value="movie">Movie</option>
            <option value="tv">TV Show</option>
          </select>
        </div>
        <div class="col">
          <label for="seasonInput">Season (TV)</label>
          <input type="number" id="seasonInput" value="1" min="1">
        </div>
        <div class="col">
          <label for="episodeInput">Episode (TV)</label>
          <input type="number" id="episodeInput" value="1" min="1">
        </div>
      </div>

      <button type="button" id="findBtn">Look Up &amp; Play</button>
      <button type="button" class="server-btn" id="demoMovieBtn">Try Iron Man 3 (68721)</button>
      <button type="button" class="server-btn" id="demoTvBtn">Try GoT S1E1 (1399)</button>
    </div>

    <div id="titleBanner"></div>
    <div id="status">Paste a TMDB link or ID above and tap "Look Up &amp; Play".</div>
    <div id="serverBar"></div>

    <video id="nativeVideo" controls playsinline webkit-playsinline preload="metadata"></video>
    <iframe id="embedFrame" allowfullscreen frameborder="0"></iframe>
  </div>

  <script>
    // Strict ES5 JavaScript for iOS 12 Safari compatibility
    (function () {
      var mediaInput = document.getElementById('mediaInput');
      var mediaType = document.getElementById('mediaType');
      var seasonInput = document.getElementById('seasonInput');
      var episodeInput = document.getElementById('episodeInput');
      var findBtn = document.getElementById('findBtn');
      var demoMovieBtn = document.getElementById('demoMovieBtn');
      var demoTvBtn = document.getElementById('demoTvBtn');
      var titleBanner = document.getElementById('titleBanner');
      var statusEl = document.getElementById('status');
      var serverBar = document.getElementById('serverBar');
      var nativeVideo = document.getElementById('nativeVideo');
      var embedFrame = document.getElementById('embedFrame');

      function getQueryParam(name) {
        var search = window.location.search.substring(1);
        if (!search) return '';
        var pairs = search.split('&');
        for (var i = 0; i < pairs.length; i++) {
          var pair = pairs[i].split('=');
          if (decodeURIComponent(pair[0]) === name) {
            return decodeURIComponent((pair[1] || '').replace(/\+/g, ' '));
          }
        }
        return '';
      }

      function setStatus(msg) {
        statusEl.textContent = msg;
      }

      function stopPlayers() {
        nativeVideo.pause();
        nativeVideo.removeAttribute('src');
        nativeVideo.load();
        nativeVideo.style.display = 'none';
        embedFrame.src = 'about:blank';
        embedFrame.style.display = 'none';
      }

      function highlightButton(activeBtn) {
        var btns = serverBar.getElementsByTagName('button');
        for (var i = 0; i < btns.length; i++) {
          btns[i].className = 'server-btn';
        }
        if (activeBtn) {
          activeBtn.className = 'server-btn active';
        }
      }

      function playNativeStream(streamUrl, referer, btn) {
        stopPlayers();
        highlightButton(btn);
        var proxiedUrl = '/proxy?url=' + encodeURIComponent(streamUrl);
        if (referer) {
          proxiedUrl += '&referer=' + encodeURIComponent(referer);
        }
        nativeVideo.style.display = 'block';
        nativeVideo.src = proxiedUrl;
        nativeVideo.load();
        setStatus('Loaded direct stream in native iOS 12 player. Tap Play if it does not auto-start.');
        var p = nativeVideo.play();
        if (p && typeof p.catch === 'function') {
          p.catch(function () {});
        }
      }

      function playEmbedServer(embedUrl, serverName, btn) {
        stopPlayers();
        highlightButton(btn);
        embedFrame.style.display = 'block';
        embedFrame.src = embedUrl;
        setStatus('Loaded ' + serverName + '. If it stays black or fails on iOS 12, tap another server button above.');
      }

      function renderResult(data) {
        serverBar.innerHTML = '';

        if (data.titleInfo && data.titleInfo.title) {
          var label = data.titleInfo.title;
          if (data.titleInfo.year) label += ' (' + data.titleInfo.year + ')';
          if (data.titleInfo.quality) label += ' [' + data.titleInfo.quality + ']';
          titleBanner.textContent = label;
        } else {
          titleBanner.textContent = (data.media.type === 'tv' ? 'TV Show ID: ' : 'Movie ID: ') + data.media.id +
            (data.media.type === 'tv' ? ' (S' + data.media.season + 'E' + data.media.episode + ')' : '');
        }

        // Sync form inputs with parsed URL values
        mediaType.value = data.media.type;
        seasonInput.value = data.media.season;
        episodeInput.value = data.media.episode;

        var firstEmbedBtn = null;

        if (data.directStream) {
          var nativeBtn = document.createElement('button');
          nativeBtn.type = 'button';
          nativeBtn.className = 'server-btn';
          nativeBtn.textContent = 'Direct iOS 12 Stream (Native)';
          nativeBtn.onclick = function () {
            playNativeStream(data.directStream, data.streamReferer, nativeBtn);
          };
          serverBar.appendChild(nativeBtn);
          playNativeStream(data.directStream, data.streamReferer, nativeBtn);
        }

        if (data.embeds && data.embeds.length) {
          for (var i = 0; i < data.embeds.length; i++) {
            (function (item, idx) {
              var b = document.createElement('button');
              b.type = 'button';
              b.className = 'server-btn';
              b.textContent = item.name;
              b.onclick = function () {
                playEmbedServer(item.url, item.name, b);
              };
              serverBar.appendChild(b);
              if (idx === 0) firstEmbedBtn = { btn: b, item: item };
            })(data.embeds[i], i);
          }
        }

        if (!data.directStream && firstEmbedBtn) {
          playEmbedServer(firstEmbedBtn.item.url, firstEmbedBtn.item.name, firstEmbedBtn.btn);
        }
      }

      function lookupMedia() {
        var raw = mediaInput.value.replace(/^\s+|\s+$/g, '');
        if (!raw) {
          setStatus('Please paste a TMDB link, TMDB ID, or IMDb ID first.');
          return;
        }
        stopPlayers();
        serverBar.innerHTML = '';
        titleBanner.textContent = '';
        setStatus('Looking up title and available streams...');

        var apiUrl = '/api/resolve?q=' + encodeURIComponent(raw) +
          '&type=' + encodeURIComponent(mediaType.value) +
          '&season=' + encodeURIComponent(seasonInput.value || '1') +
          '&episode=' + encodeURIComponent(episodeInput.value || '1');

        var xhr = new XMLHttpRequest();
        xhr.open('GET', apiUrl, true);
        xhr.onreadystatechange = function () {
          if (xhr.readyState !== 4) return;
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              var data = JSON.parse(xhr.responseText);
              renderResult(data);
            } catch (e) {
              setStatus('Error parsing server response.');
            }
          } else {
            setStatus('Lookup failed (' + xhr.status + '): ' + xhr.responseText);
          }
        };
        xhr.send();
      }

      findBtn.onclick = lookupMedia;

      demoMovieBtn.onclick = function () {
        mediaInput.value = 'https://www.themoviedb.org/movie/68721-iron-man-3';
        mediaType.value = 'movie';
        lookupMedia();
      };

      demoTvBtn.onclick = function () {
        mediaInput.value = 'https://www.themoviedb.org/tv/1399-game-of-thrones';
        mediaType.value = 'tv';
        seasonInput.value = '1';
        episodeInput.value = '1';
        lookupMedia();
      };

      // Support passing ?tmdb=68721 or ?url=https://www.themoviedb.org/movie/68721 in the browser URL
      var qParam = getQueryParam('tmdb') || getQueryParam('imdb') || getQueryParam('url') || getQueryParam('q');
      var typeParam = getQueryParam('type');
      var sParam = getQueryParam('season');
      var eParam = getQueryParam('episode');

      if (typeParam === 'tv' || typeParam === 'movie') mediaType.value = typeParam;
      if (sParam) seasonInput.value = sParam;
      if (eParam) episodeInput.value = eParam;

      if (qParam) {
        mediaInput.value = qParam;
        lookupMedia();
      }
    })();
  </script>
</body>
</html>`);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log('iOS 12 TMDB Player listening on port ' + PORT);
});
