<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import {
  watchLobby, watchViewers, watchSubtitles, watchLock, startHostPresence, publishPlayback,
  setVideoMeta, clearVideoMeta, setUploadProgress, setSubtitles, clearSubtitles, endLobby, serverNow,
} from '../lib/lobby.js'
import { uploadVideo, guessVideoType } from '../lib/storage.js'
import { probeVideo } from '../lib/media.js'
import { decodeSubtitleBytes, detectFormat, parseSubtitles } from '../lib/subtitles.js'
import { expectedPosition, formatTime } from '../lib/sync.js'
import { joinUrl } from '../lib/code.js'
import {
  elementFullscreenSupported, requestElementFullscreen, exitElementFullscreen, currentFullscreenElement,
} from '../lib/platform.js'
import {
  PLAYBACK, LOBBY_STATUS, LOCK_HEARTBEAT_MS, HOST_PLAYBACK_HEARTBEAT_MS, UPLOAD_PROGRESS_PUBLISH_MS,
  MAX_SUBTITLE_BYTES, SUBTITLE_EXTENSIONS,
} from '../constants.js'
import QrCode from './QrCode.vue'
import SubtitleOverlay from './SubtitleOverlay.vue'
import ConnectError from './ConnectError.vue'
import { useLoadTimeout } from '../lib/watchdog.js'

const props = defineProps({ code: { type: String, required: true }, uid: { type: String, required: true } })
const router = useRouter()

const lobby = ref(undefined)
const lock = ref(undefined)
const viewers = ref({})
const cues = ref([])
const videoEl = ref(null)
const playerEl = ref(null)
const showSubs = ref(true)
const copied = ref(false)

const unsubs = []
let stopPresence = null

// ---------- lobby state ----------

const state = computed(() => {
  if (lobby.value === undefined || lock.value === undefined) return 'loading'
  if (!lobby.value) return 'notfound'
  if (lobby.value.hostUid !== props.uid) return 'notmine'
  if (lobby.value.status === LOBBY_STATUS.ENDED) return 'ended'
  if (!lock.value || lock.value.code !== props.code || lock.value.hostUid !== props.uid) return 'replaced'
  return 'ok'
})

watch(state, (s) => {
  if (s === 'ok' && !stopPresence) stopPresence = startHostPresence(props.code, LOCK_HEARTBEAT_MS)
  if (s !== 'ok' && s !== 'loading' && stopPresence) { stopPresence(); stopPresence = null }
}, { immediate: true })

const loadTimedOut = useLoadTimeout(() => state.value === 'loading')

const viewerList = computed(() => Object.values(viewers.value || {}))
const readyCount = computed(() => viewerList.value.filter((v) => v.ready).length)
const link = computed(() => joinUrl(props.code))

onMounted(() => {
  unsubs.push(watchLobby(props.code, (l) => { lobby.value = l }))
  unsubs.push(watchLock((l) => { lock.value = l }))
  unsubs.push(watchViewers(props.code, (v) => { viewers.value = v }))
  unsubs.push(watchSubtitles(props.code, (c) => { cues.value = c }))
  window.addEventListener('beforeunload', onBeforeUnload)
  document.addEventListener('fullscreenchange', onFsChange)
  document.addEventListener('webkitfullscreenchange', onFsChange)
})
onBeforeUnmount(() => {
  unsubs.forEach((u) => u())
  document.removeEventListener('fullscreenchange', onFsChange)
  document.removeEventListener('webkitfullscreenchange', onFsChange)
  clearTimeout(pointerTimer)
  stopPresence?.()
  clearInterval(playbackBeat)
  window.removeEventListener('beforeunload', onBeforeUnload)
  if (localUrl.value) URL.revokeObjectURL(localUrl.value)
})

// ---------- fullscreen ----------
// The browser's own fullscreen only enlarges <video>, leaving our subtitle layer behind.
// So we always fullscreen the whole .player box (video + subtitles) instead.

const canFullscreen = elementFullscreenSupported()
const isFullscreen = ref(false)
const pointerActive = ref(false)
const hostPaused = ref(true)
let pointerTimer = null

