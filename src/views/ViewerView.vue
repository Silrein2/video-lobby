<script setup>
// Viewer: watches the host's video in sync. Viewers cannot play/pause/seek; they only control
// their own volume, subtitles on/off, and fullscreen.
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { ensureSignedIn } from '../firebase.js'
import { startServerClock, serverNow, watchLobby, watchLock, watchSubtitles, joinAsViewer } from '../lib/lobby.js'
import { decideCorrection, formatTime } from '../lib/sync.js'
import { createVolumeController } from '../lib/audio.js'
import { normalizeCode } from '../lib/code.js'
import {
  mediaVolumeIsLocked, elementFullscreenSupported, requestElementFullscreen, exitElementFullscreen,
  currentFullscreenElement, keepAwake,
} from '../lib/platform.js'
import {
  PLAYBACK, LOBBY_STATUS, VIEWER_SYNC_TICK_MS, DEFAULT_VOLUME, DEFAULT_SUBTITLES_ON, HARD_SEEK_LEAD_S, HARD_SEEK_LEAD_MAX_S,
} from '../constants.js'
import SubtitleOverlay from '../components/SubtitleOverlay.vue'
import ConnectError from '../components/ConnectError.vue'
import { useLoadTimeout, describeConnectError } from '../lib/watchdog.js'

const props = defineProps({ code: { type: String, required: true } })
const code = computed(() => normalizeCode(props.code))

const lobby = ref(undefined)
const lock = ref(undefined)
const cues = ref([])
const connError = ref('')
const connErrorCode = ref('')

const videoEl = ref(null)
const wrapEl = ref(null)
const joined = ref(false)
const needsTap = ref(false)
const playError = ref('')
const loading = ref(false)
const currentTime = ref(0)
const duration = ref(0)
const drift = ref(0)

// Per-device preferences (defaults per spec: subtitles on, volume 50%)
const volume = ref(Math.round(DEFAULT_VOLUME * 100))
const muted = ref(false)
const subsOn = ref(DEFAULT_SUBTITLES_ON)
const volumeMode = ref('native') // 'native' | 'webaudio' | 'mute-only'

const fsMode = ref('none') // 'none' | 'native' | 'pseudo'
const controlsVisible = ref(true)

let vc = null // volume controller
let presence = null
let releaseWake = null
let ticker = null
let hideTimer = null
let currentSrc = ''
let corsFallbackDone = false
let lastHardSeekAt = 0
let seekLead = HARD_SEEK_LEAD_S // learned per device: how far ahead to aim so we land in sync after a jump
let calibratePending = false
const unsubs = []

// ---------- lobby state ----------

const loadTimedOut = useLoadTimeout(() => !connError.value && (lobby.value === undefined || lock.value === undefined))

const state = computed(() => {
  if (connError.value) return 'error'
  if (lobby.value === undefined || lock.value === undefined) return loadTimedOut.value ? 'timeout' : 'loading'
  if (!lobby.value) return 'notfound'
  if (lobby.value.status === LOBBY_STATUS.ENDED || (lock.value && lock.value.code !== code.value)) return 'ended'
  return 'ok'
})

const playback = computed(() => lobby.value?.playback || null)
const hasVideo = computed(() => Boolean(lobby.value?.video?.url))
const hostOnline = computed(() => lobby.value?.hostOnline !== false)

const overlayMessage = computed(() => {
  if (!joined.value) return ''
  if (playError.value) return playError.value
  if (!hasVideo.value) {
    const up = lobby.value?.upload
    return up ? `Host is uploading the video… ${up.pct ?? 0}%` : 'Waiting for the host to choose a video…'
  }
  if (loading.value) return 'Loading video…'
  if (playback.value?.state === PLAYBACK.BUFFERING) return 'Host is buffering…'
  if (playback.value?.state === PLAYBACK.PAUSED && (playback.value.position || 0) < 0.5) return 'Waiting for the host to start…'
  return ''
})

const syncLabel = computed(() => {
  if (!joined.value || !hasVideo.value || playback.value?.state !== PLAYBACK.PLAYING) return ''
  return Math.abs(drift.value) < 0.3 ? 'In sync' : 'Syncing…'
})

