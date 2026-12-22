// Pure playback-sync math. No DOM, no Firebase: unit-tested in tests/sync.test.js.
import {
  PLAYBACK,
  DRIFT_IGNORE_S,
  DRIFT_HARD_SEEK_S,
  NUDGE_GAIN,
  NUDGE_MAX,
  HARD_SEEK_COOLDOWN_MS,
  HARD_SEEK_LEAD_S,
} from '../constants.js'

/** Proportional speed correction: behind → faster, ahead → slower, capped at ±NUDGE_MAX. */
function nudgedRate(baseRate, drift) {
  const k = Math.max(-NUDGE_MAX, Math.min(NUDGE_MAX, drift * NUDGE_GAIN))
  return baseRate * (1 - k)
}

/**
 * Where the host's video should be right now.
 * @param {{state:string, position:number, rate?:number, updatedAt:number}} playback  RTDB state (updatedAt = server ms)
 * @param {number} serverNow  current server time in ms (Date.now() + serverTimeOffset)
 * @param {number} [duration] clamp to media duration when known
 */
export function expectedPosition(playback, serverNow, duration) {
  if (!playback) return 0
  const base = Number(playback.position) || 0
  let pos = base
  if (playback.state === PLAYBACK.PLAYING && Number.isFinite(playback.updatedAt)) {
    const elapsed = Math.max(0, serverNow - playback.updatedAt) / 1000
    pos = base + elapsed * (Number(playback.rate) || 1)
  }
  if (Number.isFinite(duration) && duration > 0) pos = Math.min(pos, duration)
  return Math.max(0, pos)
}

/**
 * Decide what the viewer's <video> should do.
 * Returns { play: boolean, seekTo: number|null, rate: number }
 */
export function decideCorrection({
  playback, currentTime, serverNow, duration, lastHardSeekAt = 0, now = Date.now(), seekLead = HARD_SEEK_LEAD_S,
}) {
  const baseRate = Number(playback?.rate) || 1
  const target = expectedPosition(playback, serverNow, duration)
  const shouldPlay = playback?.state === PLAYBACK.PLAYING && !(duration && target >= duration - 0.05)

  if (!shouldPlay) {
    // Paused / buffering / ended: hold the frame exactly where the host is.
    const off = Math.abs(currentTime - target)
    return { play: false, seekTo: off > DRIFT_IGNORE_S ? target : null, rate: baseRate, drift: currentTime - target }
  }

  const drift = currentTime - target // + means viewer is ahead
  const abs = Math.abs(drift)

  if (abs >= DRIFT_HARD_SEEK_S) {
    if (now - lastHardSeekAt >= HARD_SEEK_COOLDOWN_MS) {
      const seekTo = duration ? Math.min(target + seekLead, duration) : target + seekLead
      return { play: true, seekTo, rate: baseRate, drift, hardSeek: true }
    }
    // In cooldown: nudge as hard as allowed instead of seek-looping.
    return { play: true, seekTo: null, rate: nudgedRate(baseRate, drift), drift }
  }
  if (abs > DRIFT_IGNORE_S) {
    return { play: true, seekTo: null, rate: nudgedRate(baseRate, drift), drift }
  }
  return { play: true, seekTo: null, rate: baseRate, drift }
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.floor(sec % 60)
  const mm = String(m).padStart(h ? 2 : 1, '0')
  const ss = String(s).padStart(2, '0')
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}