function toggleFullscreen() {
  if (currentFullscreenElement()) exitElementFullscreen()
  else if (playerEl.value) requestElementFullscreen(playerEl.value).catch(() => {})
}

function onFsChange() {
  const el = currentFullscreenElement()
  if (el && el === videoEl.value) {
    // Entered via double-click or a browser that ignores controlslist: swap to the whole player.
    exitElementFullscreen()
      .then(() => requestElementFullscreen(playerEl.value))
      .catch(() => {})
    return
  }
  isFullscreen.value = Boolean(el && el === playerEl.value)
}

// Safari (macOS) uses its own video fullscreen mode; redirect it the same way.
function onWebkitBeginFullscreen() {
  const v = videoEl.value
  v?.webkitExitFullscreen?.()
  if (canFullscreen && playerEl.value) requestElementFullscreen(playerEl.value).catch(() => {})
}

// While the browser's controls are showing in fullscreen, raise subtitles above them.
function onPlayerPointer() {
  pointerActive.value = true
  clearTimeout(pointerTimer)
  pointerTimer = setTimeout(() => { pointerActive.value = false }, 2500)
}
const liftSubs = computed(() => isFullscreen.value && (hostPaused.value || pointerActive.value))

function onBeforeUnload(e) {
  if (upload.value?.active) { e.preventDefault(); e.returnValue = '' }
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(link.value)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch { /* clipboard blocked: user can select the text */ }
}

// ---------- video upload ----------

const pending = ref(null) // { file, probe }
const probing = ref(false)
const upload = ref(null) // { active, pct, sent, total, error, task }
const localUrl = ref('') // host plays its own local copy when available (instant, no download cost)

const playerSrc = computed(() => (lobby.value?.video ? localUrl.value || lobby.value.video.url : ''))

async function onPickVideo(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file) return
  pending.value = null
  probing.value = true
  try {
    const probe = await probeVideo(file)
    pending.value = { file, probe }
    if (!probe.errors.length && !probe.warnings.length) startUpload()
  } finally {
    probing.value = false
  }
}

async function startUpload() {
  const { file, probe } = pending.value
  pending.value = null
  const v = videoEl.value
  if (v && !v.paused) v.pause()
  await publishPlayback(props.code, { state: PLAYBACK.PAUSED, position: 0 })
  await clearVideoMeta(props.code)
  if (localUrl.value) { URL.revokeObjectURL(localUrl.value); localUrl.value = '' }

  let lastPublish = 0
  const { task, done } = uploadVideo(props.uid, file, (sent, total) => {
    const pct = total ? Math.floor((sent / total) * 100) : 0
    upload.value = { ...upload.value, pct, sent, total }
    const t = Date.now()
    if (t - lastPublish > UPLOAD_PROGRESS_PUBLISH_MS) {
      lastPublish = t
      setUploadProgress(props.code, { name: file.name, pct }).catch(() => {})
    }
  })
  upload.value = { active: true, pct: 0, sent: 0, total: file.size, error: '', task, name: file.name }
  setUploadProgress(props.code, { name: file.name, pct: 0 }).catch(() => {})

  try {
    const { path, url } = await done
    localUrl.value = URL.createObjectURL(file) // set before meta so the player loads the local copy once
    await setVideoMeta(props.code, {
      path, url, name: file.name, size: file.size, type: guessVideoType(file), duration: probe.duration || null,
    })
    upload.value = null
  } catch (err) {
    const canceled = err?.code === 'storage/canceled'
    upload.value = canceled ? null : { active: false, pct: 0, error: err.message || String(err) }
    setUploadProgress(props.code, null).catch(() => {})
  }
}

function cancelUpload() {
  upload.value?.task?.cancel()
}

// ---------- subtitles ----------

const subError = ref('')
const subBusy = ref(false)