// ---------- lifecycle ----------

onMounted(async () => {
  vc = createVolumeController(videoEl.value, { volumeLocked: mediaVolumeIsLocked() })
  volumeMode.value = vc.mode
  vc.setVolume(volume.value / 100)
  vc.setMuted(muted.value)

  document.addEventListener('visibilitychange', onVisibility)
  document.addEventListener('fullscreenchange', onFsChange)
  document.addEventListener('webkitfullscreenchange', onFsChange)

  try {
    await ensureSignedIn()
    startServerClock()
    unsubs.push(watchLobby(code.value, (l, err) => {
      if (err) { connError.value = describeConnectError(err); connErrorCode.value = err.code || '' }
      else lobby.value = l
    }))
    unsubs.push(watchLock((l) => { lock.value = l }))
    unsubs.push(watchSubtitles(code.value, (c) => { cues.value = c }))
  } catch (err) {
    connError.value = describeConnectError(err)
    connErrorCode.value = err?.code || ''
  }
  ticker = setInterval(applySync, VIEWER_SYNC_TICK_MS)
})

onBeforeUnmount(() => {
  unsubs.forEach((u) => u())
  presence?.stop()
  releaseWake?.()
  clearInterval(ticker)
  clearTimeout(hideTimer)
  document.removeEventListener('visibilitychange', onVisibility)
  document.removeEventListener('fullscreenchange', onFsChange)
  document.removeEventListener('webkitfullscreenchange', onFsChange)
  document.documentElement.classList.remove('no-scroll')
})

function onVisibility() {
  if (document.visibilityState === 'visible') {
    vc?.resume()
    applySync()
  }
}

// ---------- join (the one user gesture iOS needs) ----------

async function join() {
  const v = videoEl.value
  vc.unlockInGesture()
  if (v.crossOrigin && v.readyState >= 1) vc.attachAfterCorsLoad() // metadata arrived before the tap
  volumeMode.value = vc.mode
  // A play() inside a tap "blesses" this <video> element on iOS so later play() calls
  // triggered by the host (not by a tap) are allowed. Same element must stay mounted (v-show).
  const p = v.play()
  if (p) p.then(() => { if (playback.value?.state !== PLAYBACK.PLAYING) v.pause() }).catch(() => {})

  joined.value = true
  presence = joinAsViewer(code.value, (await ensureSignedIn()).uid)
  if (v.readyState >= 1) presence.setReady(true)
  releaseWake = await keepAwake()
  applySync()
}

function tapToResume() {
  vc?.resume()
  needsTap.value = false
  const v = videoEl.value
  const p = v.play()
  if (p) p.catch(() => { needsTap.value = true })
  applySync()
}

// ---------- source loading ----------

function loadSource(url) {
  const v = videoEl.value
  if (!v) return
  playError.value = ''
  if (!url) {
    currentSrc = ''
    v.removeAttribute('src')
    v.load()
    loading.value = false
    presence?.setReady(false)
    return
  }
  if (url === currentSrc) return
  currentSrc = url
  loading.value = true
  presence?.setReady(false)
  // crossorigin must be set BEFORE src; needed only for iOS Web Audio volume.
  if (vc?.needsCors) v.crossOrigin = 'anonymous'
  else v.removeAttribute('crossorigin')
  v.src = url
  v.load()
}

watch(() => lobby.value?.video?.url || '', (url) => loadSource(url))

watch(state, (s) => {
  if (s === 'ended' || s === 'notfound') {
    videoEl.value?.pause()
    loadSource('')
    if (fsMode.value === 'native') exitElementFullscreen()
    setPseudo(false)
  }
})

function onLoadedMetadata() {
  const v = videoEl.value
  if (v.crossOrigin) vc.attachAfterCorsLoad()
  volumeMode.value = vc.mode
  duration.value = v.duration
  loading.value = false
  presence?.setReady(true)
  applySync()
}

