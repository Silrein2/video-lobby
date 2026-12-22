import { initializeApp } from 'firebase/app'
import { getAuth, signInAnonymously, onAuthStateChanged } from 'firebase/auth'
import { getDatabase } from 'firebase/database'
import { getStorage } from 'firebase/storage'

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
}

export const firebaseConfigured = Boolean(config.apiKey && config.databaseURL && config.storageBucket)

export const app = firebaseConfigured ? initializeApp(config) : null
export const auth = app ? getAuth(app) : null
export const db = app ? getDatabase(app) : null
export const storage = app ? getStorage(app) : null

let authPromise = null

/** Resolves with the current (anonymous) user. Same uid survives reloads on the same browser. */
export function ensureSignedIn() {
  if (!auth) return Promise.reject(new Error('Firebase is not configured. Fill in .env.local.'))
  if (authPromise) return authPromise
  authPromise = new Promise((resolve, reject) => {
    const stop = onAuthStateChanged(auth, async (user) => {
      if (user) {
        stop()
        resolve(user)
        return
      }
      try {
        await signInAnonymously(auth)
      } catch (err) {
        stop()
        authPromise = null
        reject(err)
      }
    })
  })
  return authPromise
}