async function onPickSubtitle(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file) return
  subError.value = ''
  if (file.size > MAX_SUBTITLE_BYTES) { subError.value = 'Subtitle file is too large (max 5 MB).'; return }
  subBusy.value = true
  try {
    const text = decodeSubtitleBytes(await file.arrayBuffer())
    const format = detectFormat(file.name, text)
    if (!format) throw new Error(`Unrecognized subtitle file. Supported: ${SUBTITLE_EXTENSIONS.join(', ')}.`)
    const parsed = parseSubtitles(text, format)
    if (!parsed.length) throw new Error('No subtitle lines found in that file.')
    await setSubtitles(props.code, parsed, { name: file.name, format, count: parsed.length })
  } catch (err) {
    subError.value = err.message || String(err)
  } finally {
    subBusy.value = false
  }
}

async function removeSubtitle() {
  subBusy.value = true
  try { await clearSubtitles(props.code) } finally { subBusy.value = false }
}

// ---------- playback publishing (host is the clock) ----------

let playbackBeat = null
let restored = false

function pub(stateName) {
  const v = videoEl.value
  if (!v || state.value !== 'ok') return
  publishPlayback(props.code, { state: stateName, position: v.currentTime, rate: v.playbackRate || 1 }).catch((err) =>
    console.warn('[publish]', err),
  )
}

function onPlaying() {
  hostPaused.value = false
  pub(PLAYBACK.PLAYING)
  clearInterval(playbackBeat)
  playbackBeat = setInterval(() => {
    const v = videoEl.value
    if (v && !v.paused && !v.seeking && v.readyState >= 3) pub(PLAYBACK.PLAYING)
  }, HOST_PLAYBACK_HEARTBEAT_MS)
}
function onPause() {
  hostPaused.value = true
  clearInterval(playbackBeat)
  pub(PLAYBACK.PAUSED)
}
function onWaiting() {
  if (!videoEl.value?.paused) pub(PLAYBACK.BUFFERING)
}
function onSeeked() {
  const v = videoEl.value
  if (!v) return
  pub(v.paused ? PLAYBACK.PAUSED : v.readyState >= 3 ? PLAYBACK.PLAYING : PLAYBACK.BUFFERING)
}
function onRateChange() {
  if (!videoEl.value?.paused) pub(PLAYBACK.PLAYING)
}

/** After a host page reload: jump to where viewers are, paused (browsers won't autoplay with sound). */
function onLoadedMetadata() {
  const v = videoEl.value
  if (restored || !v || !lobby.value?.playback) return
  restored = true
  const pos = expectedPosition(lobby.value.playback, serverNow(), v.duration)
  if (pos > 0.5) {
    v.currentTime = pos
    // onSeeked will publish "paused" at this position
  }
}
watch(playerSrc, () => { restored = false })

// ---------- end ----------

const ending = ref(false)
async function end() {
  if (!window.confirm('End this lobby for everyone? The video will be deleted.')) return
  ending.value = true
  try {
    videoEl.value?.pause()
    await endLobby(props.code, props.uid)
  } finally {
    ending.value = false
  }
}

