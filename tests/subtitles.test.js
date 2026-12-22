import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSubtitles, detectFormat, decodeSubtitleBytes, activeCues, formatCueHtml } from '../src/lib/subtitles.js'

const SRT = `1
00:00:01,000 --> 00:00:03,500
Hello <i>there</i>

2
00:00:04,000 --> 00:00:06,000
{\\an8}Line one
Line two

3
01:02:03,4 --> 01:02:05,000
Late cue
`

test('SRT parses times, multi-line, strips ASS tags', () => {
  const cues = parseSubtitles(SRT.replace(/\n/g, '\r\n'), detectFormat('a.srt', SRT))
  assert.equal(cues.length, 3)
  assert.deepEqual(cues[0], { s: 1, e: 3.5, t: 'Hello <i>there</i>' })
  assert.equal(cues[1].t, 'Line one\nLine two')
  assert.equal(cues[2].s, 3723.4)
})

const VTT = `WEBVTT - title

NOTE this is a note

STYLE
::cue { color: red }

intro
00:01.000 --> 00:02.000 align:start position:10%
<v Bob>Hi</v> <c.yellow>you</c>

00:00:02.500 --> 00:00:04.000
<00:00:02.700>Karaoke
`

test('VTT skips header/NOTE/STYLE, handles mm:ss, ids, settings, voice tags', () => {
  const cues = parseSubtitles(VTT, detectFormat('a.vtt', VTT))
  assert.equal(cues.length, 2)
  assert.deepEqual(cues[0], { s: 1, e: 2, t: 'Hi you' })
  assert.equal(cues[1].t, 'Karaoke')
})

const ASS = `[Script Info]
Title: test

[V4+ Styles]
Format: Name, Fontname
Style: Default,Arial

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.50,0:00:03.00,Default,,0,0,0,,{\\pos(10,10)}Hello, world\\NSecond line
Comment: 0,0:00:02.00,0:00:03.00,Default,,0,0,0,,ignored
Dialogue: 0,0:00:05.00,0:00:06.00,Default,,0,0,0,,{\\i1}Italic{\\i0} normal\\hspace
Dialogue: 0,0:00:07.00,0:00:08.00,Default,,0,0,0,,{\\p1}m 0 0 l 100 0
`

test('ASS: commas in text, \\N, italics, comments and drawings skipped', () => {
  const cues = parseSubtitles(ASS, detectFormat('x.ass', ASS))
  assert.equal(cues.length, 2)
  assert.deepEqual(cues[0], { s: 1.5, e: 3, t: 'Hello, world\nSecond line' })
  assert.equal(cues[1].t, '<i>Italic</i> normal space')
})

test('decode: UTF-8 BOM and Windows-1252 fallback', () => {
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, 0x48, 0x69])
  assert.equal(decodeSubtitleBytes(bom), 'Hi')
  const latin = new Uint8Array([0x63, 0x61, 0x66, 0xe9]) // "café" in cp1252
  assert.equal(decodeSubtitleBytes(latin), 'café')
})

test('activeCues handles overlap and gaps', () => {
  const cues = [
    { s: 0, e: 10, t: 'long' },
    { s: 2, e: 3, t: 'short' },
    { s: 12, e: 13, t: 'later' },
  ]
  assert.deepEqual(activeCues(cues, 2.5).map((c) => c.t), ['long', 'short'])
  assert.deepEqual(activeCues(cues, 11).map((c) => c.t), [])
  assert.deepEqual(activeCues(cues, 12).map((c) => c.t), ['later'])
  assert.deepEqual(activeCues(cues, -1), [])
})

test('formatCueHtml escapes everything except i/b/u', () => {
  assert.equal(formatCueHtml('<i>a</i> <script>x</script>\n&'), '<i>a</i> &lt;script&gt;x&lt;/script&gt;<br>&amp;')
  assert.equal(formatCueHtml('<b onclick="x">no</b>'), '&lt;b onclick=&quot;x&quot;&gt;no</b>')
})
