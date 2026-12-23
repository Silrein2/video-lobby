import { initializeApp } from 'firebase/app'
import {
  initializeAuth,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  inMemoryPersistence,
  signInAnonymously,
  onAuthStateChanged,
} from 'firebase/auth'
import { getDatabase } from 'firebase/database'
import { getStorage } from 'firebase/storage'
import { AUTH_TIMEOUT_MS } from './constants.js'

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

// initializeAuth WITHOUT a popupRedirectResolver (getAuth() adds one).
// The resolver is only for Google/Facebook pop-up or redirect logins, which this app never uses,
// but on Safari / iOS / iPadOS Firebase loads it eagerly (a hidden iframe from apis.google.com and
// the authDomain) and waits for it before sign-in can finish. Tracking protection, Private Relay,
// content blockers or school/office filters can stall that for 30–60 s → endless "Connecting…".
// Persistence falls back from IndexedDB → localStorage → memory (e.g. locked-down private modes).
export const auth = app
  ? initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence, inMemoryPersistence] })
  : null
export const db = app ? getDatabase(app) : null
export const storage = app ? getStorage(app) : null

let authPromise = null

function withTimeout(promise, ms) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('Timed out signing in to the server.')
      err.code = 'auth/timeout'
      reject(err)
    }, ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/** Resolves with the current (anonymous) user. Same uid survives reloads on the same browser. */
export function ensureSignedIn() {
  if (!auth) return Promise.reject(new Error('Firebase is not configured. Fill in .env.local.'))
  if (authPromise) return authPromise
  const attempt = new Promise((resolve, reject) => {
    const stop = onAuthStateChanged(
      auth,
      async (user) => {
        if (user) {
          stop()
          resolve(user)
          return
        }
        try {
          await signInAnonymously(auth)
        } catch (err) {
          stop()
          reject(err)
        }
      },
      (err) => { stop(); reject(err) },
    )
  })
  authPromise = withTimeout(attempt, AUTH_TIMEOUT_MS).catch((err) => {
    authPromise = null // allow Retry
    throw err
  })
  return authPromise
}
