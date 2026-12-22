import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expectedPosition, decideCorrection, formatTime } from '../src/lib/sync.js'
import { codecWarnings } from '../src/lib/media.js'

const playing = (position, updatedAt, rate = 1) => ({ state: 'playing', position, updatedAt, rate })

test('expectedPosition extrapolates only while playing, clamps to duration', () => {
  assert.equal(expectedPosition(playing(10, 1000), 3000), 12)
  assert.equal(expectedPosition(playing(10, 1000, 2), 3000), 14)
  assert.equal(expectedPosition({ state: 'paused', position: 10, updatedAt: 0 }, 99999), 10)
  assert.equal(expectedPosition(playing(10, 1000), 999999, 20), 20)
  assert.equal(expectedPosition(playing(10, 5000), 3000), 10) // clock skew never rewinds
})

test('in sync → normal rate, no seek', () => {
  const r = decideCorrection({ playback: playing(10, 0), currentTime: 10.05, serverNow: 0 })
  assert.deepEqual([r.play, r.seekTo, r.rate], [true, null, 1])
})

test('small drift → proportional nudge, capped', () => {
  const ahead = decideCorrection({ playback: playing(10, 0), currentTime: 10.1, serverNow: 0 })
  assert.ok(Math.abs(ahead.rate - 0.95) < 1e-9)
  const behind = decideCorrection({ playback: playing(10, 0), currentTime: 9.5, serverNow: 0 })
  assert.ok(Math.abs(behind.rate - 1.1) < 1e-9)
})

test('large drift → hard seek with lead, then cooldown nudges instead', () => {
  const r = decideCorrection({ playback: playing(100, 0), currentTime: 10, serverNow: 0, now: 10000, lastHardSeekAt: 0 })
  assert.equal(r.seekTo, 100.2)
  assert.equal(r.hardSeek, true)
  const learned = decideCorrection({ playback: playing(100, 0), currentTime: 10, serverNow: 0, now: 10000, seekLead: 0.7 })
  assert.equal(learned.seekTo, 100.7)
  const r2 = decideCorrection({ playback: playing(100, 0), currentTime: 10, serverNow: 0, now: 10000, lastHardSeekAt: 9000 })
  assert.equal(r2.seekTo, null)
  assert.ok(Math.abs(r2.rate - 1.1) < 1e-9)
})

test('paused/buffering → stop and hold host frame', () => {
  const r = decideCorrection({ playback: { state: 'buffering', position: 50, updatedAt: 0 }, currentTime: 52, serverNow: 0 })
  assert.equal(r.play, false)
  assert.equal(r.seekTo, 50)
  const r2 = decideCorrection({ playback: { state: 'paused', position: 50, updatedAt: 0 }, currentTime: 50.05, serverNow: 0 })
  assert.equal(r2.seekTo, null)
})

test('at end of media → do not play', () => {
  const r = decideCorrection({ playback: playing(99, 0), currentTime: 99, serverNow: 5000, duration: 100 })
  assert.equal(r.play, false)
})

test('formatTime', () => {
  assert.equal(formatTime(5), '0:05')
  assert.equal(formatTime(65), '1:05')
  assert.equal(formatTime(3725), '1:02:05')
})

test('codecWarnings flags Dolby audio, HEVC, passes H.264/AAC', () => {
  assert.deepEqual(codecWarnings({ video: ['avc1.640028'], audio: ['mp4a.40.2'] }), [])
  const w = codecWarnings({ video: ['hvc1.1.6.L120.90'], audio: ['ac-3'] })
  assert.equal(w.length, 2)
  assert.match(w[0], /HEVC/)
  assert.match(w[1], /NO SOUND/)
})
