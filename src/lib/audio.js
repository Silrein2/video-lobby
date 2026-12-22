// Per-device volume for the viewer's <video>.
//
// Desktop/Android: video.volume works → 'native' mode.
// iPhone/iPad: video.volume is read-only (always 1), so a 0–100% slider needs Web Audio:
//   <video crossorigin> → MediaElementSource → GainNode → speakers   ('webaudio' mode)
// That requires CORS on the Storage bucket (cors.json). If the CORS load fails, the viewer
// reloads the video without crossorigin and we fall back to mute-only ('mute-only' mode:
// the phone's hardware volume buttons still work).

export function createVolumeController(video, { volumeLocked }) {
  let mode = volumeLocked ? 'webaudio' : 'native'
  let ctx = null
  let gain = null
  let source = null
  let volume = 1
  let muted = false

  function apply() {
    if (mode === 'native') {
      video.muted = muted
      video.volume = volume
    } else if (mode === 'webaudio' && gain) {
      video.muted = false
      gain.gain.value = muted ? 0 : volume
    } else {
      // webaudio not wired yet, or mute-only
      video.muted = muted
    }
  }

  return {
    get mode() { return mode },
    get needsCors() { return mode === 'webaudio' },

    /** Call inside the "Tap to join" handler (user gesture) so iOS allows audio. */
    unlockInGesture() {
      if (mode !== 'webaudio' || ctx) return
      try {
        // Without this, Web Audio is silenced by the iPhone's ring/silent switch.
        if (navigator.audioSession) navigator.audioSession.type = 'playback'
        const AC = window.AudioContext || window.webkitAudioContext
        ctx = new AC()
        ctx.resume?.()
      } catch {
        mode = 'mute-only'
      }
      apply()
    },

    /** Call once the video has loaded metadata with crossorigin set (CORS succeeded). */
    attachAfterCorsLoad() {
      if (mode !== 'webaudio' || !ctx || source) return
      try {
        source = ctx.createMediaElementSource(video)
        gain = ctx.createGain()
        source.connect(gain).connect(ctx.destination)
      } catch {
        mode = 'mute-only'
      }
      apply()
    },

    /** CORS failed: give up on Web Audio (must be called before attachAfterCorsLoad ran). */
    fallbackToMuteOnly() {
      if (source) return // already wired; can't un-wire a MediaElementSource
      mode = 'mute-only'
      apply()
    },

    /** iOS suspends the AudioContext on interruptions (calls, app switch). */
    resume() {
      if (ctx && ctx.state !== 'running') ctx.resume?.().catch(() => {})
    },

    setVolume(v) { volume = Math.min(1, Math.max(0, v)); apply() },
    setMuted(m) { muted = Boolean(m); apply() },
  }
}