function onError() {
  const v = videoEl.value
  if (!currentSrc) return
  if (v.crossOrigin && !corsFallbackDone) {
    // Bucket CORS not configured → reload without crossorigin; volume becomes mute-only on iOS.
    console.warn('[viewer] CORS load failed; falling back to mute-only volume. Configure cors.json on the bucket.')
    corsFallbackDone = true
    vc.fallbackToMuteOnly()
    volumeMode.value = vc.mode
    const url = currentSrc
    currentSrc = ''
    loadSource(url)
    return
  }
  loading.value = false
  playError.value = 'This video can\'t play on this device. Ask the host to use an MP4 (H.264 + AAC) file.'
}

function onPlay() {
  vc?.resume()
}

function onTimeUpdate() {
  currentTime.value = videoEl.value.currentTime
}

// ---------- sync loop ----------

function applySync() {
  const v = videoEl.value
  if (!v || !joined.value || state.value !== 'ok' || !playback.value || !currentSrc || v.readyState < 1 || v.seeking) return
  const d = decideCorrection({
    playback: playback.value,
    currentTime: v.currentTime,
    serverNow: serverNow(),
    duration: Number.isFinite(v.duration) ? v.duration : undefined,
    lastHardSeekAt,
    now: Date.now(),
    seekLead,
  })
  drift.value = d.drift
  // First steady tick after a jump: learn this device's seek latency for next time.
  if (calibratePending && !v.paused && v.readyState >= 3) {
    calibratePending = false
    seekLead = Math.min(HARD_SEEK_LEAD_MAX_S, Math.max(0, seekLead - d.drift))
  }
  if (d.seekTo != null) {
    v.currentTime = d.seekTo
    if (d.hardSeek) { lastHardSeekAt = Date.now(); calibratePending = true }
  }
  if (Math.abs(v.playbackRate - d.rate) > 0.001) v.playbackRate = d.rate
  if (d.play && v.paused && !needsTap.value) {
    const p = v.play()
    if (p) p.catch((err) => { if (err?.name === 'NotAllowedError') needsTap.value = true })
  } else if (!d.play && !v.paused) {
    v.pause()
  }
}

watch(playback, applySync, { deep: true })

// ---------- local controls ----------

watch(volume, (val) => {
  vc?.setVolume(val / 100)
  if (val > 0 && muted.value) muted.value = false
})
watch(muted, (m) => vc?.setMuted(m))

function toggleFullscreen() {
  if (fsMode.value === 'native') { exitElementFullscreen(); return }
  if (fsMode.value === 'pseudo') { setPseudo(false); return }
  if (elementFullscreenSupported()) {
    requestElementFullscreen(wrapEl.value)
      .then(() => screen.orientation?.lock?.('landscape').catch(() => {}))
      .catch(() => setPseudo(true))
  } else {
    setPseudo(true) // iPhone: only <video> can go native fullscreen, and that would expose play/pause
  }
}
function setPseudo(on) {
  clearTimeout(hideTimer)
  fsMode.value = on ? 'pseudo' : 'none'
  document.documentElement.classList.toggle('no-scroll', on)
  if (on) pokeControls()
  else controlsVisible.value = true
}
function onFsChange() {
  if (currentFullscreenElement()) { fsMode.value = 'native'; pokeControls() }
  else if (fsMode.value === 'native') { fsMode.value = 'none'; controlsVisible.value = true }
}

/** In fullscreen, controls fade after 3s; any tap brings them back. */
function pokeControls() {
  controlsVisible.value = true
  clearTimeout(hideTimer)
  if (fsMode.value !== 'none') hideTimer = setTimeout(() => { controlsVisible.value = false }, 3000)
}

const progressPct = computed(() => (duration.value ? Math.min(100, (currentTime.value / duration.value) * 100) : 0))
</script>

