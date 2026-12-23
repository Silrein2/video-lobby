# Watch Lobby

A host creates a lobby and uploads a video (plus an optional subtitle file). Viewers join with a QR code or a 6-character code. The video plays on every viewer's own device, in sync with the host. Only the host can play, pause or seek. Viewers can change their own volume (default 50%), turn subtitles on or off (default on) and go fullscreen.

Stack: Vue 3 + Vite, Firebase Anonymous Auth, Realtime Database (lobby and sync state), Storage (one video at a time) and Hosting.

## Setup

1. **Firebase project** (must be on the Blaze plan; Cloud Storage requires it now):
   - Authentication → Sign-in method → enable **Anonymous**
   - **Realtime Database** → create a database (any region)
   - **Storage** → create the default bucket
   - Project settings → add a **Web app** → copy its config
2. `cp .env.example .env.local` and fill it in. Include `VITE_FIREBASE_DATABASE_URL`.
3. `npm install`
4. Deploy the security rules (they enforce "host-only playback", "one lobby at a time" and the 10 GB limit):
   ```bash
   firebase use --add            # pick your project
   firebase deploy --only database,storage
   ```
5. **CORS on the bucket.** iPhone volume control needs this (see "iOS notes"):
   ```bash
   gcloud storage buckets update gs://YOUR_BUCKET --cors-file=cors.json
   # or: gsutil cors set cors.json gs://YOUR_BUCKET
   ```
   You can change `"origin": ["*"]` in `cors.json` to your Hosting domain(s).
6. `npm run dev` for local work. Test on phones through Hosting (`npm run build && firebase deploy --only hosting`). Wake lock and the copy button need HTTPS.

## Routes

| Path | Who | What |
|---|---|---|
| `/` | anyone | Join / Host buttons |
| `/host` | anyone | Create a lobby (or resume yours) |
| `/host/:code` | host | Control room: upload video and subtitles, QR, viewer count, End lobby |
| `/join` | viewer | Type a code |
| `/j/:code` | viewer | Watch (the QR code points here) |

## How it works

**One lobby at a time.** `lock` in the Realtime Database points at the active lobby. While its host is connected (heartbeat every 30 s), nobody else can create a lobby; `/host` shows "another lobby is in progress". The lock frees up when the host presses **End lobby** or has been gone for **5 minutes**. The next host then deletes the previous lobby's data and its video from Storage, so only one video is ever stored.

**Sync.**
- The host's player is the clock. On play, pause, seek, buffering and every 5 s while playing, it writes `{state, position, rate, updatedAt: serverTimestamp}`.
- Each viewer computes where the video should be, using `.info/serverTimeOffset` so phone clocks don't matter, and corrects twice a second:
  - Under 0.08 s off: nothing.
  - Up to 0.7 s off: speeds up or slows down by at most 10%. Pitch is preserved.
  - More than that: jumps straight to the right spot. Each device learns its own seek delay, so it lands in sync.
- Late joiners land at the current position. If a phone comes back from the lock screen, it re-syncs.

**Subtitles.** The host's browser parses SRT, VTT and ASS/SSA files (it handles UTF-8, UTF-16 and old Windows-1252 encodings) and stores the lines in the Realtime Database. Every device draws them with its own overlay rather than `<track>`, so they look the same everywhere and work in iPhone inline playback. ASS styling is dropped; italics are kept.

**Upload checks** (before uploading, in the host's browser):
- Blocks files over 10 GB or 4 hours, and files this browser can't decode.
- Warns about formats some devices can't play: MKV/WebM (iPhone), HEVC/AV1 video, Dolby AC-3 audio (**silent in Chrome/Android**) and very high bitrates.
- The host can still upload after a warning.

Safe conversion for anything that gets a warning:
```bash
ffmpeg -i input.mkv -c:v libx264 -preset medium -crf 22 -c:a aac -b:a 160k -movflags +faststart output.mp4
```

## iOS notes

All iOS browsers are WebKit, so these apply to Chrome on iPhone too. Using Vue doesn't change any of this.

| iOS rule | What the app does |
|---|---|
| Video with sound can't start without a tap | Viewers press **Tap to join**. That single tap unlocks the `<video>` element so the host can start it later. The element is never re-created (`v-show`, not `v-if`). If iOS still blocks a start, a **Tap to resume** button appears. |
| Without `playsinline`, iPhone opens its own player (with play/pause buttons) | `playsinline` is set, there are no native controls, and a transparent layer swallows taps on the video. |
| iPhone can't make a page element fullscreen | iPhone gets a CSS "fill the screen" mode with a rotate hint. Real fullscreen is used on Android, desktop and iPad. |
| `video.volume` is read-only on iPhone/iPad | The audio goes through a Web Audio gain node, so the 0–100% slider (default 50%) works. This **needs the bucket CORS from step 5**. Without it, the app falls back to a mute button plus "use your phone's volume buttons". The app also sets `navigator.audioSession.type = 'playback'` so the ring/silent switch doesn't mute it. |
| Firebase `getAuth()` loads a Google sign-in iframe up front **only on Safari/iOS** and waits for it (can stall on tracking protection, Private Relay, content blockers, filtered networks) | `src/firebase.js` uses `initializeAuth` without the pop-up/redirect resolver: anonymous sign-in never touches that iframe. Sign-in times out after 15 s and lobby loading after 20 s; either one shows a **Couldn't connect** card with Retry and a "Details for the host" line (app version, error code, device/browser string). |
| Vite's default build only covers Safari/iOS 16.4+ | `vite.config.js` lowers syntax to Safari/iOS 15. If the app still can't start (very old device), `index.html` shows a plain "This page couldn't start" message after 12 s instead of a blank page. |
| Lock screen / app switch pauses video and the connection | On return, the AudioContext resumes and playback re-syncs. A screen wake lock is requested while watching. |

**Test on a real iPhone before a real session:**
1. Volume slider changes loudness.
2. Sound works with the silent switch on.
3. Lock the phone, then unlock: it re-syncs.
4. Fullscreen button + rotate.
5. Subtitles toggle.

## Costs

Each viewer streams the whole file from Storage, so download traffic is roughly **viewers × file size** per showing. For example, 20 viewers × 4 GB = 80 GB. Smaller files (720p at about 2.5 Mbps, 1080p at about 5 Mbps) cut cost and buffering.

## Tuning

Every limit and timing lives in `src/constants.js`. A few values are repeated in `database.rules.json` / `storage.rules`, marked "keep in sync":
- 10 GB size limit
- 4-hour duration limit
- 5-minute lock timeout (`300000` ms)

## Tests

`npm test` runs the unit tests for the subtitle parsers, the sync logic and the codec warnings.
