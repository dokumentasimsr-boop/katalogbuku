import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

// Keep OAuth access token strictly in memory — never in localStorage or sessionStorage.
let cachedAccessToken: string | null = null;
let cachedEmail: string | null = null;
let authInitialized = false;

type Listener = (state: { hasToken: boolean; email: string | null }) => void;
const listeners = new Set<Listener>();

function emitChange() {
  const snapshot = { hasToken: Boolean(cachedAccessToken), email: cachedEmail };
  listeners.forEach((fn) => fn(snapshot));
}

export function subscribeGoogleAuth(listener: Listener): () => void {
  listeners.add(listener);
  listener({ hasToken: Boolean(cachedAccessToken), email: cachedEmail });
  return () => {
    listeners.delete(listener);
  };
}

export function initGoogleAuth(): void {
  if (authInitialized) return;
  authInitialized = true;
  onAuthStateChanged(auth, (firebaseUser: User | null) => {
    if (!firebaseUser) {
      cachedAccessToken = null;
      cachedEmail = null;
      emitChange();
    } else {
      cachedEmail = firebaseUser.email || cachedEmail;
      emitChange();
    }
  });
}

export function getGoogleAccessToken(): string | null {
  return cachedAccessToken;
}

export function getGoogleEmail(): string | null {
  return cachedEmail;
}

export function clearGoogleAccessToken(): void {
  cachedAccessToken = null;
  emitChange();
}

export async function signInWithGoogleSheets(): Promise<{ accessToken: string; email: string | null }> {
  const provider = new GoogleAuthProvider();
  provider.addScope('https://www.googleapis.com/auth/spreadsheets');
  provider.setCustomParameters({ prompt: 'select_account' });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const token = credential?.accessToken || null;
  if (!token) {
    throw new Error('Token akses Google Sheets tidak diterima dari jendela autentikasi.');
  }

  cachedAccessToken = token;
  cachedEmail = result.user.email || null;
  emitChange();
  return { accessToken: token, email: cachedEmail };
}

export async function signOutGoogleSheets(): Promise<void> {
  cachedAccessToken = null;
  cachedEmail = null;
  emitChange();
  await signOut(auth).catch(() => {});
}