<template>
  <div class="page viewer" :class="{ 'is-fs': fsMode !== 'none' }">
    <div class="wrap stack">
      <header v-if="fsMode === 'none'" class="row">
        <router-link to="/" class="muted small">← Home</router-link>
        <span class="spacer" />
        <span v-if="state === 'ok'" class="pill">
          <span class="dot" :class="hostOnline ? 'ok' : 'warn'" />
          {{ hostOnline ? 'Host connected' : 'Host disconnected' }} · <span class="mono">{{ code }}</span>
        </span>
      </header>

      <div v-if="state === 'loading'" class="card narrow status-card">Connecting to lobby <span class="mono">{{ code }}</span>…</div>
      <ConnectError v-else-if="state === 'error'" :message="connError" :code="connErrorCode" />
      <ConnectError v-else-if="state === 'timeout'" code="timeout/lobby" />
      <div v-else-if="state === 'notfound'" class="card narrow status-card stack">
        <h1>Lobby not found</h1>
        <p class="muted">Check the code <span class="mono">{{ code }}</span> and try again.</p>
        <router-link to="/join" class="btn block">Enter another code</router-link>
      </div>
      <div v-else-if="state === 'ended'" class="card narrow status-card stack">
        <h1>This lobby has ended</h1>
        <p class="muted">Thanks for watching.</p>
        <router-link to="/join" class="btn block">Join another lobby</router-link>
      </div>

      <div v-else-if="!joined" class="card narrow stack join-card">
        <p class="muted small">Lobby <span class="mono">{{ code }}</span></p>
        <h1>{{ lobby.video?.name || 'Ready to watch' }}</h1>
        <p class="muted small">The host controls playback. You can change your own volume and subtitles.</p>
        <button class="btn primary big block" @click="join">Tap to join</button>
      </div>

      <!-- The <video> stays mounted for the whole page (v-show) so the iOS "tap to join" unlock sticks to it. -->
      <div
        v-show="state === 'ok' && joined"
        ref="wrapEl"
        class="player-wrap"
        :class="{ pseudo: fsMode === 'pseudo', native: fsMode === 'native', 'hide-ui': !controlsVisible && fsMode !== 'none' }"
        @pointermove="pokeControls"
        @contextmenu.prevent
      >
        <div class="player">
          <video
            ref="videoEl"
            playsinline
            webkit-playsinline
            preload="auto"
            disablepictureinpicture
            disableremoteplayback
            x-webkit-airplay="deny"
            @loadedmetadata="onLoadedMetadata"
            @durationchange="duration = videoEl.duration"
            @timeupdate="onTimeUpdate"
            @play="onPlay"
            @error="onError"
          />
          <SubtitleOverlay :video="videoEl" :cues="cues" :enabled="subsOn" :large="fsMode !== 'none'" :lift="fsMode !== 'none' && controlsVisible" />
          <!-- Shield: swallows taps/right-clicks so viewers can't reach any native play/pause -->
          <div class="shield" @click="pokeControls" @dblclick.prevent />
          <div v-if="overlayMessage" class="overlay-msg">
            <p>{{ overlayMessage }}</p>
            <div v-if="!hasVideo && lobby?.upload" class="progress"><i :style="{ width: (lobby.upload.pct || 0) + '%' }" /></div>
          </div>
          <div v-if="needsTap" class="overlay-msg tap">
            <button class="btn primary big" @click.stop="tapToResume">Tap to resume</button>
            <p class="small">Your browser paused the video. Tap once to continue in sync.</p>
          </div>
          <p v-if="fsMode === 'pseudo'" class="rotate-hint small">Rotate your phone for a bigger picture</p>
        </div>

        <div class="controls" @click.stop="pokeControls">
          <div class="progress readonly" aria-hidden="true"><i :style="{ width: progressPct + '%' }" /></div>
          <div class="row ctl-row">
            <span class="mono small time">{{ formatTime(currentTime) }} / {{ formatTime(duration) }}</span>
            <span v-if="syncLabel" class="pill small">{{ syncLabel }}</span>
            <span class="spacer" />
            <button class="btn icon" :aria-label="muted ? 'Unmute' : 'Mute'" @click="muted = !muted">
              <svg v-if="muted || volume === 0" viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M4 9v6h4l5 4V5L8 9H4zm12.3 3 2.3-2.3-1.4-1.4-2.3 2.3-2.3-2.3-1.4 1.4 2.3 2.3-2.3 2.3 1.4 1.4 2.3-2.3 2.3 2.3 1.4-1.4z"/></svg>
              <svg v-else viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M4 9v6h4l5 4V5L8 9H4zm11.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM13 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>
            </button>
            <input
              v-if="volumeMode !== 'mute-only'"
              v-model.number="volume"
              type="range" min="0" max="100" step="1" class="vol" aria-label="Volume"
            />
            <span v-else class="muted small">Use your phone's volume buttons</span>
            <button v-if="cues.length" class="btn icon cc" :class="{ on: subsOn }" :aria-pressed="subsOn" aria-label="Subtitles" @click="subsOn = !subsOn">CC</button>
            <button class="btn icon" :aria-label="fsMode === 'none' ? 'Fullscreen' : 'Exit fullscreen'" @click="toggleFullscreen">
              <svg v-if="fsMode === 'none'" viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M4 4h6v2H6v4H4V4zm10 0h6v6h-2V6h-4V4zM4 14h2v4h4v2H4v-6zm14 0h2v6h-6v-2h4v-4z"/></svg>
              <svg v-else viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M8 4h2v6H4V8h4V4zm6 0h2v4h4v2h-6V4zM4 14h6v6H8v-4H4v-2zm10 0h6v2h-4v4h-2v-6z"/></svg>
            </button>
          </div>
        </div>
      </div>
      <p v-if="state === 'ok' && joined && fsMode === 'none'" class="muted small">
        The host controls play, pause and seeking. Keep this page open; if you leave and come back it re-syncs automatically.
      </p>
    </div>
  </div>
