// Single source of truth for app-wide constants.
// Storage/DB rule files repeat a few of these (marked "keep in sync") because rules can't import JS.

export const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev'

// Lobby codes: no 0/O, 1/I/L to avoid misreads when typed from a screen.
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const CODE_LENGTH = 6

// Upload limits (keep in sync: storage.rules)
export const MAX_VIDEO_BYTES = 10 * 1024 ** 3 // 10 GB
export const MAX_VIDEO_SECONDS = 4 * 60 * 60 // 4 hours
export const MAX_SUBTITLE_BYTES = 5 * 1024 ** 2 // 5 MB (parsed in-browser, stored as cues in RTDB)
export const SUBTITLE_EXTENSIONS = ['srt', 'vtt', 'ass', 'ssa']

// Storage layout: one video per host uid; the previous host's file is deleted on takeover.
export const storageVideoPath = (uid) => `media/${uid}/video`

// Host presence / single-lobby lock (keep in sync: database.rules.json uses 300000)
export const LOCK_HEARTBEAT_MS = 30_000
export const LOCK_STALE_MS = 5 * 60_000

// Playback sync
export const HOST_PLAYBACK_HEARTBEAT_MS = 5_000 // host re-publishes position while playing
export const VIEWER_SYNC_TICK_MS = 500
export const DRIFT_IGNORE_S = 0.08 // below this: play at normal rate (phones in one room shouldn't echo)
export const DRIFT_HARD_SEEK_S = 0.7 // above this: jump straight to target (seek lead is self-calibrating)
export const NUDGE_GAIN = 0.5 // speed correction = drift × gain (0.1s behind → 1.05×), capped by NUDGE_MAX
export const NUDGE_MAX = 0.1 // never more than ±10% speed (pitch is preserved by the browser)
export const HARD_SEEK_COOLDOWN_MS = 3_000 // don't seek-loop on slow connections
export const HARD_SEEK_LEAD_S = 0.2 // initial guess; the viewer learns its own seek latency after each jump
export const HARD_SEEK_LEAD_MAX_S = 3

// Viewer defaults
export const DEFAULT_VOLUME = 0.5
export const DEFAULT_SUBTITLES_ON = true

// Connection watchdogs: show an error + Retry instead of an endless "Connecting…"
export const AUTH_TIMEOUT_MS = 15_000
export const CONNECT_TIMEOUT_MS = 20_000

// Upload progress publish throttle (so viewers see "Host is uploading… 45%")
export const UPLOAD_PROGRESS_PUBLISH_MS = 2_000

export const PLAYBACK = Object.freeze({
  PAUSED: 'paused',
  PLAYING: 'playing',
  BUFFERING: 'buffering',
})

export const LOBBY_STATUS = Object.freeze({
  OPEN: 'open',
  ENDED: 'ended',
})
