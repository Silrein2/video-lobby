// Feature detection for the iOS/WebKit quirks this app works around.

/** iPhone/iPad (incl. iPadOS that reports itself as a Mac). All iOS browsers are WebKit. */
export const isAppleMobile =
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))

/** iOS ignores HTMLMediaElement.volume (always 1). Detect by writing and reading back. */
export function mediaVolumeIsLocked() {
  try {
    const v = document.createElement('video')
    v.volume = 0.5
    return Math.abs(v.volume - 0.5) > 0.01
  } catch {
    return true
  }
}

/** Element fullscreen (Fullscreen API). False on iPhone, where only <video> can go native-fullscreen. */
export function elementFullscreenSupported() {
  return Boolean(document.fullscreenEnabled || document.webkitFullscreenEnabled)
}

export function requestElementFullscreen(el) {
  const fn = el.requestFullscreen || el.webkitRequestFullscreen
  return fn ? Promise.resolve(fn.call(el)) : Promise.reject(new Error('unsupported'))
}

export function exitElementFullscreen() {
  const fn = document.exitFullscreen || document.webkitExitFullscreen
  return fn ? Promise.resolve(fn.call(document)) : Promise.resolve()
}

export function currentFullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null
}

/** Keep the screen awake while watching (iOS 16.4+, Chrome). Returns release(). */
export async function keepAwake() {
  let lock = null
  const acquire = async () => {
    try {
      if ('wakeLock' in navigator && document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen')
    } catch { /* not allowed / unsupported: ignore */ }
  }
  const onVis = () => { if (document.visibilityState === 'visible') acquire() }
  await acquire()
  document.addEventListener('visibilitychange', onVis)
  return () => {
    document.removeEventListener('visibilitychange', onVis)
    lock?.release?.().catch(() => {})
  }
}
