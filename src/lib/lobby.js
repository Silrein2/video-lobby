// Realtime Database operations.
//
// Layout (see database.rules.json):
//   lock                    { code, hostUid, heartbeatAt, ended? }   single active lobby
//   lobbies/{code}          { hostUid, status, createdAt, hostOnline, hostSeenAt,
//                             video?, upload?, subtitle?, playback }
//   viewers/{code}/{uid}    { joinedAt, ready }
//   subtitles/{code}        [ { s, e, t }, ... ]  (parsed cues, kept apart so lobby listeners stay light)
import {
  ref, get, set, update, remove, onValue, onDisconnect, serverTimestamp,
} from 'firebase/database'
import { db } from '../firebase.js'
import { generateCode } from './code.js'
import { deleteVideo } from './storage.js'
import { LOCK_STALE_MS, PLAYBACK, LOBBY_STATUS } from '../constants.js'

// ---------- server clock ----------

let serverOffset = 0
let offsetWatching = false
export function startServerClock() {
  if (offsetWatching) return
  offsetWatching = true
  onValue(ref(db, '.info/serverTimeOffset'), (snap) => { serverOffset = snap.val() || 0 })
}
export const serverNow = () => Date.now() + serverOffset

// ---------- lock ----------

export function watchLock(cb) {
  return onValue(ref(db, 'lock'), (snap) => cb(snap.val()))
}

export async function readLock() {
  return (await get(ref(db, 'lock'))).val()
}

/** Is the lock held by someone else who is still around? */
export function lockBlocks(lock, uid) {
  if (!lock || lock.ended) return false
  if (lock.hostUid === uid) return false
  return serverNow() - (lock.heartbeatAt || 0) < LOCK_STALE_MS
}

export class LobbyBusyError extends Error {
  constructor(lock) {
    super('Another lobby is currently active.')
    this.lock = lock
  }
}

/** Create a new lobby, taking the single-lobby lock and cleaning up the previous one. */
export async function createLobby(uid) {
  startServerClock()
  const prev = await readLock()
  if (lockBlocks(prev, uid)) throw new LobbyBusyError(prev)

  let code = null
  for (let attempt = 0; attempt < 5 && !code; attempt++) {
    const candidate = generateCode()
    await set(ref(db, 'lock'), { code: candidate, hostUid: uid, heartbeatAt: serverTimestamp() })
    try {
      await set(ref(db, `lobbies/${candidate}`), {
        hostUid: uid,
        status: LOBBY_STATUS.OPEN,
        createdAt: serverTimestamp(),
        hostOnline: true,
        hostSeenAt: serverTimestamp(),
        playback: { state: PLAYBACK.PAUSED, position: 0, rate: 1, updatedAt: serverTimestamp() },
      })
      code = candidate
    } catch (err) {
      // Code collision (lobby already exists) → rules deny; try another code.
      if (!String(err?.code || err?.message).toUpperCase().includes('PERMISSION')) throw err
    }
  }
  if (!code) throw new Error('Could not allocate a lobby code. Try again.')

  await purgePrevious(prev, code, uid)
  return code
}

/** Remove the previous lobby's data and video. Best-effort: never blocks lobby creation. */
async function purgePrevious(prev, newCode, uid) {
  const jobs = []
  if (prev?.code && prev.code !== newCode) {
    jobs.push(remove(ref(db, `subtitles/${prev.code}`)))
    jobs.push(remove(ref(db, `viewers/${prev.code}`)))
    jobs.push(remove(ref(db, `lobbies/${prev.code}`)))
  }
  if (prev?.hostUid) jobs.push(deleteVideo(prev.hostUid))
  if (prev?.hostUid !== uid) jobs.push(deleteVideo(uid)) // own leftovers from an older session
  const results = await Promise.allSettled(jobs)
  results.filter((r) => r.status === 'rejected').forEach((r) => console.warn('[purge]', r.reason))
}

// ---------- host ----------

/**
 * Keep the lock + host presence alive. Returns a stop() function.
 * Re-arms onDisconnect after every reconnect.
 */
export function startHostPresence(code, intervalMs) {
  const lobbyRef = ref(db, `lobbies/${code}`)
  const beat = () =>
    Promise.all([
      update(ref(db, 'lock'), { heartbeatAt: serverTimestamp() }),
      update(lobbyRef, { hostOnline: true, hostSeenAt: serverTimestamp() }),
    ]).catch((err) => console.warn('[heartbeat]', err))

  const stopConn = onValue(ref(db, '.info/connected'), async (snap) => {
    if (!snap.val()) return
    try {
      await onDisconnect(ref(db, `lobbies/${code}/hostOnline`)).set(false)
      await beat()
    } catch (err) {
      console.warn('[presence]', err)
    }
  })
  const timer = setInterval(beat, intervalMs)
  return () => {
    clearInterval(timer)
    stopConn()
  }
}

export function publishPlayback(code, { state, position, rate = 1 }) {
  return set(ref(db, `lobbies/${code}/playback`), {
    state,
    position: Math.max(0, Number(position) || 0),
    rate,
    updatedAt: serverTimestamp(),
  })
}

export function setVideoMeta(code, meta) {
  return update(ref(db, `lobbies/${code}`), { video: meta, upload: null })
}

export function clearVideoMeta(code) {
  return update(ref(db, `lobbies/${code}`), { video: null })
}

export function setUploadProgress(code, upload) {
  return update(ref(db, `lobbies/${code}`), { upload })
}

export async function setSubtitles(code, cues, meta) {
  await set(ref(db, `subtitles/${code}`), cues)
  await update(ref(db, `lobbies/${code}`), { subtitle: meta })
}

export async function clearSubtitles(code) {
  await update(ref(db, `lobbies/${code}`), { subtitle: null })
  await remove(ref(db, `subtitles/${code}`))
}

export async function endLobby(code, uid) {
  await Promise.allSettled([
    remove(ref(db, `subtitles/${code}`)),
    deleteVideo(uid),
  ])
  await update(ref(db, `lobbies/${code}`), {
    status: LOBBY_STATUS.ENDED,
    video: null,
    subtitle: null,
    playback: { state: PLAYBACK.PAUSED, position: 0, rate: 1, updatedAt: serverTimestamp() },
  })
  await update(ref(db, 'lock'), { ended: true })
}

// ---------- shared watchers ----------

export function watchLobby(code, cb) {
  return onValue(ref(db, `lobbies/${code}`), (snap) => cb(snap.val()), (err) => cb(null, err))
}

export function watchViewers(code, cb) {
  return onValue(ref(db, `viewers/${code}`), (snap) => cb(snap.val() || {}))
}

export function watchSubtitles(code, cb) {
  return onValue(ref(db, `subtitles/${code}`), (snap) => {
    const val = snap.val()
    cb(Array.isArray(val) ? val : val ? Object.values(val) : [])
  })
}

// ---------- viewer ----------

/** Register viewer presence; removed automatically on disconnect. Returns stop(). */
export function joinAsViewer(code, uid) {
  const meRef = ref(db, `viewers/${code}/${uid}`)
  let ready = false
  const stopConn = onValue(ref(db, '.info/connected'), async (snap) => {
    if (!snap.val()) return
    try {
      await onDisconnect(meRef).remove()
      await set(meRef, { joinedAt: serverTimestamp(), ready })
    } catch (err) {
      console.warn('[viewer presence]', err)
    }
  })
  return {
    setReady(v) {
      ready = v
      update(meRef, { ready: v }).catch(() => {})
    },
    stop() {
      stopConn()
      remove(meRef).catch(() => {})
    },
  }
}
