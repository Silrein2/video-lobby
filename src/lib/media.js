// Pre-upload checks for the host's video file.
import { MAX_VIDEO_BYTES, MAX_VIDEO_SECONDS } from '../constants.js'

const GB = 1024 ** 3

/**
 * Classify codec strings from the MP4 container into user-facing warnings.
 * Pure function (unit-tested).
 */
export function codecWarnings(codecs) {
  const warnings = []
  for (const c of codecs.video) {
    if (/^(avc1|avc3)/.test(c)) continue
    if (/^(hvc1|hev1)/.test(c)) warnings.push('Video is HEVC (H.265). Plays on iPhone/Mac, but may show a black screen on some Android phones and Windows PCs. H.264 is the safe choice.')
    else if (/^av01/.test(c)) warnings.push('Video is AV1. Older iPhones (before iPhone 15 Pro) and older PCs can\'t play it. H.264 is the safe choice.')
    else if (/^vp09/.test(c)) warnings.push('Video is VP9 in MP4. Support on iPhones is unreliable. H.264 is the safe choice.')
    else warnings.push(`Unusual video codec (${c}). It may not play on every device.`)
  }
  for (const c of codecs.audio) {
    if (/^mp4a/.test(c)) continue
    if (/^(ac-3|ec-3)/.test(c)) warnings.push('Audio is Dolby (AC-3/E-AC-3). Chrome and most Android phones will play it with NO SOUND. Re-encode audio to AAC.')
    else if (/^opus/i.test(c)) warnings.push('Audio is Opus. Fine on modern browsers, but older iPhones may play it silently. AAC is the safe choice.')
    else warnings.push(`Unusual audio codec (${c}). Some devices may play it silently.`)
  }
  if (!codecs.audio.length) warnings.push('No audio track found.')
  return warnings
}

/** Read codec strings from an MP4/MOV file without loading it all (follows box offsets). */
async function probeMp4Codecs(file) {
  const { createFile, MP4BoxBuffer } = await import('mp4box')
  return new Promise((resolve) => {
    const mp4 = createFile()
    let settled = false
    const finish = (v) => { if (!settled) { settled = true; resolve(v) } }
    mp4.onReady = (info) => {
      finish({
        video: (info.videoTracks || []).map((t) => t.codec),
        audio: (info.audioTracks || []).map((t) => t.codec),
        fastStart: null,
      })
    }
    mp4.onError = () => finish(null)
    ;(async () => {
      const CHUNK = 1024 * 1024
      let offset = 0
      for (let reads = 0; reads < 64 && !settled && offset < file.size; reads++) {
        const ab = await file.slice(offset, offset + CHUNK).arrayBuffer()
        const next = mp4.appendBuffer(MP4BoxBuffer.fromArrayBuffer(ab, offset))
        offset = next > offset ? next : offset + ab.byteLength
      }
      if (!settled) { mp4.flush(); setTimeout(() => finish(null), 50) }
    })().catch(() => finish(null))
  })
}

/** Load metadata in a throwaway <video> to get duration and confirm THIS browser can decode it. */
function probeElement(file, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const v = document.createElement('video')
    v.preload = 'metadata'
    v.muted = true
    v.playsInline = true
    const done = (result) => {
      clearTimeout(timer)
      v.removeAttribute('src')
      v.load()
      URL.revokeObjectURL(url)
      resolve(result)
    }
    const timer = setTimeout(() => done({ ok: false, reason: 'timeout' }), timeoutMs)
    v.onloadedmetadata = () => done({ ok: true, duration: v.duration, width: v.videoWidth, height: v.videoHeight })
    v.onerror = () => done({ ok: false, reason: 'decode' })
    v.src = url
  })
}

/**
 * @returns {Promise<{errors:string[], warnings:string[], duration?:number, width?:number, height?:number}>}
 */
export async function probeVideo(file) {
  const errors = []
  const warnings = []
  const ext = (file.name.split('.').pop() || '').toLowerCase()

  if (file.size > MAX_VIDEO_BYTES) {
    errors.push(`File is ${(file.size / GB).toFixed(2)} GB; the limit is ${MAX_VIDEO_BYTES / GB} GB.`)
    return { errors, warnings }
  }

  const el = await probeElement(file)
  if (!el.ok) {
    errors.push(
      el.reason === 'timeout'
        ? 'Timed out reading the video. The file may be damaged.'
        : 'This browser can\'t play this file. Convert it to MP4 (H.264 video + AAC audio).',
    )
    return { errors, warnings }
  }
  if (!Number.isFinite(el.duration) || el.duration <= 0) {
    errors.push('Could not read the video length.')
  } else if (el.duration > MAX_VIDEO_SECONDS + 1) {
    errors.push(`Video is ${(el.duration / 3600).toFixed(2)} hours; the limit is ${MAX_VIDEO_SECONDS / 3600} hours.`)
  }
  if (!el.width) warnings.push('No video picture detected (audio-only file?).')

  if (ext === 'mkv' || ext === 'webm' || /matroska|webm/.test(file.type)) {
    warnings.push(`${ext.toUpperCase()} files don't play on iPhones/iPads. Convert to MP4 (H.264 + AAC) if any viewers use Apple devices.`)
  } else if (['mp4', 'm4v', 'mov'].includes(ext) || /mp4|quicktime/.test(file.type)) {
    const codecs = await probeMp4Codecs(file)
    if (codecs) warnings.push(...codecWarnings(codecs))
  }

  const mbps = (file.size * 8) / (el.duration || 1) / 1e6
  if (mbps > 12) warnings.push(`High bitrate (~${mbps.toFixed(0)} Mbps). Viewers on mobile data may buffer; ~5 Mbps (1080p) or ~2.5 Mbps (720p) streams smoothly.`)

  return { errors, warnings, duration: el.duration, width: el.width, height: el.height }
}
