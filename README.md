# Muzo Data streaming add-on for BitChord

This is a small Node.js HTTP add-on for BitChord. It searches Muzo Data's YouTube Music catalogue, resolves a lossless stream, and proxies audio with byte-range support so seeking works. The Muzo API key stays on the server.

The manifest sets `allowDownloads: 0`: BitChord can use this source for playback, but it will choose another source for offline downloads.

## Run locally

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env` and set `MUZO_KEY` to your own Muzo Data key. Keep `.env` private; never commit it.
3. In PowerShell, start the server:

   ```powershell
   $env:MUZO_KEY = 'your-key-here'
   $env:ADDON_PATH_SECRET = 'choose-a-long-random-path-secret'
   npm start
   ```

   `npm start` uses Node directly; there are no package dependencies.

4. In BitChord → Settings → Sources → Add an addon, enter:

   ```text
   http://YOUR-COMPUTER-IP:8787/choose-a-long-random-path-secret
   ```

   Use `http://localhost:8787/...` when BitChord runs on the same device. For a different phone, both devices need to be on a trusted network and the server port must be reachable.

## Deploy on Render

1. Push this folder to a GitHub repository.
2. In Render, choose **New → Blueprint** and select that repository. Render reads `render.yaml` and creates the Node web service.
3. When prompted, enter your Muzo Data key for `MUZO_KEY`. Render generates `ADDON_PATH_SECRET` for you; keep both values private.
4. Wait for the deploy to become healthy. Render gives the service an HTTPS address like `https://muzo-bitchord-addon.onrender.com`.
5. Add this URL in BitChord → Settings → Sources → Add an addon:

   ```text
   https://muzo-bitchord-addon.onrender.com/YOUR_ADDON_PATH_SECRET
   ```

   Replace the host and path with the actual values from Render's service details and environment settings.

The secret path is a basic access barrier; it is not BitChord's hardware-backed add-on authentication. Do not publish the endpoint as an unrestricted shared service because every stream lookup spends your Muzo quota. Render's free instances may sleep when idle, so the first request after inactivity can take longer.

## Notes

- BitChord's add-on API uses `GET /manifest.json`, `GET /search?q=...`, and `GET /stream/{11-character-video-id}`.
- Muzo's search response can evolve. If BitChord reports that the add-on is healthy but returns no tracks, inspect a response from `/api/v1/ytm/search` and adjust the field mapping in `server.mjs` (`getVideoId`, `getTitle`, `getArtist`, and related helpers).
- Muzo documents `/stream/lossless` as a JSON response containing a URL. This server proxies that URL because the endpoint may require the Muzo API key for audio requests, while BitChord opens the returned URL without custom authorization headers.
- Use the API only for playback you are authorized to access, and follow [Muzo's terms](https://data.kouzu.in/terms) and the underlying sources' terms.