const fmtSize = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${Math.round(b / 1024 ** 2)} MB`)
</script>

<template>
  <div class="page">
    <div class="wrap">
      <header class="row top">
        <router-link to="/" class="muted small">← Home</router-link>
        <span class="spacer" />
        <span class="pill"><span class="dot" :class="state === 'ok' ? 'ok' : 'warn'" />Host · <span class="mono">{{ code }}</span></span>
      </header>

      <ConnectError v-if="state === 'loading' && loadTimedOut" code="timeout/host-room" />
      <div v-else-if="state === 'loading'" class="card">Loading lobby…</div>

      <div v-else-if="state !== 'ok'" class="card narrow stack">
        <template v-if="state === 'notfound'"><h1>Lobby not found</h1><p class="muted">It may have been replaced by a newer lobby.</p></template>
        <template v-else-if="state === 'notmine'"><h1>Not your lobby</h1><p class="muted">Only the browser that created this lobby can host it.</p>
          <router-link :to="`/j/${code}`" class="btn block">Watch as a viewer</router-link></template>
        <template v-else-if="state === 'ended'"><h1>Lobby ended</h1><p class="muted">The video has been deleted.</p></template>
        <template v-else-if="state === 'replaced'"><h1>Lobby replaced</h1><p class="muted">Someone started a new lobby while you were away for too long.</p></template>
        <button class="btn primary block" @click="router.push('/host')">Start a new lobby</button>
      </div>

      <div v-else class="grid">
        <!-- Player + uploads -->
        <section class="stack">
          <div
            ref="playerEl"
            class="player"
            :class="{ fs: isFullscreen }"
            @pointermove="onPlayerPointer"
            @pointerdown="onPlayerPointer"
          >
            <video
              v-show="playerSrc"
              ref="videoEl"
              :src="playerSrc || undefined"
              controls
              controlslist="nofullscreen"
              playsinline
              preload="auto"
              disablepictureinpicture
              @playing="onPlaying"
              @pause="onPause"
              @waiting="onWaiting"
              @seeked="onSeeked"
              @ratechange="onRateChange"
              @loadedmetadata="onLoadedMetadata"
              @webkitbeginfullscreen="onWebkitBeginFullscreen"
            />
            <SubtitleOverlay v-if="playerSrc" :video="videoEl" :cues="cues" :enabled="showSubs" :large="isFullscreen" :lift="liftSubs" />
            <button
              v-if="playerSrc && canFullscreen"
              class="fs-btn"
              :aria-label="isFullscreen ? 'Exit fullscreen' : 'Fullscreen'"
              :title="isFullscreen ? 'Exit fullscreen' : 'Fullscreen (keeps subtitles)'"
              @click="toggleFullscreen"
            >
              <svg v-if="!isFullscreen" viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M4 4h6v2H6v4H4V4zm10 0h6v6h-2V6h-4V4zM4 14h2v4h4v2H4v-6zm14 0h2v6h-6v-2h4v-4z"/></svg>
              <svg v-else viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M8 4h2v6H4V8h4V4zm6 0h2v4h4v2h-6V4zM4 14h6v6H8v-4H4v-2zm10 0h6v2h-4v4h-2v-6z"/></svg>
            </button>
            <div v-if="!playerSrc" class="placeholder">
              <template v-if="upload?.active">
                <p>Uploading <b>{{ upload.name }}</b></p>
                <div class="progress"><i :style="{ width: upload.pct + '%' }" /></div>
                <p class="muted small mono">{{ upload.pct }}% · {{ fmtSize(upload.sent) }} / {{ fmtSize(upload.total) }}</p>
                <p class="muted small">Viewers can already join; they'll see the progress. Keep this tab open.</p>
              </template>
              <template v-else>
                <p class="muted">No video yet. Choose one below.</p>
              </template>
            </div>
          </div>
          <p v-if="playerSrc" class="muted small">
            You control playback for everyone: play, pause and seek here. Viewers follow automatically.
          </p>

          <div class="card stack">
            <div class="row">
              <h2>Video</h2><span class="spacer" />
              <span v-if="lobby.video" class="muted small">{{ lobby.video.name }} · {{ fmtSize(lobby.video.size) }}<template v-if="lobby.video.duration"> · {{ formatTime(lobby.video.duration) }}</template></span>
            </div>
            <div class="row">
              <label class="btn" :class="{ primary: !lobby.video }" :aria-disabled="probing || upload?.active">
                <input type="file" accept="video/*,.mp4,.m4v,.mov,.mkv,.webm" hidden :disabled="probing || upload?.active" @change="onPickVideo" />
                {{ lobby.video ? 'Replace video' : 'Choose video' }}
              </label>
              <button v-if="upload?.active" class="btn danger" @click="cancelUpload">Cancel upload</button>
              <span v-if="probing" class="muted small">Checking file…</span>
            </div>
            <p class="muted small">MP4 with H.264 video + AAC audio plays on every device. Max 10 GB, 4 hours.</p>
            <template v-if="pending">
              <div v-for="(m, i) in pending.probe.errors" :key="'e' + i" class="notice err">{{ m }}</div>
              <div v-for="(m, i) in pending.probe.warnings" :key="'w' + i" class="notice warn">{{ m }}</div>
              <div v-if="!pending.probe.errors.length" class="row">
                <button class="btn primary" @click="startUpload">Upload anyway</button>
                <button class="btn" @click="pending = null">Cancel</button>
              </div>
            </template>
            <div v-if="upload?.error" class="notice err">Upload failed: {{ upload.error }}</div>
          </div>

          <div class="card stack">
            <div class="row">
              <h2>Subtitles</h2><span class="spacer" />
              <span v-if="lobby.subtitle" class="muted small">{{ lobby.subtitle.name }} · {{ lobby.subtitle.count }} lines</span>
            </div>
            <div class="row">
              <label class="btn" :aria-disabled="subBusy">
                <input type="file" accept=".srt,.vtt,.ass,.ssa,text/plain,text/vtt" hidden :disabled="subBusy" @change="onPickSubtitle" />
                {{ lobby.subtitle ? 'Replace subtitles' : 'Add subtitles' }}
              </label>
              <button v-if="lobby.subtitle" class="btn danger" :disabled="subBusy" @click="removeSubtitle">Remove</button>
              <span class="spacer" />
              <label v-if="lobby.subtitle" class="row small muted toggle"><input v-model="showSubs" type="checkbox" /> Show on my screen</label>
            </div>
            <p class="muted small">SRT, VTT, ASS/SSA. Viewers see them by default and can turn them off on their own device.</p>
            <div v-if="subError" class="notice err">{{ subError }}</div>
          </div>
        </section>

        <!-- Join + viewers -->
        <aside class="stack">
          <div class="card stack join">
            <h2>Viewers join here</h2>
            <QrCode :text="link" :size="220" />
            <div class="code mono">{{ code }}</div>
            <div class="row link">
              <span class="mono small muted ellipsis">{{ link }}</span>
              <button class="btn" @click="copyLink">{{ copied ? 'Copied' : 'Copy' }}</button>
            </div>
          </div>
          <div class="card stack">
            <h2>Viewers</h2>
            <p class="big-num">{{ viewerList.length }}</p>
            <p class="muted small">{{ readyCount }} loaded the video<template v-if="viewerList.length - readyCount > 0">, {{ viewerList.length - readyCount }} still loading or waiting</template></p>
          </div>
          <button class="btn danger block" :disabled="ending" @click="end">{{ ending ? 'Ending…' : 'End lobby' }}</button>
        </aside>
      </div>
    </div>
  </div>
</template>

<style scoped>
.top { margin-bottom: 16px; }
.grid { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 18px; align-items: start; }
@media (max-width: 860px) { .grid { grid-template-columns: 1fr; } }
.player { position: relative; background: #000; border-radius: var(--radius); overflow: hidden; aspect-ratio: 16 / 9; }
.player video { width: 100%; height: 100%; display: block; object-fit: contain; background: #000; }
.player.fs { border-radius: 0; aspect-ratio: auto; width: 100vw; height: 100vh; }
.fs-btn {
  position: absolute; top: 10px; right: 10px; z-index: 5; display: grid; place-items: center;
  width: 40px; height: 40px; border-radius: 10px; border: 0; cursor: pointer;
  background: rgba(0, 0, 0, 0.55); color: #fff; opacity: 0.75; transition: opacity 0.2s;
}
.fs-btn:hover { opacity: 1; }
.player.fs .fs-btn { opacity: 0; }
.player.fs:hover .fs-btn, .player.fs .fs-btn:focus-visible { opacity: 0.85; }
.placeholder { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: center; padding: 24px; gap: 6px; background: var(--panel); text-align: center; }
.placeholder .progress { max-width: 360px; width: 100%; margin: 6px auto; }
.join { align-items: center; text-align: center; }
.code { font-size: 2rem; letter-spacing: 0.25em; font-weight: 700; color: var(--accent); padding-left: 0.25em; }
.link { width: 100%; flex-wrap: nowrap; }
.ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; text-align: left; }
.big-num { font-size: 2.4rem; font-weight: 700; margin: 0; line-height: 1; }
.toggle { gap: 6px; cursor: pointer; }
label.btn[aria-disabled='true'] { opacity: 0.45; pointer-events: none; }
</style>
