# Trailer Render Worker

A tiny headless-browser service that loads a trailer page in a real, modern
Chromium, clicks play the same way the iOS app's injected JS does, and hands
back the resolved video stream URL — so iOS 12's old WebKit never has to run
the trailer host's own page JS.

## Deploying on Render

1. Push this folder to a GitHub repo.
2. On Render: **New > Web Service**, connect the repo. Render will read
   `render.yaml` automatically (Node env, `npm install` as build command,
   `npm start` as start command). Free plan is fine for testing.
3. First deploy will take a couple minutes longer than usual — Playwright
   downloads a Chromium binary as part of `npm install` (see
   `postinstall` in `package.json`).
4. Once live, you'll get a URL like `https://your-service.onrender.com`.

## Testing from iOS 12 Safari

Open this directly in Safari on the iOS 12 device:

```
https://your-service.onrender.com/trailer?url=<the trailer page URL, URL-encoded>
```

Example:

```
https://your-service.onrender.com/trailer?url=https%3A%2F%2Fexample-trailer-host.com%2Fembed%2F12345
```

It returns a minimal HTML page with `<video autoplay controls>` pointed at
the resolved stream. If it can't find a playable stream within ~20 seconds,
it returns an error page saying so (including whatever raw src it did see,
to help debug).

## Using it as JSON instead (for later, once wiring into the app)

```
GET /resolve?url=<trailer page URL>
```

Returns:

```json
{ "ok": true, "streamUrl": "https://.../playlist.m3u8", "playing": true }
```

## Notes / things to tune once you see real results

- `MAX_WAIT_MS` (currently 20s) — raise if slower trailer hosts need more time
  to start playback.
- The play-button selector list (`SEL` in `server.js`) is copied from the
  native app's `Trailer.swift` script. If a given trailer host uses a button
  class that isn't in the list, add it there.
- Network sniffing (`.m3u8`/`.mp4` regex) is a backup for cases where the
  `<video>` element's `currentSrc` is a `blob:` URL (common with
  MSE-based players) — a blob URL only exists in that browser's memory and
  is useless to hand to iOS, so the sniffed network request is used instead.
- This never touches or needs your Supabase RPC / API keys — you resolve the
  trailer-host URL yourself and pass it in as `?url=`.
