import { ref as sref, uploadBytesResumable, getDownloadURL, deleteObject } from 'firebase/storage'
import { storage } from '../firebase.js'
import { storageVideoPath } from '../constants.js'

const EXT_TYPES = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska' }

export function guessVideoType(file) {
  if (file.type && file.type.startsWith('video/')) return file.type
  const ext = (file.name.split('.').pop() || '').toLowerCase()
  return EXT_TYPES[ext] || 'video/mp4'
}

/**
 * Resumable upload of the host's video (overwrites media/{uid}/video).
 * Returns { task, done } where done resolves to { path, url }.
 */
export function uploadVideo(uid, file, onProgress) {
  const path = storageVideoPath(uid)
  const task = uploadBytesResumable(sref(storage, path), file, {
    contentType: guessVideoType(file),
    cacheControl: 'private, max-age=86400',
  })
  const done = new Promise((resolve, reject) => {
    task.on(
      'state_changed',
      (snap) => onProgress?.(snap.bytesTransferred, snap.totalBytes),
      reject,
      async () => resolve({ path, url: await getDownloadURL(task.snapshot.ref) }),
    )
  })
  return { task, done }
}

export async function deleteVideo(uid) {
  try {
    await deleteObject(sref(storage, storageVideoPath(uid)))
  } catch (err) {
    if (err?.code !== 'storage/object-not-found') throw err
  }
}

export function videoUrl(path) {
  return getDownloadURL(sref(storage, path))
}
