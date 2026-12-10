const express = require('express');
const { chromium } = require('playwright');

const app = express();
const PORT = process.env.PORT || 3000;

// How long we're willing to wait for a trailer page to start playing before giving up.
const MAX_WAIT_MS = 20000;
const POLL_MS = 250;

// Same idea as the native app's injected JS: look for the longest real <video> on the page
// (ignoring tiny/short preroll ads), try to click common play-button selectors, and wait
// until something is actually playing before we read its src.
const EXTRACT_SCRIPT = `
(function () {
  function best() {
    var vs = document.getElementsByTagName('video'), b = null;
    for (var i = 0; i < vs.length; i++) {
      var d = vs[i].duration;
      if (!isFinite(d) || d < 10) continue;
      if (!b || d > b.duration) b = vs[i];
    }
    // fall back to any <video> at all if none report a usable duration yet
    if (!b && vs.length) b = vs[0];
    return b;
  }
  function anyPlaying() {
    var vs = document.getElementsByTagName('video');
    for (var i = 0; i < vs.length; i++) {
      if (!vs[i].paused && !vs[i].ended && vs[i].readyState > 2) return true;
    }
    return false;
  }
  function visible(el) {
    var r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  }
  function clickEl(el) {
    try {
      var r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (t) {
        var C = (t.indexOf('pointer') === 0 && window.PointerEvent) ? PointerEvent : MouseEvent;
        el.dispatchEvent(new C(t, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y }));
      });
    } catch (e) {}
  }
  var SEL = ['.jw-icon-display', '.vjs-big-play-button', '.plyr__control--overlaid', '.ytp-large-play-button',
             '.play-button', '.play-btn', '.btn-play', '#play', '[class*="play-button"]', '[class*="PlayButton"]',
             '[class*="big-play"]', '[aria-label*="play" i]', '[title*="play" i]', 'button[class*="play"]', 'div[class*="play"]'];
  window.__bbtvTick = function () {
    if (anyPlaying()) return true;
    var v = best();
    if (v && v.paused) {
      try { var p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
    }
    for (var i = 0; i < SEL.length; i++) {
      var els;
      try { els = document.querySelectorAll(SEL[i]); } catch (e) { continue; }
      for (var j = 0; j < els.length; j++) {
        if (visible(els[j])) { clickEl(els[j]); break; }
      }
    }
    return anyPlaying();
  };
  window.__bbtvSrc = function () {
    var v = best();
    if (!v) return null;
    return v.currentSrc || v.src || null;
  };
})();
`;

async function extractStreamUrl(pageUrl) {
  const browser = await chromium.launch({
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  try {
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 720 },
    });
    const page = await context.newPage();

    // Also watch the network directly — some players never expose currentSrc cleanly
    // (blob: URLs from MSE, for instance), so a sniffed .m3u8/.mp4 request is a useful backup.
    let sniffedUrl = null;
    page.on('request', (req) => {
      const url = req.url();
      if (!sniffedUrl && /\.(m3u8|mp4)(\?|$)/i.test(url)) {
        sniffedUrl = url;
      }
    });

    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.addScriptTag({ content: EXTRACT_SCRIPT });

    const start = Date.now();
    let playing = false;
    while (Date.now() - start < MAX_WAIT_MS) {
      try {
        playing = await page.evaluate(() => window.__bbtvTick && window.__bbtvTick());
      } catch (e) {
        playing = false;
      }
      if (playing) break;
      await page.waitForTimeout(POLL_MS);
    }

    let streamUrl = null;
    try {
      streamUrl = await page.evaluate(() => window.__bbtvSrc && window.__bbtvSrc());
    } catch (e) {}

    // A blob: URL only means something inside the page's own memory (MSE) — useless to iOS 12
    // outside this browser. Prefer whatever we sniffed on the network in that case.
    if (!streamUrl || streamUrl.startsWith('blob:')) {
      streamUrl = sniffedUrl || streamUrl;
    }

    return { ok: !!streamUrl && !streamUrl.startsWith('blob:'), streamUrl, playing };
  } finally {
    await browser.close();
  }
}

app.get('/health', (req, res) => res.json({ ok: true }));

// GET /trailer?url=<trailer page URL>
// Returns a minimal HTML page with <video src="..."> pointed at the resolved stream,
// so iOS 12 Safari can just tap the link and test playback directly.
app.get('/trailer', async (req, res) => {
  const pageUrl = req.query.url;
  if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) {
    res.status(400).send('Missing or invalid ?url= query param.');
    return;
  }

  try {
    const result = await extractStreamUrl(pageUrl);
    if (!result.ok) {
      res.status(502).send(
        `<!doctype html><html><body style="font-family:sans-serif;padding:20px">` +
          `<h3>Could not resolve a stream URL</h3>` +
          `<p>playing detected: ${result.playing}</p>` +
          `<p>raw src seen: ${result.streamUrl || '(none)'}</p>` +
          `</body></html>`
      );
      return;
    }

    const safeSrc = result.streamUrl.replace(/"/g, '%22');
    res.set('Content-Type', 'text/html');
    res.send(`<!doctype html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>html,body{margin:0;height:100%;background:#000}video{width:100%;height:100%}</style>
</head>
<body>
  <video src="${safeSrc}" controls autoplay playsinline webkit-playsinline></video>
</body>
</html>`);
  } catch (err) {
    res.status(500).send(`<pre>${String(err && err.stack ? err.stack : err)}</pre>`);
  }
});

// GET /resolve?url=<trailer page URL> — same resolution, but plain JSON instead of HTML.
// Useful once you're ready to wire this into the app instead of testing by hand.
app.get('/resolve', async (req, res) => {
  const pageUrl = req.query.url;
  if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) {
    res.status(400).json({ ok: false, error: 'Missing or invalid ?url= query param.' });
    return;
  }
  try {
    const result = await extractStreamUrl(pageUrl);
    res.status(result.ok ? 200 : 502).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err) });
  }
});

app.listen(PORT, () => {
  console.log(`Render worker listening on port ${PORT}`);
});
