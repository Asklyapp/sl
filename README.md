# iOS 12 TMDB Player & Resolver (Render Web Service)

Paste any TMDB link (e.g., `https://www.themoviedb.org/movie/68721`), TMDB ID (`68721`), or IMDb ID (`tt1300854`) to look up the title, extract direct `.m3u8`/`.mp4` streams for iOS 12's native `<video>` player when available, and switch between multiple embed servers (`VidSrc.pm`, `VidSrc.to`, `AutoEmbed`, `VidFast`, `VidLink`, `VidSrc.sh`).

## Deploy to Render
1. Push `package.json`, `server.js`, and `README.md` to the root of a GitHub repository.
2. Create a new **Web Service** on Render connected to that repo:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
3. Optional Environment Variable:
   - `RESOLVER_API`: If you host a custom JSON stream extractor API, set this to e.g. `https://your-extractor.onrender.com/api/{type}/{id}/{season}/{episode}` so the player automatically extracts `.m3u8` streams into iOS 12's native `<video>` player first.

## Test URLs on Your iPad
- Open `https://YOUR-SERVICE.onrender.com/` and paste a TMDB link or tap **Try Iron Man 3 (68721)**.
- Or pass a TMDB link/ID straight in the URL:
  - Movie: `https://YOUR-SERVICE.onrender.com/?tmdb=https://www.themoviedb.org/movie/68721`
  - TV Episode: `https://YOUR-SERVICE.onrender.com/?tmdb=https://www.themoviedb.org/tv/1399&season=1&episode=1`
