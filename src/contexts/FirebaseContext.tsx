import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  browserLocalPersistence,
  getRedirectResult,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { useToast } from '../components/Toast.tsx';
import { ADMIN_EMAIL } from '../config/admin.ts';
import { auth, db, googleProvider } from '../firebase.ts';
import { safeImageSrc } from '../utils/safeUrl.ts';

interface FirebaseContextValue {
  user: User | null;
  authReady: boolean;
  isAdmin: boolean;
  authError: string;
  signingIn: boolean;
  signInWithGoogle: (onSuccess?: () => void) => Promise<User | null>;
  signInToStudio: () => Promise<User | null>;
  signOutUser: () => Promise<void>;
  clearAuthError: () => void;
  openSignInSheet: (onSuccessCallback?: () => void) => void;
  closeSignInSheet: () => void;
}

const FirebaseContext = createContext<FirebaseContextValue | undefined>(undefined);

function isAuthorizedAdmin(nextUser: User | null): boolean {
  if (!nextUser || !nextUser.emailVerified || !nextUser.email) {
    return false;
  }
  return nextUser.email.toLowerCase() === ADMIN_EMAIL.toLowerCase();
}

/**
 * Sync user profile to Firestore `users/{uid}` on sign-in without storing email.
 */
async function syncUserDoc(u: User): Promise<void> {
  if (!u.emailVerified) return;
  try {
    const userRef = doc(db, 'users', u.uid);
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      const rawPhoto = safeImageSrc(u.photoURL, '');
      const photoURL = rawPhoto.startsWith('https://') ? rawPhoto.slice(0, 600) : '';
      await setDoc(userRef, {
        displayName: (u.displayName || 'Visitor').trim().slice(0, 120) || 'Visitor',
        photoURL,
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    console.debug('User profile sync notice:', err);
  }
}

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const { toast } = useToast();
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [showSignInSheet, setShowSignInSheet] = useState(false);
  const successCallbackRef = useRef<(() => void) | undefined>(undefined);

  // Set persistence to LOCAL
  useEffect(() => {
    void setPersistence(auth, browserLocalPersistence).catch(() => {});
  }, []);

  // Handle redirect login result if any
  useEffect(() => {
    void getRedirectResult(auth)
      .then((res) => {
        if (res?.user) {
          void syncUserDoc(res.user);
          toast(`Signed in as ${res.user.displayName || 'Visitor'}`);
        }
      })
      .catch(() => {});
  }, [toast]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        void syncUserDoc(nextUser);
      }
    });
    return () => unsubscribe();
  }, []);

  const signInWithGoogle = useCallback(
    async (onSuccess?: () => void): Promise<User | null> => {
      setSigningIn(true);
      setAuthError('');
      try {
        let signedInUser: User | null = null;
        try {
          const res = await signInWithPopup(auth, googleProvider);
          signedInUser = res.user;
        } catch (popupErr: unknown) {
          const msg = popupErr instanceof Error ? popupErr.message : '';
          if (
            msg.includes('popup-blocked') ||
            msg.includes('restricted-origin') ||
            msg.includes('auth/popup-blocked')
          ) {
            await signInWithRedirect(auth, googleProvider);
            return null;
          }
          if (!msg.includes('popup-closed-by-user')) {
            throw popupErr;
          }
        }

        if (signedInUser) {
          await syncUserDoc(signedInUser);
          toast(`Signed in as ${signedInUser.displayName || 'Visitor'}`);
          setShowSignInSheet(false);
          if (onSuccess) onSuccess();
          if (successCallbackRef.current) {
            successCallbackRef.current();
            successCallbackRef.current = undefined;
          }
          return signedInUser;
        }
        return null;
      } catch {
        setAuthError('Unable to complete Google Sign-In. Please try again.');
        toast('Google Sign-In failed', 'error');
        return null;
      } finally {
        setSigningIn(false);
      }
    },
    [toast],
  );

  const signInToStudio = useCallback(async (): Promise<User | null> => {
    setSigningIn(true);
    setAuthError('');
    try {
      let signedInUser: User | null = null;
      try {
        const res = await signInWithPopup(auth, googleProvider);
        signedInUser = res.user;
      } catch (popupErr: unknown) {
        const msg = popupErr instanceof Error ? popupErr.message : '';
        if (msg.includes('popup-closed-by-user') || msg.includes('cancelled-popup-request')) {
          return null;
        }
        if (
          msg.includes('popup-blocked') ||
          msg.includes('restricted-origin') ||
          msg.includes('auth/popup-blocked')
        ) {
          await signInWithRedirect(auth, googleProvider);
          return null;
        }
        throw popupErr;
      }

      if (signedInUser) {
        if (isAuthorizedAdmin(signedInUser)) {
          await syncUserDoc(signedInUser);
        }
        return signedInUser;
      }
      return null;
    } catch {
      setAuthError('Sign-in could not be completed. Please try again.');
      return null;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const signOutUser = async () => {
    setAuthError('');
    await signOut(auth);
    toast('Signed out');
  };

  const openSignInSheet = (onSuccessCallback?: () => void) => {
    successCallbackRef.current = onSuccessCallback;
    setAuthError('');
    setShowSignInSheet(true);
  };

  const closeSignInSheet = () => {
    setShowSignInSheet(false);
    successCallbackRef.current = undefined;
  };

  return (
    <FirebaseContext.Provider
      value={{
        user,
        authReady,
        isAdmin: isAuthorizedAdmin(user),
        authError,
        signingIn,
        signInWithGoogle,
        signInToStudio,
        signOutUser,
        clearAuthError: () => setAuthError(''),
        openSignInSheet,
        closeSignInSheet,
      }}
    >
      {children}

      {/* Global Sign-In Sheet / Modal */}
      {showSignInSheet && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="signin-sheet-title"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs transition-opacity"
          onClick={closeSignInSheet}
        >
          <div
            className="w-full sm:max-w-[420px] bg-[var(--surface)] border border-[var(--border)] p-6 space-y-5 shadow-2xl relative"
            style={{ borderRadius: '4px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="signin-sheet-title"
                  className="font-serif text-[22px] font-medium text-[var(--fg)] tracking-tight"
                >
                  Sign in
                </h2>
                <p className="mt-1 font-sans text-[13.5px] text-[var(--muted)]">
                  Sign in with Google to like posts or leave comments.
                </p>
              </div>
              <button
                type="button"
                onClick={closeSignInSheet}
                aria-label="Close sign in dialog"
                className="cursor-pointer text-[var(--muted)] hover:text-[var(--fg)] p-1 text-[16px] font-mono"
              >
                ✕
              </button>
            </div>

            {authError && (
              <p className="p-2.5 bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 font-sans text-[12.5px]">
                {authError}
              </p>
            )}

            <div className="space-y-3 pt-1">
              <button
                type="button"
                onClick={() => void signInWithGoogle()}
                disabled={signingIn}
                className="w-full cursor-pointer min-h-[44px] px-4 font-sans text-[14px] font-medium bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 active:scale-[0.98] disabled:opacity-50 transition-all flex items-center justify-center gap-3 shadow-xs"
                style={{ borderRadius: '4px' }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                  />
                  <path
                    fill="currentColor"
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  />
                  <path
                    fill="currentColor"
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                  />
                  <path
                    fill="currentColor"
                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                  />
                </svg>
                <span>{signingIn ? 'Connecting…' : 'Continue with Google'}</span>
              </button>

              <p className="text-center font-mono text-[11.5px] text-[var(--muted)]">
                Only your name and photo are shown publicly.
              </p>
            </div>
          </div>
        </div>
      )}
    </FirebaseContext.Provider>
  );
}

export function useFirebase() {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebase must be used inside FirebaseProvider');
  }
  return ctx;
}
