// Subtitle parsing (SRT, WebVTT, ASS/SSA) into one normalized cue list.
// Cue shape: { s: startSeconds, e: endSeconds, t: plainTextWithNewlines }
// Styling is dropped on purpose; the overlay renders plain text (with <i>/<b>/<u> kept via formatCueHtml).

/** Decode subtitle bytes: UTF-8 (BOM stripped) first, Windows-1252 as fallback for older files. */
export function decodeSubtitleBytes(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  // UTF-16 BOMs
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

export function detectFormat(fileName, text) {
  const ext = (fileName.split('.').pop() || '').toLowerCase()
  if (ext === 'ass' || ext === 'ssa' || /^\s*\[Script Info\]/i.test(text)) return 'ass'
  if (ext === 'vtt' || /^\s*WEBVTT/.test(text)) return 'vtt'
  if (ext === 'srt') return 'srt'
  if (/-->/.test(text)) return 'srt'
  return null
}

export function parseSubtitles(text, format) {
  const normalized = text.replace(/\r\n?/g, '\n')
  let cues
  if (format === 'ass') cues = parseAss(normalized)
  else if (format === 'vtt' || format === 'srt') cues = parseSrtOrVtt(normalized)
  else throw new Error('Unsupported subtitle format')
  cues = cues
    .filter((c) => c.t && Number.isFinite(c.s) && Number.isFinite(c.e) && c.e > c.s)
    .sort((a, b) => a.s - b.s || a.e - b.e)
  return cues
}

// ---------- SRT / VTT ----------

const TS = String.raw`(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})`
const TIMING_RE = new RegExp(`^\\s*${TS}\\s*-->\\s*${TS}`)

function tsToSeconds(h, m, s, ms) {
  const frac = ms ? Number(ms.padEnd(3, '0')) / 1000 : 0
  return Number(h || 0) * 3600 + Number(m) * 60 + Number(s) + frac
}

function parseSrtOrVtt(text) {
  const cues = []
  const blocks = text.split(/\n{2,}/)
  for (const block of blocks) {
    const lines = block.split('\n')
    const idx = lines.findIndex((l) => TIMING_RE.test(l))
    if (idx === -1) continue // header, NOTE, STYLE, REGION, or junk
    const m = lines[idx].match(TIMING_RE)
    const s = tsToSeconds(m[1], m[2], m[3], m[4])
    const e = tsToSeconds(m[5], m[6], m[7], m[8])
    const body = lines
      .slice(idx + 1)
      .join('\n')
      .replace(/<\d{1,2}:\d{2}[:.][\d.:]+>/g, '') // VTT karaoke timestamps
      .replace(/<v(?:\.[^\s>]*)?\s+[^>]*>/gi, '') // <v Speaker>
      .replace(/<\/v>/gi, '')
      .replace(/<c(?:\.[^>]*)?>|<\/c>/gi, '')
      .replace(/<ruby>|<\/ruby>|<rt>.*?<\/rt>/gi, '')
      .replace(/\{\\an?\d+\}/g, '') // SRT files with ASS position tags
      .replace(/<font[^>]*>|<\/font>/gi, '')
      .trim()
    cues.push({ s, e, t: body })
  }
  return cues
}

// ---------- ASS / SSA ----------

function assTime(str) {
  const m = str.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/)
  if (!m) return NaN
  // ASS uses centiseconds: "0:00:01.50" = 1.5s
  const frac = m[4] ? Number(m[4]) / 10 ** m[4].length : 0
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frac
}

function parseAss(text) {
  const cues = []
  let inEvents = false
  let fields = null
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (/^\[.*\]$/.test(line)) {
      inEvents = /^\[events\]$/i.test(line)
      continue
    }
    if (!inEvents) continue
    if (/^format\s*:/i.test(line)) {
      fields = line.slice(line.indexOf(':') + 1).split(',').map((f) => f.trim().toLowerCase())
      continue
    }
    if (!/^dialogue\s*:/i.test(line)) continue
    const f = fields || ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text']
    const rest = line.slice(line.indexOf(':') + 1)
    const parts = []
    let cursor = 0
    for (let i = 0; i < f.length - 1; i++) {
      const comma = rest.indexOf(',', cursor)
      if (comma === -1) break
      parts.push(rest.slice(cursor, comma))
      cursor = comma + 1
    }
    parts.push(rest.slice(cursor)) // Text may contain commas
    const get = (name) => parts[f.indexOf(name)] ?? ''
    let body = get('text')
    if (/\{[^}]*\\p[1-9]/.test(body)) continue // vector drawing, not text
    let italic = false
    body = body
      .replace(/\{([^}]*)\}/g, (_, tags) => {
        // keep italics only: \i1 opens, \i0 closes
        let out = ''
        for (const m of tags.matchAll(/\\i([01])/g)) {
          if (m[1] === '1' && !italic) { out += '<i>'; italic = true }
          if (m[1] === '0' && italic) { out += '</i>'; italic = false }
        }
        return out
      })
      .replace(/\\N|\\n/g, '\n')
      .replace(/\\h/g, ' ')
      .trim()
    if (italic) body += '</i>'
    cues.push({ s: assTime(get('start')), e: assTime(get('end')), t: body })
  }
  return cues
}

// ---------- rendering helpers ----------

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/** Escape everything, then re-allow only bare <i>, <b>, <u> tags. Safe for v-html. */
export function formatCueHtml(text) {
  return text
    .replace(/[&<>"']/g, (c) => ESCAPES[c])
    .replace(/&lt;(\/?)([ibu])&gt;/gi, (_, slash, tag) => `<${slash}${tag.toLowerCase()}>`)
    .replace(/\n/g, '<br>')
}

/** Index of the last cue whose start <= t (cues sorted by start), or -1. */
function lastStartingBefore(cues, t) {
  let lo = 0
  let hi = cues.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (cues[mid].s <= t) { ans = mid; lo = mid + 1 } else hi = mid - 1
  }
  return ans
}

/** All cues active at time t, in start order. Looks back a bounded window for overlapping cues. */
export function activeCues(cues, t, lookBack = 20) {
  if (!cues || !cues.length) return []
  const i = lastStartingBefore(cues, t)
  if (i < 0) return []
  const out = []
  for (let j = i; j >= 0 && j > i - lookBack; j--) {
    if (cues[j].e > t) out.push(cues[j])
  }
  return out.reverse()
}