</template>

<style scoped>
.viewer .wrap { max-width: 1100px; }
.join-card, .status-card { margin: 8vh auto 0; }
.join-card h1 { word-break: break-word; }

.player-wrap { position: relative; background: #000; border-radius: var(--radius); overflow: hidden; }
.player { position: relative; aspect-ratio: 16 / 9; background: #000; }
.player video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #000; }
.shield { position: absolute; inset: 0; z-index: 2; -webkit-tap-highlight-color: transparent; }

.overlay-msg {
  position: absolute; inset: 0; z-index: 4; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 10px; padding: 20px; text-align: center; background: rgba(14, 15, 19, 0.72); pointer-events: none;
}
.overlay-msg p { margin: 0; color: var(--text); }
.overlay-msg .progress { width: min(320px, 80%); }
.overlay-msg.tap { pointer-events: auto; background: rgba(14, 15, 19, 0.82); }

.controls { position: relative; z-index: 5; background: var(--panel); padding: 8px 10px 10px; transition: opacity 0.25s; }
.progress.readonly { height: 4px; margin-bottom: 8px; }
.progress.readonly i { transition: none; }
.ctl-row { gap: 6px; flex-wrap: nowrap; }
.time { color: var(--muted); white-space: nowrap; }
.vol { width: 110px; }
.cc { font-weight: 800; font-size: 0.8rem; letter-spacing: 0.04em; color: var(--muted); }
.cc.on { color: var(--accent-ink); background: var(--accent); border-color: var(--accent); }
@media (max-width: 480px) { .vol { width: 72px; } .ctl-row .pill { display: none; } }

/* Fullscreen variants (native = Fullscreen API on wrapper; pseudo = CSS for iPhone) */
.player-wrap.pseudo, .player-wrap.native {
  position: fixed; inset: 0; z-index: 900; border-radius: 0; display: flex; flex-direction: column; background: #000;
}
.player-wrap.pseudo .player, .player-wrap.native .player { flex: 1; aspect-ratio: auto; }
.player-wrap.pseudo .controls, .player-wrap.native .controls {
  position: absolute; left: 0; right: 0; bottom: 0;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.85));
  padding-bottom: max(10px, env(safe-area-inset-bottom));
  padding-left: max(10px, env(safe-area-inset-left)); padding-right: max(10px, env(safe-area-inset-right));
}
.player-wrap.hide-ui .controls { opacity: 0; pointer-events: none; }
.player-wrap.pseudo { height: 100dvh; }

.rotate-hint { display: none; position: absolute; top: max(10px, env(safe-area-inset-top)); left: 0; right: 0; text-align: center; z-index: 6; color: var(--muted); }
@media (orientation: portrait) { .player-wrap.pseudo .rotate-hint { display: block; } }
.player-wrap.hide-ui .rotate-hint { display: none; }

.is-fs.page { padding: 0; }
</style>

<style>
html.no-scroll, html.no-scroll body { overflow: hidden; height: 100%; }
</style>
